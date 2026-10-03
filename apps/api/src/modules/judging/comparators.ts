import type { Verdict } from '@codeprep/shared';

export type ComparatorKind = 'exact' | 'trimmed' | 'tokens' | 'float-epsilon';

export interface CompareResult {
  verdict: Extract<Verdict, 'ACE' | 'WA' | 'PE'>;
  detail?: string;
}

export interface Comparator {
  kind: ComparatorKind;
  compare(expected: string, actual: string): CompareResult;
}

const tokenize = (s: string) => s.trim().split(/\s+/).filter(Boolean);

function normalize(s: string) {
  return s.replace(/\r/g, '').replace(/[ \t]+$/gm, '').trim();
}

export const exactComparator: Comparator = {
  kind: 'exact',
  compare: (e, a) => (e === a ? { verdict: 'ACE' } : { verdict: 'WA' }),
};

export const trimmedComparator: Comparator = {
  kind: 'trimmed',
  compare: (e, a) => (normalize(e) === normalize(a) ? { verdict: 'ACE' } : { verdict: 'WA' }),
};

export const tokensComparator: Comparator = {
  kind: 'tokens',
  compare: (e, a) => {
    const te = tokenize(normalize(e));
    const ta = tokenize(normalize(a));
    if (te.length !== ta.length) return { verdict: 'WA' };
    for (let i = 0; i < te.length; i++) {
      if (te[i] !== ta[i]) return { verdict: 'WA', detail: `First difference at token ${i + 1}: expected "${te[i]}", got "${ta[i]}"` };
    }
    return { verdict: 'ACE' };
  },
};

/**
 * For problems like Beetle-and-Honey: "accurate to two decimal places".
 * Numbers within epsilon pass; exact-string mismatch but close values => PE
 * (formatting/rounding nudge instead of a hard WA).
 */
export function floatEpsilonComparator(epsilon = 0.011): Comparator {
  return {
    kind: 'float-epsilon',
    compare: (e, a) => {
      const te = tokenize(normalize(e));
      const ta = tokenize(normalize(a));
      if (te.length !== ta.length) return { verdict: 'WA' };
      let formattingOnly = false;
      for (let i = 0; i < te.length; i++) {
        if (te[i] === ta[i]) continue;
        const ne = Number(te[i]);
        const na = Number(ta[i]);
        if (Number.isFinite(ne) && Number.isFinite(na) && Math.abs(ne - na) <= epsilon) {
          formattingOnly = true;
          continue;
        }
        return { verdict: 'WA', detail: `Token ${i + 1}: expected "${te[i]}", got "${ta[i]}" (tolerance ${epsilon})` };
      }
      return formattingOnly
        ? { verdict: 'PE', detail: 'Value is within tolerance but formatting differs — check required decimal places.' }
        : { verdict: 'ACE' };
    },
  };
}

export function makeComparator(kind: ComparatorKind): Comparator {
  switch (kind) {
    case 'exact':
      return exactComparator;
    case 'trimmed':
      return trimmedComparator;
    case 'tokens':
      return tokensComparator;
    case 'float-epsilon':
      return floatEpsilonComparator();
  }
}

/** Pick a sensible comparator from the parsed output format. */
export function inferComparator(outputFormat: string, examples: { output: string }[]): ComparatorKind {
  const text = (outputFormat + ' ' + examples.map((e) => e.output).join(' ')).toLowerCase();
  if (/decimal|precision|floating|\.00|two decimal/.test(text)) return 'float-epsilon';
  if (/integer|number/.test(text) && examples.every((e) => /^-?\d+$/.test(e.output.trim()))) return 'tokens';
  return 'tokens';
}
