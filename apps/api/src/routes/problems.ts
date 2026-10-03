import type { FastifyInstance } from 'fastify';
import { generateTextRequestSchema, structuredProblemSchema, type StructuredProblem } from '@codeprep/shared';
import { config, groqKey } from '../config.js';
import { store } from '../db/store.js';
import { ruleBasedParse } from '../modules/ai/ruleBased.js';
import { BadKeyError, extractFromImages, extractFromText, NoKeyError, type ImagePayload } from '../modules/ai/groqProvider.js';
import { ingestProblem } from '../modules/ai/ingest.js';
import { generateHarness } from '../modules/ai/harnessGenerator.js';
import { enrichTests } from '../modules/ai/testEnrichment.js';
import { codeTemplates } from '../modules/templates.js';

export const GROQ_KEYS_URL = 'https://console.groq.com/keys';

export function problemResponse(problemId: string) {
  const problem = store.getProblem(problemId)!;
  const tests = store.getTests(problemId);
  return {
    problem: {
      ...problem,
      rawStatement: undefined,
      groqApiKey: undefined, // user's key never leaves the server
      // never leak the reference solve() used to validate the driver
      harness: problem.harness && {
        ...problem.harness,
        languages: Object.fromEntries(
          Object.entries(problem.harness.languages).map(([k, l]) => [k, { ...l, solveImpl: undefined }]),
        ),
      },
    },
    examples: problem.examples,
    testCases: tests.map((t) => ({
      id: t.id,
      input: t.isHidden ? null : t.input,
      expectedOutput: t.isHidden ? null : t.expectedOutput,
      category: t.category,
      origin: t.origin,
      trust: t.trust,
      isHidden: t.isHidden,
    })),
    templates: codeTemplates,
  };
}

function keyError(reply: import('fastify').FastifyReply, err: BadKeyError | NoKeyError) {
  return reply.code(400).send({ code: err.code, error: err.message, keyUrl: GROQ_KEYS_URL });
}

export async function problemRoutes(app: FastifyInstance) {
  /** Kick off function-mode harness build in the background (never blocks the response). */
  function startHarnessBuild(problemId: string, userKey?: string) {
    const problem = store.getProblem(problemId)!;
    const tests = store.getTests(problemId);
    store.updateHarness(problemId, { status: 'generating', languages: {} });
    void generateHarness(problem, tests, userKey).then((h) => {
      store.updateHarness(problemId, h);
    });
  }

  /** Kick dual-solver cross-validation test enrichment in the background.
   *  Independent of the harness: it uses its own two Python reference
   *  solutions, so hard problems whose C++/Java driver fails validation
   *  still get a wide, cross-verified test pool. */
  function startTestEnrichment(problemId: string, userKey?: string) {
    const problem = store.getProblem(problemId)!;
    const trustedTests = store.getTests(problemId).filter((t) => t.trust === 'trusted');
    store.updateEnrichment(problemId, { status: 'running', added: 0 });
    void enrichTests(problem, trustedTests, userKey).then(({ enrichment, tests: derived }) => {
      if (derived.length > 0) store.addTests(problemId, derived);
      store.updateEnrichment(problemId, enrichment);
    });
  }

  /** Mode A — paste the statement as text. */
  app.post('/api/problems/generate', async (req, reply) => {
    const body = generateTextRequestSchema.parse(req.body);
    const userKey = body.groqApiKey;

    let structured: StructuredProblem;
    let parser: string;
    if (groqKey(userKey)) {
      try {
        structured = await extractFromText(body.rawStatement, userKey);
        parser = 'groq';
      } catch (err) {
        if (err instanceof BadKeyError || err instanceof NoKeyError) return keyError(reply, err);
        // transient AI failure (rate limit/network/schema) — degrade to the deterministic parser
        try {
          structured = structuredProblemSchema.parse(ruleBasedParse(body.rawStatement));
          parser = 'rule-based (ai fallback)';
        } catch {
          return reply.code(422).send({ error: `Could not parse the statement. AI: ${(err as Error).message.slice(0, 160)}` });
        }
      }
    } else {
      // no key supplied — the deterministic CodeVita-format parser still handles common layouts
      try {
        structured = structuredProblemSchema.parse(ruleBasedParse(body.rawStatement));
      } catch (err) {
        return reply.code(422).send({
          code: 'PARSE_FAILED_NEEDS_KEY',
          error: `${(err as Error).message} — add a Groq API key to parse any format.`,
          keyUrl: GROQ_KEYS_URL,
        });
      }
      parser = 'rule-based (no key)';
    }

    const { problem } = ingestProblem(structured, {
      source: 'text-paste',
      rawStatement: body.rawStatement,
      groqApiKey: groqKey(userKey) || undefined,
    });
    startHarnessBuild(problem.id, userKey);
    if (groqKey(userKey)) startTestEnrichment(problem.id, userKey);
    return { ok: true, problemId: problem.id, parser, ...problemResponse(problem.id) };
  });

  /** Mode B — upload N screenshots of the problem (needs the user's Groq key). */
  app.post('/api/problems/generate-images', async (req, reply) => {
    const parts = req.files({ limits: { fileSize: 8 * 1024 * 1024 } });
    const images: ImagePayload[] = [];
    // the key rides in a header — multipart text fields don't show up in req.files()
    const userKey = ((req.headers['x-groq-key'] as string | undefined) ?? '').trim() || undefined;
    for await (const file of parts) {
      if (!file.mimetype.startsWith('image/')) continue;
      const buf = await file.toBuffer();
      images.push({ base64: buf.toString('base64'), mimeType: file.mimetype });
    }
    if (!groqKey(userKey)) return keyError(reply, new NoKeyError());
    if (images.length === 0) return reply.code(400).send({ error: 'No image files received.' });
    if (images.length > 10) return reply.code(400).send({ error: 'Max 10 images per problem.' });

    let structured;
    try {
      structured = await extractFromImages(images, userKey);
    } catch (err) {
      if (err instanceof BadKeyError || err instanceof NoKeyError) return keyError(reply, err);
      throw err;
    }
    const rawStatement = `[${images.length} screenshot(s) extracted via ${config.groq.visionModel}]`;
    const { problem } = ingestProblem(structured, {
      source: 'image-upload',
      rawStatement,
      groqApiKey: groqKey(userKey),
    });
    startHarnessBuild(problem.id, userKey);
    if (groqKey(userKey)) startTestEnrichment(problem.id, userKey);
    return { ok: true, problemId: problem.id, parser: 'groq-vision', imageCount: images.length, ...problemResponse(problem.id) };
  });

  app.get('/api/problems/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!store.getProblem(id)) return reply.code(404).send({ error: 'Problem not found' });
    return problemResponse(id);
  });

  /** Retry the solve()-mode driver build with the visitor's current Groq key. */
  app.post('/api/problems/:id/harness-rebuild', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!store.getProblem(id)) return reply.code(404).send({ error: 'Problem not found' });
    const { groqApiKey } = (req.body ?? {}) as { groqApiKey?: string };
    if (!groqKey(groqApiKey)) return keyError(reply, new NoKeyError());
    startHarnessBuild(id, groqApiKey);
    return { ok: true, parser: 'groq' };
  });

  /** Re-run derived hidden-test cross-validation with the visitor's current Groq key. */
  app.post('/api/problems/:id/enrich-rebuild', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!store.getProblem(id)) return reply.code(404).send({ error: 'Problem not found' });
    const { groqApiKey } = (req.body ?? {}) as { groqApiKey?: string };
    if (!groqKey(groqApiKey)) return keyError(reply, new NoKeyError());
    startTestEnrichment(id, groqApiKey);
    return { ok: true };
  });

  app.get('/api/problems', async () => ({
    problems: store.listProblems().map((p) => ({
      id: p.id,
      title: p.title,
      difficulty: p.difficulty,
      source: p.source,
      createdAt: p.createdAt,
    })),
  }));
}
