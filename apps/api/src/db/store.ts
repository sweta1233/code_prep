import type { Enrichment, Harness, StoredProblem, TestCase } from '@codeprep/shared';
import { dbEnabled, getPool } from './client.js';

/**
 * Write-through repository.
 *
 * Reads stay synchronous off the in-memory Maps (every route/handler keeps
 * the exact same call signatures as V1). Writes update the Maps immediately
 * AND schedule a Postgres upsert on a serialized queue, so state survives a
 * restart. On boot, `loadStoreFromDb()` repopulates the Maps.
 *
 * If the DB is disabled (no DATABASE_URL / unreachable) this degrades to the
 * old pure in-memory behaviour with zero other code changes.
 */
const problems = new Map<string, StoredProblem>();
const testCases = new Map<string, TestCase[]>(); // keyed by problemId
/**
 * Accepted-submission performance history, keyed by `${problemId}:${language}`.
 * Powers the LeetCode-style "Beats X%" percentile on Submit results. The pool
 * is bounded to the latest 500 runs per key in memory; Postgres keeps the full
 * history and the loader replays only the newest 500 per key.
 */
const acceptedRuns = new Map<string, Array<{ timeMs: number; memoryKb: number }>>();

/**
 * Set of every distinct device that has ever opened the app (the homepage
 * visitor counter). Backed by the `visitors` table so the total survives
 * restarts; in DB-disabled dev mode it is memory-only and resets on boot.
 */
const visitors = new Set<string>();

/**
 * Serialized write queue — guarantees upserts land in call order (e.g. the
 * harness 'generating' marker must never overwrite the final validated
 * harness that follows it). Fire-and-forget; failures are logged, not thrown.
 */
let writeChain: Promise<void> = Promise.resolve();
function enqueue(label: string, fn: () => Promise<unknown>) {
  if (!dbEnabled()) return;
  writeChain = writeChain
    .then(async () => {
      await fn();
    })
    .catch((err) => console.warn(`[db] write failed (${label}): ${(err as Error).message}`));
}

/** Best-effort wait for the queue to drain (used before graceful shutdown/tests). */
export function flushWrites(): Promise<void> {
  return writeChain;
}

async function upsertProblem(problem: StoredProblem) {
  await getPool()!.query(
    `INSERT INTO problems (id, data) VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
    [problem.id, JSON.stringify(problem)],
  );
}

async function insertTests(tests: TestCase[]) {
  if (tests.length === 0) return;
  for (const t of tests) {
    await getPool()!.query(
      `INSERT INTO test_cases (id, problem_id, data) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
      [t.id, t.problemId, JSON.stringify(t)],
    );
  }
}

/** Repopulate the in-memory Maps from Postgres. Call once, before listen(). */
export async function loadStoreFromDb() {
  if (!dbEnabled()) return;
  const pool = getPool()!;
  const [{ rows: pRows }, { rows: tRows }, { rows: rRows }, { rows: vRows }] = await Promise.all([
    pool.query('SELECT data FROM problems'),
    pool.query('SELECT data FROM test_cases'),
    pool.query(
      `SELECT problem_id, language, time_ms, memory_kb FROM (
         SELECT *, ROW_NUMBER() OVER
           (PARTITION BY problem_id, language ORDER BY id DESC) AS rn
         FROM accepted_runs
       ) t WHERE rn <= 500 ORDER BY id ASC`,
    ),
    pool.query('SELECT id FROM visitors'),
  ]);
  problems.clear();
  testCases.clear();
  acceptedRuns.clear();
  visitors.clear();
  for (const r of vRows) visitors.add(String(r.id));
  for (const r of pRows) problems.set((r.data as StoredProblem).id, r.data);
  for (const r of tRows) {
    const t = r.data as TestCase;
    if (t.origin === 'variant') continue; // robustness variants retired — skip on load
    const list = testCases.get(t.problemId) ?? [];
    list.push(t);
    testCases.set(t.problemId, list);
  }
  for (const r of rRows) {
    const key = `${r.problem_id}:${r.language}`;
    const list = acceptedRuns.get(key) ?? [];
    list.push({ timeMs: Number(r.time_ms), memoryKb: Number(r.memory_kb) });
    acceptedRuns.set(key, list);
  }
  console.log(
    `[db] loaded ${problems.size} problem(s), ${tRows.length} test(s), ${rRows.length} accepted run(s), ${visitors.size} visitor(s)`,
  );
}

export const store = {
  saveProblem(problem: StoredProblem, tests: TestCase[]) {
    problems.set(problem.id, problem);
    testCases.set(problem.id, tests);
    enqueue('saveProblem', async () => {
      await upsertProblem(problem);
      await insertTests(tests);
    });
  },
  getProblem(id: string) {
    return problems.get(id);
  },
  listProblems() {
    return [...problems.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  getTests(problemId: string) {
    return testCases.get(problemId) ?? [];
  },
  addTests(problemId: string, tests: TestCase[]) {
    const existing = testCases.get(problemId) ?? [];
    const seen = new Set(existing.map((t) => t.input));
    const fresh = tests.filter((t) => !seen.has(t.input)); // never duplicate an example verbatim
    testCases.set(problemId, [...existing, ...fresh]);
    enqueue('addTests', () => insertTests(fresh));
    return fresh.length;
  },
  updateHarness(problemId: string, harness: Harness) {
    const problem = problems.get(problemId);
    if (!problem) return;
    const next = { ...problem, harness };
    problems.set(problemId, next);
    enqueue('updateHarness', () => upsertProblem(next));
  },
  updateEnrichment(problemId: string, enrichment: Enrichment) {
    const problem = problems.get(problemId);
    if (!problem) return;
    const next = { ...problem, enrichment };
    problems.set(problemId, next);
    enqueue('updateEnrichment', () => upsertProblem(next));
  },
  /**
   * Patch human-readable prose fields from a background AI re-parse. Deliberately
   * EXCLUDES examples/tests/harness/enrichment — those are validated ground truth
   * and must never be mutated after the fact. Only upgrades readability.
   */
  updateProblemMeta(
    problemId: string,
    patch: Partial<Pick<StoredProblem, 'description' | 'inputFormat' | 'outputFormat' | 'constraints' | 'difficulty' | 'timeLimitSecs'>>,
  ) {
    const problem = problems.get(problemId);
    if (!problem) return;
    const next = { ...problem, ...patch };
    problems.set(problemId, next);
    enqueue('updateProblemMeta', () => upsertProblem(next));
  },
  recordAccepted(problemId: string, language: string, timeMs: number, memoryKb: number) {
    const key = `${problemId}:${language}`;
    const list = acceptedRuns.get(key) ?? [];
    list.push({ timeMs, memoryKb });
    // keep the pool bounded so percentiles stay cheap
    if (list.length > 500) list.shift();
    acceptedRuns.set(key, list);
    enqueue('recordAccepted', () =>
      getPool()!.query(
        'INSERT INTO accepted_runs (problem_id, language, time_ms, memory_kb) VALUES ($1, $2, $3, $4)',
        [problemId, language, timeMs, memoryKb],
      ),
    );
  },
  /**
   * Percentile (0-100) of a given time/memory vs the pool of accepted runs
   * for this problem+language. Higher is better (faster / lighter). Returns
   * undefined when the pool is too small to be meaningful (< 3 entries).
   */
  percentileFor(
    problemId: string,
    language: string,
    timeMs: number,
    memoryKb: number,
  ): { timeBeats?: number; memoryBeats?: number; peerCount: number } {
    const list = acceptedRuns.get(`${problemId}:${language}`) ?? [];
    if (list.length < 3) return { peerCount: list.length };
    const slower = list.filter((r) => r.timeMs > timeMs).length;
    const heavier = list.filter((r) => r.memoryKb > memoryKb).length;
    const pct = (n: number) => Math.max(1, Math.min(99, Math.round((n / list.length) * 100)));
    return { timeBeats: pct(slower), memoryBeats: pct(heavier), peerCount: list.length };
  },

  /**
   * Register a device for the homepage "total visitors" counter. Deduped by the
   * client's persistent UUID, so repeat visits from the same browser count once.
   * Returns whether this call was a brand-new visitor (for optimistic UI).
   */
  recordVisitor(id: string): boolean {
    if (visitors.has(id)) return false;
    visitors.add(id);
    enqueue('recordVisitor', () =>
      getPool()!.query('INSERT INTO visitors (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [id]),
    );
    return true;
  },
  totalVisitors(): number {
    return visitors.size;
  },
};
