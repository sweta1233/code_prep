import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { config, groqKey } from './config.js';
import { store, loadStoreFromDb, flushWrites } from './db/store.js';
import { initDb } from './db/client.js';
import { executorIsLocal } from './modules/execution/index.js';
import type { FastifyInstance } from 'fastify';
import { ruleBasedParse } from './modules/ai/ruleBased.js';
import { ingestProblem } from './modules/ai/ingest.js';
import { problemRoutes } from './routes/problems.js';
import { submissionRoutes } from './routes/submissions.js';
import { feedbackRoutes } from './routes/feedback.js';
import { statsRoutes } from './routes/stats.js';
import { keyRoutes } from './routes/keys.js';
import { consumeQuota, loadKeys, verifyKey } from './modules/apiKeys.js';
import { openapiSpec } from './openapi.js';
import { BEETLE_STATEMENT, CURATED_PROBLEM_ID, validateCuratedHarness } from './seed/curatedBeetle.js';

const app = Fastify({ logger: { transport: undefined, level: 'info' } });

await app.register(cors, { origin: process.env.ALLOWED_ORIGIN || true });
await app.register(rateLimit, { max: 30, timeWindow: '1 minute' });
await app.register(multipart, { limits: { fileSize: 8 * 1024 * 1024, files: 10 } });

// ── Public API surface ─────────────────────────────────────────────────
// Every route below is registered TWICE: keyless under /api (the web app)
// and Bearer-key-guarded under /api/v1 (third-party integrations). Route
// functions use relative paths so both prefixes compose cleanly.
async function apiRoutes(app: FastifyInstance) {
  app.get('/health', async () => ({
    ok: true,
    executor: executorIsLocal ? 'local-dev' : 'judge0',
    ai: groqKey() ? 'groq (env key)' : 'groq (user keys)',
    languages: config.availableLanguages,
  }));
  await app.register(problemRoutes);
  await app.register(submissionRoutes);
  await app.register(feedbackRoutes);
  await app.register(statsRoutes);
}

// Machine-readable contract + browsable docs (Scalar UI, zero server deps).
app.get('/api/openapi.json', async (_req, reply) => reply.type('application/json').send(openapiSpec));
app.get('/api/docs', async (_req, reply) =>
  reply
    .type('text/html')
    .send(
      '<!doctype html><html><head><meta charset="utf-8"><title>CodePrep API Reference</title>' +
        '<meta name="viewport" content="width=device-width, initial-scale=1"></head>' +
        '<body><div id="app"></div>' +
        '<script id="api-reference" data-url="/api/openapi.json" src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>' +
        '</body></html>',
    ),
);

// MUST be set BEFORE plugin registration — awaited register() instantiates
// the route tree, and a root error handler attached afterwards is ignored.
app.setErrorHandler((err, _req, reply) => {
  // detect Zod by shape, not name/instanceof — both fail with ESM/CJS module duplication
  if (Array.isArray((err as { issues?: unknown }).issues)) {
    const issues = (err as unknown as { issues: { path: (string | number)[]; message: string }[] }).issues;
    return reply.code(400).send({ error: 'Invalid request', details: issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
  }
  const statusCode = (err as { statusCode?: number }).statusCode;
  app.log.error(err);
  return reply.code(statusCode && statusCode >= 400 ? statusCode : 500).send({ error: err.message });
});

await app.register(apiRoutes, { prefix: '/api' });

// The integration surface: identical routes behind a Bearer API key.
await app.register(
  async (v1) => {
    v1.addHook('onRequest', async (req, reply) => {
      const auth = String(req.headers.authorization ?? '');
      const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : String(req.headers['x-api-key'] ?? '').trim();
      const info = key ? await verifyKey(key) : null;
      if (!info) {
        return reply.code(401).send({
          error: 'Missing or invalid API key',
          hint: 'Send Authorization: Bearer <apiKey>. Get one free: codeprep-gules.vercel.app/developers. Docs: /api/docs',
        });
      }
      // Per-key daily quota (self-serve keys are capped; admin keys are not).
      const quota = consumeQuota(info);
      if (!quota.allowed) {
        return reply.code(429).send({
          error: `Daily limit of ${info.dailyLimit} requests reached for this key — it resets at midnight UTC.`,
        });
      }
      if (Number.isFinite(quota.remaining)) {
        reply.header('x-key-requests-remaining', String(quota.remaining));
      }
    });
    await v1.register(apiRoutes);
  },
  { prefix: '/api/v1' },
);

await app.register(keyRoutes);

/** Curated seed: Beetle and Honey with human-written, judge-validated drivers. */
async function seedCurated() {
  if (store.getProblem(CURATED_PROBLEM_ID)) {
    app.log.info(`[seed] Beetle already persisted (${CURATED_PROBLEM_ID}) — skipping`);
    return;
  }
  try {
    const structured = ruleBasedParse(BEETLE_STATEMENT);
    const { problem, tests } = ingestProblem(structured, {
      source: 'curated',
      rawStatement: BEETLE_STATEMENT,
      id: CURATED_PROBLEM_ID,
    });
    store.updateHarness(problem.id, { status: 'generating', languages: {} });
    const harness = await validateCuratedHarness(problem, tests);
    store.updateHarness(problem.id, harness);
    const ok = Object.entries(harness.languages).filter(([, l]) => l.validated).map(([k]) => k);
    app.log.info(`[seed] Beetle ${problem.id} — validated drivers: ${ok.join(', ') || 'none'}`);
  } catch (err) {
    app.log.warn({ err }, '[seed] curated problem failed');
  }
}

try {
  await initDb(); // graceful: falls back to in-memory when DATABASE_URL is unset/unreachable
  await loadStoreFromDb();
  await loadKeys(); // live API keys survive restarts when the DB is up
  await app.listen({ port: config.port, host: '0.0.0.0' });
  app.log.info(`CodePrep API on :${config.port} (executor=${executorIsLocal ? 'local-dev' : 'judge0'}, ai=${groqKey() ? 'groq (env key)' : 'groq (user keys)'}, db=${store.listProblems().length ? 'restored' : 'empty'})`);
  void seedCurated();
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

// Drain pending write-through upserts before exiting (tsx watch restarts too).
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await flushWrites();
    await app.close();
    process.exit(0);
  });
}
