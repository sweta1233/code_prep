import type { ExecutionResult, TestCase } from '@codeprep/shared';
import { executor } from '../execution/index.js';
import { cacheKey, getCached, putCache } from '../cache/resultCache.js';
import type { Comparator } from './comparators.js';

export interface GradedTest {
  result: ExecutionResult;
  cached: boolean;
}

/** Run one test through the executor (with sha256 result cache + token polling). */
export async function runAgainstTest(
  source: string,
  language: string,
  test: Pick<TestCase, 'id' | 'input'>,
  cpuTimeLimitMs: number,
): Promise<GradedTest> {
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

/** Grade an execution result against expected output using the problem comparator. */
export function gradeExecution(
  result: ExecutionResult,
  expected: string,
  comparator: Comparator,
): { verdict: 'ACE' | 'WA' | 'PE' | 'TLE' | 'MLE' | 'RE' | 'CE' | 'IE'; detail?: string } {
  switch (result.status) {
    case 'timeout': return { verdict: 'TLE' };
    case 'memory-limit': return { verdict: 'MLE' };
    case 'runtime-error': return { verdict: 'RE' };
    case 'compile-error': return { verdict: 'CE' };
    case 'internal-error': return { verdict: 'IE', detail: result.stderr };
    default: {
      const cmp = comparator.compare(expected, result.stdout ?? '');
      return { verdict: cmp.verdict, detail: cmp.detail };
    }
  }
}
