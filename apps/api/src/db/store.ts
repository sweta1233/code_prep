import type { Enrichment, Harness, StoredProblem, TestCase } from '@codeprep/shared';

/**
 * V1 in-memory store. The repository surface is deliberately shaped like
 * the future PostgreSQL layer (drizzle), so swapping it out touches only
 * this file.
 */
const problems = new Map<string, StoredProblem>();
const testCases = new Map<string, TestCase[]>(); // keyed by problemId
/**
 * Accepted-submission performance history, keyed by `${problemId}:${language}`.
 * Powers the LeetCode-style "Beats X%" percentile on Submit results. Kept
 * in-memory alongside everything else — a restart wipes the pool, which is
 * fine for the local executor and matches the rest of the store's semantics.
 */
const acceptedRuns = new Map<string, Array<{ timeMs: number; memoryKb: number }>>();

export const store = {
  saveProblem(problem: StoredProblem, tests: TestCase[]) {
    problems.set(problem.id, problem);
    testCases.set(problem.id, tests);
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
    return fresh.length;
  },
  updateHarness(problemId: string, harness: Harness) {
    const problem = problems.get(problemId);
    if (problem) problems.set(problemId, { ...problem, harness });
  },
  updateEnrichment(problemId: string, enrichment: Enrichment) {
    const problem = problems.get(problemId);
    if (problem) problems.set(problemId, { ...problem, enrichment });
  },
  recordAccepted(problemId: string, language: string, timeMs: number, memoryKb: number) {
    const key = `${problemId}:${language}`;
    const list = acceptedRuns.get(key) ?? [];
    list.push({ timeMs, memoryKb });
    // keep the pool bounded so percentiles stay cheap
    if (list.length > 500) list.shift();
    acceptedRuns.set(key, list);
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
};
