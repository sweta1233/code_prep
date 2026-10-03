import type { FastifyInstance } from 'fastify';
import { customAlphabet } from 'nanoid';
import {
  assembleSource,
  runRequestSchema,
  type ExecutionResult,
  type SubmissionResponse,
  type TestOutcome,
  type Verdict,
} from '@codeprep/shared';
import { store } from '../db/store.js';
import { executor, executorIsLocal } from '../modules/execution/index.js';
import { makeComparator } from '../modules/judging/comparators.js';
import { cacheKey, getCached, putCache } from '../modules/cache/resultCache.js';

const sid = customAlphabet('abcdefghijklmnopqrstuvwxyz0123456789', 12);

function execVerdictFrom(r: ExecutionResult): Verdict | null {
  switch (r.status) {
    case 'timeout': return 'TLE';
    case 'memory-limit': return 'MLE';
    case 'runtime-error': return 'RE';
    case 'compile-error': return 'CE';
    case 'internal-error': return 'IE';
    default: return null; // 'accepted' => let the comparator decide
  }
}

async function runOneTest(
  source: string,
  language: string,
  test: { id: string; input: string; expectedOutput: string },
  cpuTimeLimitMs: number,
): Promise<{ result: ExecutionResult; cached: boolean }> {
  const key = cacheKey(source, language, test.id);
  const hit = getCached(key);
  if (hit) return { result: hit, cached: true };

  const job = await executor.submit({
    language: language as never,
    sourceCode: source,
    stdin: test.input,
    cpuTimeLimitMs,
    memoryLimitKb: 256 * 1024,
  });

  // async token polling — works for both executors (local resolves instantly)
  for (let i = 0; i < 60; i++) {
    const polled = await executor.poll(job);
    if (polled !== 'pending') {
      putCache(key, polled);
      return { result: polled, cached: false };
    }
    await new Promise((res) => setTimeout(res, 500));
  }
  return { result: { status: 'internal-error', stderr: 'execution timed out polling' }, cached: false };
}

export async function submissionRoutes(app: FastifyInstance) {
  app.post('/api/submissions', async (req, reply): Promise<SubmissionResponse | { error: string }> => {
    const body = runRequestSchema.parse(req.body);
    const problem = store.getProblem(body.problemId);
    if (!problem) return reply.code(404).send({ error: 'Problem not found' });

    const allTests = store.getTests(body.problemId).filter((t) => t.trust === 'trusted');
    // RUN    -> just the problem's own worked examples (fast feedback)
    // SUBMIT -> the full trusted pool (examples + derived hidden + robustness)
    const tests = body.mode === 'run' ? allTests.filter((t) => t.origin === 'example') : allTests;
    if (tests.length === 0) return reply.code(422).send({ error: 'No trusted tests available for this problem yet.' });

    const comparator = makeComparator(problem.comparator);
    const cpuTimeLimitMs = problem.timeLimitSecs * 1000;

    // Function mode (LeetCode-style): the backend injects the user's solve()
    // into the validated driver template before execution. The user never
    // sees or writes main()/parsing/printing.
    let sourceCode = body.sourceCode;
    if (body.style === 'function') {
      const hl = problem.harness?.languages[body.language];
      if (!hl?.validated) {
        return reply.code(422).send({ error: 'Function mode is not available for this problem/language (driver not validated). Use full-program mode instead.' });
      }
      sourceCode = assembleSource(hl.template, body.sourceCode);
    }

    const results: TestOutcome[] = [];
    let compileOutput: string | undefined;
    let passed = 0;
    let total = 0;
    let worstTime = 0;
    let peakMemory = 0;

    for (let i = 0; i < tests.length; i++) {
      const test = tests[i];
      const { result, cached } = await runOneTest(sourceCode, body.language, test, cpuTimeLimitMs);
      total++;
      worstTime = Math.max(worstTime, result.cpuTimeMs ?? 0);
      peakMemory = Math.max(peakMemory, result.memoryKb ?? 0);

      const execVerdict = execVerdictFrom(result);
      let verdict: Verdict;
      let detail: string | undefined;

      if (execVerdict) {
        verdict = execVerdict;
        if (verdict === 'CE') compileOutput = result.compileMessage ?? result.stderr ?? undefined;
      } else {
        const cmp = comparator.compare(test.expectedOutput, result.stdout ?? '');
        verdict = cmp.verdict;
        detail = cmp.detail;
      }

      if (verdict === 'ACE') passed++;

      results.push({
        testCaseId: test.id,
        testNo: i + 1,
        verdict,
        input: test.isHidden ? undefined : test.input,
        expected: test.isHidden ? undefined : test.expectedOutput,
        actual: test.isHidden ? undefined : result.stdout?.trim() ?? (detail ? undefined : ''),
        compileMessage: verdict === 'CE' ? (result.compileMessage ?? result.stderr ?? undefined) : undefined,
        stderr: verdict === 'RE' ? (result.stderr?.slice(0, 500) ?? undefined) : undefined,
        timeMs: result.cpuTimeMs,
        memoryKb: result.memoryKb,
        cached,
        visible: !test.isHidden,
      });

      // compile/internal errors on test 1 make the rest pointless
      if (verdict === 'CE' || verdict === 'IE') break;
    }

    const finalVerdict: Verdict =
      results.find((r) => r.verdict === 'CE')?.verdict ??
      results.find((r) => r.verdict === 'IE')?.verdict ??
      results.find((r) => r.verdict === 'TLE')?.verdict ??
      results.find((r) => r.verdict === 'MLE')?.verdict ??
      results.find((r) => r.verdict === 'RE')?.verdict ??
      results.find((r) => r.verdict === 'WA')?.verdict ??
      results.find((r) => r.verdict === 'PE')?.verdict ??
      'ACE';

    const isAccepted = passed === total && total > 0;
    const overall: Verdict = isAccepted ? 'ACE' : finalVerdict;

    // Percentiles are only meaningful on Submit (full pool) and only for
    // accepted runs — that's what LeetCode shows. Compute BEFORE recording
    // so the current submission doesn't count against itself.
    let timeBeats: number | undefined;
    let memoryBeats: number | undefined;
    let peerCount: number | undefined;
    if (body.mode === 'submit' && isAccepted) {
      const pct = store.percentileFor(body.problemId, body.language, worstTime, peakMemory);
      timeBeats = pct.timeBeats;
      memoryBeats = pct.memoryBeats;
      peerCount = pct.peerCount;
      store.recordAccepted(body.problemId, body.language, worstTime, peakMemory);
    }

    return {
      submissionId: sid(),
      verdict: overall,
      passed,
      total,
      timeMs: worstTime,
      memoryKb: peakMemory,
      timeBeats,
      memoryBeats,
      peerCount,
      mock: executorIsLocal,
      results,
    };
  });
}
