import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { config, groqKey } from './config.js';
import { store, loadStoreFromDb, flushWrites } from './db/store.js';
import { initDb } from './db/client.js';
import { executorIsLocal } from './modules/execution/index.js';
import { ruleBasedParse } from './modules/ai/ruleBased.js';
import { ingestProblem } from './modules/ai/ingest.js';
import { problemRoutes } from './routes/problems.js';
import { submissionRoutes } from './routes/submissions.js';
import { feedbackRoutes } from './routes/feedback.js';
import { statsRoutes } from './routes/stats.js';
import { BEETLE_STATEMENT, CURATED_PROBLEM_ID, validateCuratedHarness } from './seed/curatedBeetle.js';

const app = Fastify({ logger: { transport: undefined, level: 'info' } });

await app.register(cors, { origin: process.env.ALLOWED_ORIGIN || true });
await app.register(rateLimit, { max: 30, timeWindow: '1 minute' });
await app.register(multipart, { limits: { fileSize: 8 * 1024 * 1024, files: 10 } });

app.get('/api/health', async () => ({
  ok: true,
  executor: executorIsLocal ? 'local-dev' : 'judge0',
  ai: groqKey() ? 'groq (env key)' : 'groq (user keys)',
  languages: config.availableLanguages,
}));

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

await app.register(problemRoutes);
await app.register(submissionRoutes);
await app.register(feedbackRoutes);
await app.register(statsRoutes);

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
