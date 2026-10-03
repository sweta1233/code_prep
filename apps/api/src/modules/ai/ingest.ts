import { customAlphabet } from 'nanoid';
import type { StoredProblem, StructuredProblem, TestCase } from '@codeprep/shared';
import { store } from '../../db/store.js';
import { inferComparator } from '../judging/comparators.js';

const pid = customAlphabet('abcdefghijklmnopqrstuvwxyz0123456789', 10);

/**
 * Turns a StructuredProblem (from rule-based parser OR vision AI) into a
 * stored problem + its initial TRUSTED test pool.
 *
 * Trust rule (the core of this whole product):
 *   - the problem's own worked examples => trusted, visible
 *   - anything AI-invented later        => unverified until an oracle runs it
 */
export function ingestProblem(
  structured: StructuredProblem,
  meta: { source: StoredProblem['source']; rawStatement: string; groqApiKey?: string },
): { problem: StoredProblem; tests: TestCase[] } {
  const problemId = pid();

  const problem: StoredProblem = {
    ...structured,
    id: problemId,
    source: meta.source,
    rawStatement: meta.rawStatement,
    groqApiKey: meta.groqApiKey,
    comparator: inferComparator(structured.outputFormat, structured.examples),
    createdAt: new Date().toISOString(),
  };

  const tests: TestCase[] = structured.examples.map((ex) => ({
    id: pid(),
    problemId,
    input: ex.input,
    expectedOutput: ex.output,
    origin: 'example',
    category: 'example',
    trust: 'trusted',
    isHidden: false,
  }));

  store.saveProblem(problem, tests);
  return { problem, tests };
}
