import { customAlphabet } from 'nanoid';
import type { StoredProblem, StructuredProblem, TestCase } from '@codeprep/shared';
import { store } from '../../db/store.js';
import { inferComparator } from '../judging/comparators.js';

const pid = customAlphabet('abcdefghijklmnopqrstuvwxyz0123456789', 10);

/* ------------------------------------------------------------------ *
 *  LeetCode-style input normalisation (deterministic, no AI)
 *
 *  LeetCode renders worked examples as `s = "Hello World"` /
 *  `nums = [1,2,3], target = 9` — a human-readable assignment form, NOT
 *  the raw bytes a stdin solution actually reads. Feeding that literal
 *  text to the oracle (and to user submissions) is self-contradictory
 *  with the declared "Input format", and is the root cause of the
 *  "RE, got \"\"" / wrong-answer derivation failures. Here we convert
 *  those examples back to real stdin so the oracle and the submission
 *  are fed the SAME bytes the statement's input format describes.
 *
 *  Conservative by design: only rewrites when EVERY segment is a clean
 *  `name = value` assignment with a parseable value. Competitive /
 *  CodeVita stdin (no assignment shape) is returned untouched, and an
 *  ambiguous shape is left alone rather than guessed — the downstream
 *  statement-example gate still validates, so a bad mapping can never
 *  mint a WRONG test, it simply fails to reproduce and derives nothing.
 * ------------------------------------------------------------------ */
type ExampleLike = { input: string; output: string; explanation?: string };

function normalizeExampleInputs<T extends ExampleLike>(examples: T[]): T[] {
  return examples.map((ex) => {
    const norm = normalizeLeetcodeInput(ex.input);
    return norm === null ? ex : { ...ex, input: norm };
  });
}

/** Returns the cleaned stdin, or null when the input isn't LeetCode display form. */
function normalizeLeetcodeInput(raw: string): string | null {
  const text = raw.replace(/\r\n/g, '\n').trim();
  if (!text || !text.includes('=')) return null;

  // One assignment per line wins; otherwise treat the single line as
  // comma-separated top-level assignments.
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const segments =
    lines.length > 1 ? lines : splitTopLevel(text, ',').map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return null;

  const values: string[] = [];
  for (const seg of segments) {
    const m = seg.match(/^([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/);
    if (!m) return null; // a segment that isn't `name = value` → not display form
    const v = renderLeetcodeValue(m[2].trim());
    if (v === null) return null; // unknown value shape → leave the whole input alone
    values.push(v);
  }
  // Single arg → just its value; multiple args → one per line (common convention).
  return values.join('\n');
}

function renderLeetcodeValue(v: string): string | null {
  const q = v.match(/^"((?:[^"\\]|\\.)*)"$/) ?? v.match(/^'((?:[^'\\]|\\.)*)'$/);
  if (q) return unescapeLeetcode(q[1]);
  if (v.startsWith('[') && v.endsWith(']')) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return ''; // empty array → empty line
    const items = splitTopLevel(inner, ',').map((s) => s.trim());
    return items
      .map((it) => {
        const iq = it.match(/^"((?:[^"\\]|\\.)*)"$/) ?? it.match(/^'((?:[^'\\]|\\.)*)'$/);
        return iq ? unescapeLeetcode(iq[1]) : it;
      })
      .join(' ');
  }
  if (/^-?\d+(?:\.\d+)?$/.test(v) || /^(true|false|null)$/.test(v)) return v;
  return null;
}

function unescapeLeetcode(s: string): string {
  return s.replace(/\\(.)/g, (_m, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
}

/** Split on `sep` only at depth 0, ignoring separators inside quotes/brackets. */
function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let inStr: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      cur += ch;
      if (ch === '\\') { cur += s[++i] ?? ''; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; cur += ch; continue; }
    if (ch === '[' || ch === '(' || ch === '{') { depth++; cur += ch; continue; }
    if (ch === ']' || ch === ')' || ch === '}') { depth--; cur += ch; continue; }
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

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
  meta: {
    source: StoredProblem['source'];
    rawStatement: string;
    groqApiKey?: string;
    referenceSolution?: string;
    referenceLanguage?: 'python3' | 'cpp17';
    id?: string;
  },
): { problem: StoredProblem; tests: TestCase[] } {
  // Curated seeds pass a fixed id so it stays stable across restarts.
  const problemId = meta.id ?? pid();

  // Convert LeetCode display-form examples (`s = "hi"`) to real stdin once, up
  // front — so the stored examples, the trusted test pool, the oracle, and the
  // user's own submissions are all fed the SAME bytes the input format implies.
  const examples = normalizeExampleInputs(structured.examples);

  const problem: StoredProblem = {
    ...structured,
    examples,
    id: problemId,
    source: meta.source,
    rawStatement: meta.rawStatement,
    groqApiKey: meta.groqApiKey,
    referenceSolution: meta.referenceSolution,
    referenceLanguage: meta.referenceLanguage,
    comparator: inferComparator(structured.outputFormat, examples),
    createdAt: new Date().toISOString(),
  };

  const tests: TestCase[] = examples.map((ex) => ({
    id: pid(),
    problemId,
    input: ex.input,
    expectedOutput: ex.output,
    origin: 'example',
    category: 'example',
    trust: 'trusted',
    isHidden: false,
  }));

  // Robustness whitespace variants were retired by decision — the pool is
  // statement examples (+ derived hidden tests) only.

  store.saveProblem(problem, tests);
  return { problem, tests };
}
