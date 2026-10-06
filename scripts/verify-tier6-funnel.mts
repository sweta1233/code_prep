// Tier 6 funnel verification WITHOUT any AI call (real Judge0, mocked model).
// Eight deliberately good/bad generator programs prove the whole filter:
// accepted outputs pass, envelope violators crashers/TLEs/duplicates drop.
// Run from the repo root: npx tsx scripts/verify-tier6-funnel.mts
import { tryGenerateViaPrograms } from '../apps/api/src/modules/ai/generatorPrograms.js';
import type { StoredProblem } from '@codeprep/shared';

const problem = {
  id: 't6funnel',
  source: 'text-paste',
  rawStatement: '',
  comparator: 'tokens',
  createdAt: '',
  title: 'Vowel Reversal',
  description: 'reverse each word, vowels -> x',
  inputFormat: 'T then T words',
  constraints: ['1<=T<=20'],
  timeLimitSecs: 1,
  examples: [
    { input: '2\nhello\nworld', output: 'xllxh\ndlxrw' },
    { input: '1\naeiou', output: 'xxxxx' },
  ],
} as unknown as StoredProblem;

const py = (s: string[]) => s.join('\n');

const programs = [
  // 1 valid: minimum legal input
  { code: py(['import random', 'random.seed(1)', 'print("1")', 'print("ab")']) },
  // 2 valid: random mid-size
  { code: py(['import random', 'random.seed(2)', 'print(3)', 'print("abc")', 'print("dd")', 'print("xyzw")']) },
  // 3 INVALID: T=999 outside the parsed envelope [1,20]
  { code: py(['print(999)', 'print("a" * 3)']) },
  // 4 INVALID: runtime error
  { code: py(['raise Exception("boom")']) },
  // 5 INVALID: reads no input, loops forever -> TLE
  { code: py(['while True:', '    pass']) },
  // 6 INVALID: syntax error -> CE
  { code: py(['def broken(:', '    pass']) },
  // 7 valid run but DUPLICATE of a statement example
  { code: py(['print("2")', 'print("hello")', 'print("world")']) },
  // 8 valid run but duplicate of program 2's output
  { code: py(['print(3)', 'print("abc")', 'print("dd")', 'print("xyzw")']) },
];

let fails = 0;
const ck = (name: string, ok: boolean, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fails++;
};

const ask = async () => ({ programs });
const { inputs, stats } = await tryGenerateViaPrograms(problem, ask, []);

console.log('stats:', JSON.stringify(stats), 'inputs:', JSON.stringify(inputs.map((i) => i.input)));
ck('all 8 programs received', stats?.programs === 8);
ck('5 programs executed cleanly (CE/RE/TLE dropped)', stats?.ran === 5, `ran=${stats?.ran}`);
ck('2 outputs survived validation (envelope + dup filters)', stats?.valid === 2, `valid=${stats?.valid}`);
ck('survivors tagged ai-generator', inputs.length === 2 && inputs.every((i) => i.family === 'ai-generator'));
ck('first survivor is the min-input program', inputs[0]?.input.trim() === '1\nab', JSON.stringify(inputs[0]?.input));
ck('second survivor is the seeded random program', inputs[1]?.input.trim() === '3\nabc\ndd\nxyzw', JSON.stringify(inputs[1]?.input));

// ask-failure path must degrade to empty, never throw
const gone = await tryGenerateViaPrograms(problem, async () => { throw new Error('429 rate limit'); }, []);
ck('AI failure degrades to empty plan', gone.inputs.length === 0 && gone.stats === undefined);

console.log(fails ? `\n${fails} FAILED` : '\nall ok');
process.exit(fails ? 1 : 0);
