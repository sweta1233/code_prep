/**
 * Crash/TLE stress probes — deterministic, AI-independent input generation.
 *
 * Trust model: we do NOT invent expected outputs (that would risk lying about a
 * verdict). Instead we infer the *shape* of the input from the problem's own
 * trusted worked examples and re-emit new inputs of that same shape with values
 * drawn from the ranges the examples already proved valid. A probe therefore
 * carries no correctness claim — we run it against the user's code and only
 * watch for RE / TLE / MLE (a crash or blow-up on a plausible, valid input is a
 * real bug). It can never produce WA, because we never compare its output.
 *
 * Safety guardrails (we'd rather emit zero probes than a false RE):
 *   - only fire when the shape is inferred with high confidence,
 *   - every generated value stays inside the per-position range observed in the
 *     examples (interpolation between known-valid points, never extrapolation),
 *   - inputs are kept small (bounded token count) so a probe is cheap,
 *   - the RNG is seeded from the problem id, so probes are reproducible.
 */

export interface ExampleInput {
  input: string;
}

type IntRange = { lo: number; hi: number };

export type Shape =
  | { mode: 'grid'; rows: IntRange[][]; sep: string }
  | { mode: 'count-array'; count: IntRange; k: number; elemLo: number; elemHi: number; sep: string }
  | { mode: 'count-lines'; count: IntRange; rowArity: number; elemLo: number; elemHi: number; sep: string };

const MAX_TOKENS = 64; // skip anything bigger: too costly / structurally ambiguous to probe safely
const INT_RE = /^-?\d+$/;

function lines(input: string): string[][] {
  return input
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => l.split(/[\s,]+/).filter(Boolean));
}

/**
 * The token separator the examples actually use. Re-emitting probes with the
 * SAME separator is what makes them valid input for comma-parsers as well as
 * whitespace-parsers — the wrong separator could fake an RE.
 */
function detectSep(examples: ExampleInput[]): string {
  const raw = examples.map((e) => e.input).join('\n');
  if (/,\s/.test(raw)) return ', ';
  if (/[,]/.test(raw)) return ',';
  return ' ';
}

function randInt(rng: () => number, r: IntRange): number {
  return r.lo + Math.floor(rng() * (r.hi - r.lo + 1));
}

/** mulberry32 — tiny deterministic PRNG seeded from a 32-bit int. */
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

function rangeOf(values: number[]): IntRange {
  return { lo: Math.min(...values), hi: Math.max(...values) };
}

/**
 * Infer the input shape from the worked examples, or null when no probe-safe
 * shape is confident. Recognises three structural families:
 *   grid         — every example has the same line/token layout, all integers.
 *   count-array  — "N\n" followed by ONE line of N·k integers (k=1: a plain
 *                  list; k>1: flattened records, e.g. "3\n1,1,10,2,1,10,0,1,9"
 *                  = 3 points × 3 coords on one comma-separated line).
 *   count-lines  — "T\n" followed by exactly T lines, each with the same arity.
 */
export function inferShape(examples: ExampleInput[]): Shape | null {
  const parsed = examples.map((e) => lines(e.input));
  if (parsed.length === 0) return null;
  if (parsed.some((ls) => ls.flatMap((t) => t).length > MAX_TOKENS)) return null;
  if (parsed.some((ls) => ls.some((toks) => toks.some((t) => !INT_RE.test(t))))) return null;
  const sep = detectSep(examples);

  const firstLineIsSingleInt = parsed.every((ls) => ls.length >= 2 && ls[0].length === 1);

  // count-lines: line0 = T, and there are exactly T following lines of uniform arity
  if (firstLineIsSingleInt && !parsed.every((ls) => ls.length === 2)) {
    const ok = parsed.every((ls) => {
      const t = Number(ls[0][0]);
      const body = ls.slice(1);
      return t >= 1 && body.length === t && body.every((row) => row.length === body[0].length);
    });
    if (ok) {
      const counts = parsed.map((ls) => Number(ls[0][0]));
      const arity = parsed[0][1].length;
      const allElems = parsed.flatMap((ls) => ls.slice(1).flat().map(Number));
      return { mode: 'count-lines', count: rangeOf(counts), rowArity: arity, elemLo: Math.min(...allElems), elemHi: Math.max(...allElems), sep };
    }
  }

  // count-array (possibly flattened records): exactly 2 lines, body tokens = N·k
  if (firstLineIsSingleInt && parsed.every((ls) => ls.length === 2)) {
    const counts = parsed.map((ls) => Number(ls[0][0]));
    const k0 = counts[0] >= 1 ? parsed[0][1].length / counts[0] : 0;
    const ok =
      counts.every((n) => n >= 1) &&
      Number.isInteger(k0) && k0 >= 1 &&
      parsed.every((ls, i) => ls[1].length === counts[i] * k0);
    if (ok) {
      const allElems = parsed.flatMap((ls) => ls[1].map(Number));
      return { mode: 'count-array', count: rangeOf(counts), k: k0, elemLo: Math.min(...allElems), elemHi: Math.max(...allElems), sep };
    }
  }

  // grid: identical line count + per-line arity across all examples
  const lineCount = parsed[0].length;
  const arities = parsed[0].map((r) => r.length);
  const gridOk = parsed.every(
    (ls) => ls.length === lineCount && ls.every((row, ri) => row.length === arities[ri]),
  );
  if (gridOk) {
    const rows: IntRange[][] = parsed[0].map((row, ri) =>
      row.map((_, ci) => rangeOf(parsed.map((ls) => Number(ls[ri][ci])))),
    );
    return { mode: 'grid', rows, sep };
  }

  return null;
}

/** Generate `count` probe inputs for a shape, deterministic to `problemId`. */
export function generateProbes(problemId: string, shape: Shape, examples: ExampleInput[], count = 8): string[] {
  const rng = seededRng(hashSeed(problemId));
  const known = new Set(examples.map((e) => e.input.replace(/\r\n/g, '\n').trim()));
  const out: string[] = [];

  const push = (s: string) => {
    const key = s.trim();
    if (!known.has(key) && !out.includes(s)) out.push(s);
  };

  const randElem = (lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));

  // cap retries so degenerate shapes (lo === hi everywhere) can't spin forever
  const fill = (make: () => string) => {
    let tries = 0;
    while (out.length < count && tries < count * 12) {
      tries++;
      push(make());
    }
  };

  if (shape.mode === 'grid') {
    const build = (pick: (r: IntRange) => number) =>
      shape.rows.map((row) => row.map((r) => String(pick(r))).join(shape.sep)).join('\n');
    push(build((r) => r.lo)); // all-low boundary
    push(build((r) => r.hi)); // all-high boundary
    fill(() => build((r) => randInt(rng, r)));
  } else if (shape.mode === 'count-array') {
    const line = (n: number) => Array.from({ length: n * shape.k }, () => randElem(shape.elemLo, shape.elemHi)).join(shape.sep);
    push(`${shape.count.lo}\n${line(shape.count.lo)}`);
    push(`${shape.count.hi}\n${line(shape.count.hi)}`);
    fill(() => {
      const n = randInt(rng, shape.count);
      return `${n}\n${line(n)}`;
    });
  } else {
    const row = () => Array.from({ length: shape.rowArity }, () => randElem(shape.elemLo, shape.elemHi)).join(shape.sep);
    const block = (t: number) => Array.from({ length: t }, row).join('\n');
    push(`${shape.count.lo}\n${block(shape.count.lo)}`);
    push(`${shape.count.hi}\n${block(shape.count.hi)}`);
    fill(() => {
      const t = randInt(rng, shape.count);
      return `${t}\n${block(t)}`;
    });
  }

  return out.slice(0, count);
}

/* ------------------------------------------------------------------ */
/*  Robustness variants were retired by product decision — the test    */
/*  pool is statement examples (+ oracle-validated derived hidden       */
/*  tests) only. The trailing-whitespace re-emissions were deemed       */
/*  unwanted. See git history for the deterministic generator.          */
/* ------------------------------------------------------------------ */

