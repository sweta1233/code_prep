import type { ComparatorKind } from '../modules/judging/comparators.js';

/**
 * Mutation-testing fixtures.
 *
 * Each fixture is a frozen, hand-authored trusted pool (inputs + ground-truth
 * expected outputs) plus one known-correct solution and a set of deliberately
 * buggy "mutants". The runner executes every solution through the REAL judge
 * (executor + comparator) and reports what fraction of mutants the pool kills.
 *
 * This measures test STRENGTH — the only number that says whether a green
 * verdict actually means "correct" — instead of chasing an arbitrary test count.
 *
 * Add a fixture by copying the shape below. Keep `correct` genuinely correct:
 * the runner fails loudly if the reference itself does not pass the pool.
 */

export interface MutationTest {
  id: string;
  input: string;
  expectedOutput: string;
}

export interface Mutant {
  name: string;
  bug: string; // human-readable description of the seeded defect
  code: string; // python3 solution containing the bug
}

export interface Fixture {
  id: string;
  title: string;
  comparator: ComparatorKind;
  timeLimitSecs: number;
  tests: MutationTest[];
  correct: string;
  mutants: Mutant[];
}

/* ------------------------------------------------------------------ */
/*  Fixture 1 — array sum (integer / token comparator)                 */
/* ------------------------------------------------------------------ */

const READ_HEAD = 'import sys\ndata = sys.stdin.read().split()\nn = int(data[0])\na = list(map(int, data[1:1+n]))\n';

const arraySum: Fixture = {
  id: 'array-sum',
  title: 'Sum of N integers',
  comparator: 'tokens',
  timeLimitSecs: 2,
  tests: [
    { id: 'as-1', input: '3\n1 2 3\n', expectedOutput: '6' },
    { id: 'as-2', input: '5\n10 20 30 40 50\n', expectedOutput: '150' },
    { id: 'as-3', input: '1\n42\n', expectedOutput: '42' },
    { id: 'as-4', input: '4\n-1 -2 3 4\n', expectedOutput: '4' },
    { id: 'as-5', input: '3\n0 0 0\n', expectedOutput: '0' },
    { id: 'as-6', input: '6\n-5 -5 -5 -5 -5 -5\n', expectedOutput: '-30' },
    { id: 'as-7', input: '2\n1000000000 1000000000\n', expectedOutput: '2000000000' },
  ],
  correct: `${READ_HEAD}print(sum(a))\n`,
  mutants: [
    { name: 'drop-first', bug: 'off-by-one: skips the first element', code: `${READ_HEAD}print(sum(a[1:]))\n` },
    { name: 'ignore-negatives', bug: 'boundary: silently drops negative values', code: `${READ_HEAD}print(sum(x for x in a if x > 0))\n` },
    { name: 'max-instead-of-sum', bug: 'wrong operation', code: `${READ_HEAD}print(max(a))\n` },
    { name: 'sample-only', bug: 'hard-codes the worked examples, fails everything else', code: `import sys\ndata = sys.stdin.read().split()\na = list(map(int, data[1:1+int(data[0])]))\nif a == [1, 2, 3]: print(6)\nelif a == [10, 20, 30, 40, 50]: print(150)\nelse: print(0)\n` },
    { name: 'reads-n-minus-1', bug: 'off-by-one on the count', code: `${READ_HEAD}print(sum(a[:n-1]))\n` },
  ],
};

/* ------------------------------------------------------------------ */
/*  Fixture 2 — circle area (float-epsilon comparator)                 */
/* ------------------------------------------------------------------ */

const FLOAT_HEAD = 'import sys, math\nr = float(sys.stdin.read().split()[0])\n';

const circleArea: Fixture = {
  id: 'circle-area',
  title: 'Area of a circle to 2 decimals',
  comparator: 'float-epsilon',
  timeLimitSecs: 2,
  tests: [
    { id: 'ca-1', input: '1', expectedOutput: '3.14' },
    { id: 'ca-2', input: '2', expectedOutput: '12.57' },
    { id: 'ca-3', input: '0.5', expectedOutput: '0.79' },
    { id: 'ca-4', input: '10', expectedOutput: '314.16' },
  ],
  correct: `${FLOAT_HEAD}print(f"{math.pi * r * r:.2f}")\n`,
  mutants: [
    { name: 'coarse-pi', bug: 'precision: uses 3.14 instead of full pi', code: `${FLOAT_HEAD}print(f"{3.14 * r * r:.2f}")\n` },
    { name: 'circumference', bug: 'wrong formula (pi*r instead of pi*r^2)', code: `${FLOAT_HEAD}print(f"{math.pi * r:.2f}")\n` },
  ],
};

export const FIXTURES: Fixture[] = [arraySum, circleArea];
