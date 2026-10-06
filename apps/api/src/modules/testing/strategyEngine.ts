/**
 * Test Strategy Engine v1 — deterministic, constraint-aware input generation.
 *
 * The problem with example-only generation: it can only INTERPOLATE between the
 * tiny values worked examples happen to use, so a statement that says
 * "1<=N<=10^5" never gets a max-size test and O(n²) solutions sail through.
 * This engine reads the problem's OWN printed constraints, widens the inferred
 * input shape to those bounds, and emits structured strategy families:
 *
 *   min          — smallest legal input (degenerate-case traps)
 *   max          — largest legal input, capped for transport (TLE traps)
 *   all-min / all-max — every value at its constraint extreme
 *   alternating  — values zig-zag between extremes (off-by-one traps)
 *   boundary-mix — values drawn from {lo, lo+1, hi-1, hi} only
 *   random       — seeded spread across the full range (× many)
 *
 * Trust model unchanged: these are INPUTS only. They carry no expected output,
 * so at submit time they can only ever catch RE/TLE/MLE (stress probes). They
 * become full hidden TESTS only after a validated oracle (dual-solver AI or a
 * server-side reference) answers them through the real judge.
 *
 * Everything is seeded from the problem id — same problem ⇒ same inputs,
 * forever, no AI in the loop at all.
 */

import type { StoredProblem } from '@codeprep/shared';
import { inferShape, type ExampleInput, type Shape } from './crashProbes.js';

export interface VarRange {
  name: string;
  lo: number;
  hi: number;
}

export interface StrategyInput {
  input: string;
  family: string;
}

/* ------------------------------------------------------------------ */
/*  Constraint parsing                                                 */
/* ------------------------------------------------------------------ */

const SUP: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };

function normalize(text: string): string {
  return text
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/[₀-₉]/g, (d) => SUP[d] ?? d) // subscript digits: A₁₀ → A10 noise, harmless
    .replace(/[\u2018\u2019']/g, '')
    .replace(/\s+/g, ' ');
}

/** 10^7 → 10000000; -10^9 → -(10^9); plain digits pass through. */
function evalNum(raw: string): number {
  const m = raw.match(/^(-?)(\d+)\^(\d+)$/);
  if (m) {
    const v = Number(m[2]) ** Number(m[3]);
    return m[1] === '-' ? -v : v;
  }
  return Number(raw);
}

// "1 <= N <= 10^7"  /  "-10^4 <= x <= 10^4"  /  "0 <= A[i] <= 10^9"  /  "1 < X < 100"
const BETWEEN = /(-?\d+(?:\^\d+)?)\s*(<=|<)\s*([A-Za-z][A-Za-z0-9_[\]]*)\s*(<=|<)\s*(-?\d+(?:\^\d+)?)/g;
// "0 <= A, B <= 10^9" — several variables share one bound
const BETWEEN_MULTI = /(-?\d+(?:\^\d+)?)\s*(<=|<)\s*([A-Za-z][A-Za-z0-9_[\]]*(?:\s*,\s*[A-Za-z][A-Za-z0-9_[\]]*)+)\s*(<=|<)\s*(-?\d+(?:\^\d+)?)/g;
// "N does not exceed 10^5" / "at most 10^5"
const AT_MOST = /([A-Za-z][A-Za-z0-9_[\]]*)\s*(?:is)?\s*(?:at most|does not exceed|no more than|not greater than)\s*(\d+(?:\^\d+)?)/g;
// "N at least 1"
const AT_LEAST = /([A-Za-z][A-Za-z0-9_[\]]*)\s*(?:at least|is not less than|minimum)\s*(\d+(?:\^\d+)?)/g;
// "1 to 100" bound to a named var mentioned earlier in the line: "N (1 to 100)"
const PAREN_RANGE = /([A-Za-z][A-Za-z0-9_]*)\s*\(?\s*(\d+)\s*(?:to|\.\.\.?|–|-)\s*(\d+(?:\^\d+)?)\s*\)?/g;

/**
 * Extract every `var ∈ [lo, hi]` claim from the Constraints section (and the
 * Input format, which sometimes carries "N (1 ≤ N ≤ 10^5)" inline).
 */
export function parseConstraintVars(problem: Pick<StoredProblem, 'constraints' | 'inputFormat'>): VarRange[] {
  const text = [...problem.constraints, problem.inputFormat].map(normalize).join(' | ');
  const found = new Map<string, VarRange>();

  const add = (name: string, lo: number, hi: number) => {
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return;
    const key = name.replace(/\[\w*\]/g, '').replace(/_\w*$/, '').toUpperCase();
    const prev = found.get(key);
    if (prev) found.set(key, { name: prev.name, lo: Math.min(prev.lo, lo), hi: Math.max(prev.hi, hi) });
    else found.set(key, { name, lo, hi });
  };

  for (const m of text.matchAll(BETWEEN)) {
    const lo = evalNum(m[1]);
    const hi = evalNum(m[5]);
    add(m[3], m[2] === '<' ? lo + 1 : lo, m[4] === '<' ? hi - 1 : hi);
  }
  for (const m of text.matchAll(BETWEEN_MULTI)) {
    const lo = evalNum(m[1]);
    const hi = evalNum(m[5]);
    for (const name of m[3].split(',')) {
      add(name.trim(), m[2] === '<' ? lo + 1 : lo, m[4] === '<' ? hi - 1 : hi);
    }
  }
  for (const m of text.matchAll(AT_MOST)) add(m[1], 0, evalNum(m[2]));
  for (const m of text.matchAll(AT_LEAST)) add(m[1], evalNum(m[2]), evalNum(m[2]));
  for (const m of text.matchAll(PAREN_RANGE)) add(m[1], evalNum(m[2]), evalNum(m[3]));

  return [...found.values()];
}

/** Typical competitive-programming names for the "how many" variable. */
const COUNT_NAMES = /^(N|M|T|K|Q|S|SIZE|CNT|COUNT|NUM)$/;
/** Typical names for element/value variables. */
const VALUE_NAMES = /^(A|B|C|X|Y|Z|V|E|VAL|VALUE|ARR|ELEMENT|COORD|AI|XI)$/;

function isCountVar(v: VarRange): boolean {
  const bare = v.name.replace(/[\[\d_]/g, '').toUpperCase();
  return COUNT_NAMES.test(bare) && v.lo >= 0 && v.hi >= 1;
}

function isValueVar(v: VarRange): boolean {
  const bare = v.name.replace(/[\[\d_]/g, '').toUpperCase();
  return VALUE_NAMES.test(bare) || /\[|_/.test(v.name);
}

/** Pick the count range (widens how BIG inputs get) and the value range
 *  (widens how EXTREME values get). Either may be absent — then we simply
 *  keep the example-derived range for that dimension.
 *  Deliberately CONSERVATIVE: a single named count var (N > T > M > K > Q),
 *  and the INTERSECTION of all value ranges — a union could fabricate values
 *  no constraint actually permits, which would fake an RE. */
export function classifyVars(vars: VarRange[]): { count?: VarRange; value?: VarRange } {
  const norm = (s: string) => s.replace(/[\[\d_]/g, '').toUpperCase();
  const RANK: Record<string, number> = { N: 0, T: 1, M: 2, K: 3, Q: 4 };
  const counts = vars.filter(isCountVar).sort((a, b) => (RANK[norm(a.name)] ?? 9) - (RANK[norm(b.name)] ?? 9));
  const count = counts[0];
  const valueVars = vars.filter((v) => isValueVar(v) && norm(v.name) !== norm(count?.name ?? ''));
  let value: VarRange | undefined;
  if (valueVars.length) {
    const lo = Math.max(...valueVars.map((v) => v.lo));
    const hi = Math.min(...valueVars.map((v) => v.hi));
    if (lo <= hi) value = { name: valueVars[0].name, lo, hi };
  }
  return { count, value };
}

/* ------------------------------------------------------------------ */
/*  Shape widening                                                     */
/* ------------------------------------------------------------------ */

/** Absolute ceiling on tokens per generated input (transport + judge cost). */
export const MAX_STRESS_TOKENS = 30_000;

/**
 * Widen an example-inferred shape to the problem's stated constraints.
 * Grid shapes only get VALUE widening (their dimensions are structural and
 * example-derived — guessing row/col counts from constraints is unreliable).
 */
export function widenShape(shape: Shape, count?: VarRange, value?: VarRange): Shape {
  if (shape.mode === 'count-array') {
    const c = count ? { lo: Math.max(0, count.lo), hi: count.hi } : shape.count;
    return {
      ...shape,
      count: { lo: Math.min(c.lo, shape.count.lo), hi: Math.max(c.hi, shape.count.hi) },
      elemLo: value ? Math.min(value.lo, shape.elemLo) : shape.elemLo,
      elemHi: value ? Math.max(value.hi, shape.elemHi) : shape.elemHi,
    };
  }
  if (shape.mode === 'count-lines') {
    const c = count ? { lo: Math.max(0, count.lo), hi: count.hi } : shape.count;
    return {
      ...shape,
      count: { lo: Math.min(c.lo, shape.count.lo), hi: Math.max(c.hi, shape.count.hi) },
      elemLo: value ? Math.min(value.lo, shape.elemLo) : shape.elemLo,
      elemHi: value ? Math.max(value.hi, shape.elemHi) : shape.elemHi,
    };
  }
  // grid: widen cell values only when a value variable was found
  if (!value) return shape;
  return {
    ...shape,
    rows: shape.rows.map((row) => row.map((r) => ({ lo: Math.min(r.lo, value.lo), hi: Math.max(r.hi, value.hi) }))),
  };
}

/* ------------------------------------------------------------------ */
/*  Family builders                                                    */
/* ------------------------------------------------------------------ */

function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function randInt(rng: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

/** A handful of exact boundary values for a range (never more than 4). */
function boundarySet(r: { lo: number; hi: number }): number[] {
  const s = new Set<number>();
  const span = r.hi - r.lo;
  s.add(r.lo);
  s.add(r.hi);
  if (span >= 2) s.add(r.lo + 1);
  if (span >= 2) s.add(r.hi - 1);
  if (span >= 6) s.add(Math.floor((r.lo + r.hi) / 2));
  return [...s].slice(0, 5);
}

/**
 * Generate the full family set for a (widened) shape. Deterministic per
 * (problemId + seedSuffix). `maxTokens` caps the largest generated input so a
 * "N ≤ 10^7" statement still yields a transportable stress case, not a 90 MB
 * stdin. Skips families the shape can't express (degenerate ranges collapse
 * families onto each other — dedup handles it).
 */
export function generateStrategyInputs(
  problemId: string,
  shape: Shape,
  examples: ExampleInput[],
  opts: { count?: number; maxTokens?: number; seedSuffix?: string } = {},
): StrategyInput[] {
  const total = opts.count ?? 12;
  const maxTokens = Math.min(opts.maxTokens ?? MAX_STRESS_TOKENS, MAX_STRESS_TOKENS);
  const rng = seededRng(hashSeed(`${problemId}${opts.seedSuffix ?? ':strategy'}`));
  const known = new Set(examples.map((e) => e.input.replace(/\r\n/g, '\n').trim()));
  const out: StrategyInput[] = [];

  const push = (family: string, s: string) => {
    if (out.length >= total) return;
    const key = s.trim();
    if (known.has(key) || out.some((o) => o.input.trim() === key)) return;
    out.push({ family, input: s });
  };
  const randElem = (lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));

  if (shape.mode === 'grid') {
    const build = (pick: (lo: number, hi: number, i: number) => number) =>
      shape.rows
        .map((row) => row.map((r, ci) => String(pick(r.lo, r.hi, ci))).join(shape.sep))
        .join('\n');
    push('all-min', build((lo) => lo));
    push('all-max', build((_, hi) => hi));
    push('alternating', build((lo, hi, i) => (i % 2 === 0 ? lo : hi)));
    const bounds = () => {
      const all = shape.rows.flat();
      const los = boundarySet({ lo: Math.min(...all.map((r) => r.lo)), hi: Math.max(...all.map((r) => r.hi)) });
      return build((lo, hi, i) => los[i % los.length] ?? (rng() < 0.5 ? lo : hi));
    };
    push('boundary-mix', bounds());
    // Guarded like the count-mode loop below: a degenerate grid (lo === hi in
    // every cell, e.g. a single worked example) can only ever re-emit that one
    // input, which `push` rejects as a duplicate — an unguarded loop here would
    // spin forever and block the event loop (freezing the whole API).
    let gridGuard = 0;
    while (out.length < total && gridGuard++ < total * 12) push('random', build((lo, hi) => randInt(rng, lo, hi)));
    return out.slice(0, total);
  }

  // count-shaped modes share everything but the body layout
  const isLines = shape.mode === 'count-lines';
  const arity = isLines ? shape.rowArity : shape.k;
  const { count, elemLo, elemHi } = shape;

  const clampN = (n: number) => Math.max(0, Math.min(n, Math.floor(maxTokens / Math.max(1, arity))));
  const body = (n: number, fill: (i: number) => number) => {
    const cells = Array.from({ length: n * arity }, (_, i) => String(fill(i)));
    if (!isLines) return cells.join(shape.sep);
    const rows: string[] = [];
    for (let i = 0; i < cells.length; i += arity) rows.push(cells.slice(i, i + arity).join(shape.sep));
    return rows.join('\n');
  };
  const whole = (n: number, fill: (i: number) => number) => (n === 0 && isLines ? `${n}\n` : `${n}\n${body(n, fill)}`);

  const nMin = clampN(count.lo);
  const nMax = clampN(count.hi);
  // small-but-not-minimal size for the value-focused families (cheap inputs)
  const nMid = clampN(Math.max(count.lo, Math.min(count.hi, 8)));

  push('min', whole(nMin, () => randElem(elemLo, elemHi)));
  if (nMax > nMin) push('max', whole(nMax, () => randElem(elemLo, elemHi)));
  push('all-min', whole(nMid, () => elemLo));
  push('all-max', whole(nMid, () => elemHi));
  push('alternating', whole(nMid, (i) => (i % 2 === 0 ? elemLo : elemHi)));
  const eb = boundarySet({ lo: elemLo, hi: elemHi });
  push('boundary-mix', whole(nMid, (i) => eb[i % eb.length]));
  let guard = 0;
  while (out.length < total && guard++ < total * 12) {
    const n = clampN(randInt(rng, count.lo, Math.min(count.hi, 1000)));
    push('random', whole(n, () => randElem(elemLo, elemHi)));
  }

  return out.slice(0, total);
}

/* ------------------------------------------------------------------ */
/*  Façade used by submissions + enrichment                            */
/* ------------------------------------------------------------------ */

/**
 * One call, everything wired: infer shape from examples → parse the printed
 * constraints → widen → emit strategy families. Returns [] when no safe shape
 * exists (non-integer inputs, oversized examples, free-text problems).
 */
export function planStrategyInputs(
  problem: StoredProblem,
  opts: { count?: number; maxTokens?: number; seedSuffix?: string } = {},
): StrategyInput[] {
  const exampleInputs = problem.examples.map((e) => ({ input: e.input }));
  const shape = inferShape(exampleInputs);
  if (!shape) return [];
  const { count, value } = classifyVars(parseConstraintVars(problem));
  return generateStrategyInputs(problem.id, widenShape(shape, count, value), exampleInputs, opts);
}
