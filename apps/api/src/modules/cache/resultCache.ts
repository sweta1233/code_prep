import { createHash } from 'node:crypto';
import type { ExecutionResult } from '@codeprep/shared';

/**
 * sha256(normalizedSource + language + testCaseId) -> result.
 * Debug-loop resubmits (the dominant pattern) skip already-passing tests.
 */
const cache = new Map<string, ExecutionResult>();

export function normalizeSource(source: string): string {
  return source.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
}

export function cacheKey(source: string, language: string, testCaseId: string): string {
  return createHash('sha256').update(`${normalizeSource(source)}|${language}|${testCaseId}`).digest('hex');
}

export function getCached(key: string): ExecutionResult | undefined {
  return cache.get(key);
}

export function putCache(key: string, result: ExecutionResult): void {
  // only worth caching successful runs; failures are cheap to redo
  if (result.status === 'accepted') cache.set(key, result);
}
