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
      referenceSolution: undefined, // the oracle stays server-side; clients only see the flag
      hasReference: Boolean(problem.referenceSolution?.trim()),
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
    void enrichTests(problem, trustedTests, userKey)
      .then(({ enrichment, tests: derived }) => {
        if (derived.length > 0) store.addTests(problemId, derived);
        store.updateEnrichment(problemId, enrichment);
      })
      // an escaping rejection would take down the whole API — degrade honestly instead
      .catch((err) => {
        store.updateEnrichment(problemId, { status: 'failed', reason: `internal error: ${(err as Error).message.slice(0, 200)}`, added: 0 });
      });
  }

  /**
   * Background prose polish. When the fast rule-based parse served the
   * workspace but a Groq key is present, re-parse with AI and upgrade ONLY the
   * readability fields (description / formats / constraints / difficulty). The
   * validated examples, tests, harness and enrichment are never touched. If the
   * AI call is slow or fails, the user already has a working workspace — they
   * simply never see the polish land. Zero downside, zero blocking.
   */
  function startAiEnhance(problemId: string, rawStatement: string, userKey?: string) {
    void extractFromText(rawStatement, userKey)
      .then((ai) => {
        const patch: Partial<Pick<import('@codeprep/shared').StoredProblem, 'description' | 'inputFormat' | 'outputFormat' | 'constraints' | 'difficulty' | 'timeLimitSecs'>> = {};
        if (ai.description?.trim()) patch.description = ai.description.trim();
        if (ai.inputFormat?.trim()) patch.inputFormat = ai.inputFormat.trim();
        if (ai.outputFormat?.trim()) patch.outputFormat = ai.outputFormat.trim();
        if (ai.constraints?.length) patch.constraints = ai.constraints;
        if (ai.difficulty?.trim()) patch.difficulty = ai.difficulty.trim();
        if (ai.timeLimitSecs) patch.timeLimitSecs = ai.timeLimitSecs;
        if (Object.keys(patch).length) store.updateProblemMeta(problemId, patch);
      })
      .catch(() => {
        /* background polish — silent; the deterministic workspace already shipped */
      });
  }

  /** Mode A — paste the statement as text. */
  app.post('/api/problems/generate', async (req, reply) => {
    const body = generateTextRequestSchema.parse(req.body);
    const userKey = body.groqApiKey;

    // Deterministic-FIRST: if our parser understands the layout, serve the
    // workspace immediately (~ms, free, never hangs). AI is demoted to (a) the
    // fallback for layouts we can't parse and (b) a non-blocking background
    // polish. This is the whole reason a clean paste no longer spins for 45s.
    let structured: StructuredProblem;
    let parser: string;
    let usedRuleBased = false;
    try {
      structured = structuredProblemSchema.parse(ruleBasedParse(body.rawStatement));
      parser = 'rule-based';
      usedRuleBased = true;
    } catch {
      // rule-based couldn't read it — AI is genuinely required here
      if (!groqKey(userKey)) {
        return reply.code(422).send({
          code: 'PARSE_FAILED_NEEDS_KEY',
          error: 'Could not auto-read this layout — add a Groq API key to parse any format.',
          keyUrl: GROQ_KEYS_URL,
        });
      }
      try {
        structured = await extractFromText(body.rawStatement, userKey);
        parser = 'groq';
      } catch (err) {
        if (err instanceof BadKeyError || err instanceof NoKeyError) return keyError(reply, err);
        return reply.code(422).send({ error: `Could not parse the statement. AI: ${(err as Error).message.slice(0, 160)}` });
      }
    }

    const { problem } = ingestProblem(structured, {
      source: 'text-paste',
      rawStatement: body.rawStatement,
      groqApiKey: groqKey(userKey) || undefined,
      referenceSolution: body.referenceSolution?.trim() || undefined,
      referenceLanguage: body.referenceLanguage,
    });
    startHarnessBuild(problem.id, userKey);
    // a pasted reference mints hidden tests with NO AI — enrichment is worth
    // running even keyless when the oracle is present
    if (groqKey(userKey) || problem.referenceSolution) startTestEnrichment(problem.id, userKey);
    // served fast via rule-based but a key is available → polish the prose in
    // the background; it surfaces on the client's existing 3s poll.
    if (usedRuleBased && groqKey(userKey)) startAiEnhance(problem.id, body.rawStatement, userKey);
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

  /** Retry the solve()-mode driver build — uses the visitor's current key,
   *  falling back to the key already stored on the problem at creation. */
  app.post('/api/problems/:id/harness-rebuild', async (req, reply) => {
    const { id } = req.params as { id: string };
    const problem = store.getProblem(id);
    if (!problem) return reply.code(404).send({ error: 'Problem not found' });
    const { groqApiKey } = (req.body ?? {}) as { groqApiKey?: string };
    const key = groqKey(groqApiKey) || groqKey(problem.groqApiKey);
    if (!key) return keyError(reply, new NoKeyError());
    startHarnessBuild(id, key);
    return { ok: true, parser: 'groq' };
  });

  /** Re-run derived hidden-test cross-validation — same key fallback as above.
   *  A problem with a pasted reference solution needs NO key at all: the
   *  user's own validated solution is the oracle. */
  app.post('/api/problems/:id/enrich-rebuild', async (req, reply) => {
    const { id } = req.params as { id: string };
    const problem = store.getProblem(id);
    if (!problem) return reply.code(404).send({ error: 'Problem not found' });
    const { groqApiKey } = (req.body ?? {}) as { groqApiKey?: string };
    const key = groqKey(groqApiKey) || groqKey(problem.groqApiKey);
    if (!key && !problem.referenceSolution?.trim()) return keyError(reply, new NoKeyError());
    startTestEnrichment(id, key);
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
