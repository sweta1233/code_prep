/**
 * Mutation-testing harness.
 *
 *   npx tsx src/testing/runMutation.ts
 *   (or: npm run mutation -w apps/api)
 *
 * For every fixture it runs the known-correct reference and each seeded
 * mutant through the REAL judging path (executor + comparator), then reports
 * the pool's mutant kill-rate. A mutant is "killed" when at least one test
 * returns a hard verdict (WA / TLE / MLE / RE / CE / IE). PE and ACE count as
 * "survived" — a formatting-only difference is not a correctness rejection.
 *
 * Exit code is non-zero if any reference solution fails its own pool (that
 * means the fixture or the judge is broken), so this is CI-friendly.
 */

import { makeComparator } from '../modules/judging/comparators.js';
import { gradeExecution, runAgainstTest } from '../modules/judging/judge.js';
import { FIXTURES, type Fixture, type Mutant } from './fixtures.js';

const HARD_FAIL = new Set(['WA', 'TLE', 'MLE', 'RE', 'CE', 'IE']);

async function grade(source: string, fx: Fixture, testNo: number) {
  const comparator = makeComparator(fx.comparator);
  const test = fx.tests[testNo];
  const { result } = await runAgainstTest(source, 'python3', test, fx.timeLimitSecs * 1000);
  return gradeExecution(result, test.expectedOutput, comparator).verdict;
}

async function runMutant(fx: Fixture, mutant: Mutant) {
  const verdicts = await Promise.all(fx.tests.map((_, i) => grade(mutant.code, fx, i)));
  const killIndex = verdicts.findIndex((v) => HARD_FAIL.has(v));
  return { mutant, verdicts, killed: killIndex >= 0, killIndex };
}

async function main() {
  let anyReferenceBroken = false;
  let totalMutants = 0;
  let totalKilled = 0;

  for (const fx of FIXTURES) {
    console.log(`\n\x1b[1m\x1b[36m${fx.title}\x1b[0m  (${fx.id} · ${fx.comparator} · ${fx.tests.length} tests)`);

    // 1. sanity: the reference must pass its own pool
    const refVerdicts = await Promise.all(fx.tests.map((_, i) => grade(fx.correct, fx, i)));
    const refBroken = refVerdicts.some((v) => HARD_FAIL.has(v));
    if (refBroken) {
      anyReferenceBroken = true;
      console.log(`  \x1b[31m✗ REFERENCE BROKEN\x1b[0m — correct solution failed: ${refVerdicts.join(', ')}`);
    } else {
      console.log(`  \x1b[32m✓ reference passes\x1b[0m`);
    }

    // 2. mutants: does the pool catch each bug?
    for (const mutant of fx.mutants) {
      const { killed, killIndex, verdicts } = await runMutant(fx, mutant);
      totalMutants++;
      if (killed) totalKilled++;
      const tag = killed ? '\x1b[32m✓ killed \x1b[0m' : '\x1b[31m✗ SURVIVED\x1b[0m';
      const where = killed ? `by test #${killIndex + 1} (${verdicts[killIndex]})` : 'no test caught it';
      console.log(`  ${tag} ${mutant.name.padEnd(20)} ${mutant.bug}\n      ${killed ? '' : '\x1b[33m⚠ '}→ ${where}\x1b[0m`);
    }
  }

  const rate = totalMutants === 0 ? 0 : Math.round((totalKilled / totalMutants) * 100);
  console.log(`\n\x1b[1m────────────────────────────────────────────\x1b[0m`);
  console.log(`\x1b[1mKill-rate: ${totalKilled}/${totalMutants} mutants (${rate}%)\x1b[0m`);
  console.log(`Interpretation: a green verdict on this pool means the solution beat ${rate}% of plausible bugs.\n`);

  if (anyReferenceBroken) {
    console.error('\x1b[31mFAIL: a reference solution did not pass its own pool.\x1b[0m');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
