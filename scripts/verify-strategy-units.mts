// unit sanity for the Test Strategy Engine + Tier 6 generator-output validation
import { planStrategyInputs, parseConstraintVars, classifyVars } from '../apps/api/src/modules/testing/strategyEngine.js';
import { validateGeneratorOutput } from '../apps/api/src/modules/ai/generatorPrograms.js';

const mk = (over: any) => ({
  id: 'test1', source: 'text-paste', rawStatement: '', comparator: 'tokens',
  createdAt: '', title: 't', description: 'd', inputFormat: over.inputFormat ?? '',
  constraints: [], timeLimitSecs: 1, examples: [], ...over,
});

let fails = 0;
const ck = (name: string, ok: boolean, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fails++;
};

// 1. constraint parsing dialects
const vars = parseConstraintVars({
  constraints: ['1<=N<=10^5', '0 ≤ A[i] ≤ 10^9', 'M does not exceed 2000', 'T (1 to 100)'],
  inputFormat: 'First line contains N',
});
const byName = Object.fromEntries(vars.map((v) => [v.name.toUpperCase().replace(/[^A-Z]/g, ''), v]));
ck('N range', byName['N']?.lo === 1 && byName['N']?.hi === 100000, JSON.stringify(byName['N']));
ck('A range with unicode ≤', byName['AI']?.lo === 0 && byName['AI']?.hi === 1000000000, JSON.stringify(byName['AI']));
ck('M at-most', byName['M']?.hi === 2000, JSON.stringify(byName['M']));
ck('T paren-range', byName['T']?.lo === 1 && byName['T']?.hi === 100, JSON.stringify(byName['T']));
const cls = classifyVars(vars);
ck('count = single N var', cls.count?.name === 'N' && cls.count.lo === 1 && cls.count.hi === 100000, JSON.stringify(cls.count));
ck('value = A range', cls.value?.lo === 0 && cls.value?.hi === 1000000000, JSON.stringify(cls.value));

// 1b. negative bounds (Tier 6 envelope depends on these)
const negVars = parseConstraintVars({ constraints: ['-10^4 <= x <= 10^4'], inputFormat: '' });
ck('negative bound parsed', negVars.some((v) => v.lo === -10000 && v.hi === 10000), JSON.stringify(negVars));

// 1c. Tier 6 generator-output validation
ck('gen: in-envelope ok', validateGeneratorOutput('3\n-5 0 7', { lo: -10000, hi: 10000 }, new Set()) === null);
ck('gen: outside envelope rejected', validateGeneratorOutput('3\n99999999 0 7', { lo: -10, hi: 10 }, new Set()) !== null);
ck('gen: empty rejected', validateGeneratorOutput('   ', null, new Set()) !== null);
ck('gen: duplicate rejected', validateGeneratorOutput('3\n1 2 3', null, new Set(['3\n1 2 3'])) !== null);
ck('gen: strings pass when no numeric constraints', validateGeneratorOutput('abab\n2', null, new Set()) === null);

// 2. count-array widening + families
const sumP = mk({
  inputFormat: 'First line N, second line N integers',
  constraints: ['1<=N<=100000', '0<=Ai<=10^9'],
  examples: [
    { input: '3\n1 2 3', output: '6' },
    { input: '4\n10 20 30 40', output: '100' },
  ],
});
const s1 = planStrategyInputs(sumP as any, { count: 12, seedSuffix: ':enrich' });
const fams = new Set(s1.map((x) => x.family));
ck('families present', ['min', 'max', 'all-min', 'all-max', 'alternating', 'boundary-mix', 'random'].every((f) => fams.has(f)), [...fams].join(','));
const maxIn = s1.find((x) => x.family === 'max')!;
const nTok = maxIn.input.split('\n')[1].split(' ').length;
ck('max stress is constraint-scale, capped', nTok === 30000 || nTok === 100000, `tokens=${nTok}`);
ck('big values appear', /\b\d{9,}\b/.test(s1.map((x) => x.input).join(' ')));
const s2 = planStrategyInputs(sumP as any, { count: 12, seedSuffix: ':enrich' });
ck('deterministic', JSON.stringify(s1) === JSON.stringify(s2));
ck('no example echoes', !s1.some((x) => x.input.trim() === '3\n1 2 3' || x.input.trim() === '4\n10 20 30 40'));

// 3. comma format (beetle-style) keeps separator
const commaP = mk({
  inputFormat: 'First line N, second line 3N comma separated numbers',
  constraints: ['2<=N<=10', '0<=x<=10'],
  examples: [{ input: '3\n1,1,10,2,1,10,0,1,9', output: '4.05' }],
});
const c1 = planStrategyInputs(commaP as any, { count: 8 });
ck('comma sep preserved', c1.every((x) => x.input.split('\n')[1]?.includes(',')), c1[0]?.input.slice(0, 40));

// 4. count-lines
const linesP = mk({
  inputFormat: 'T then T lines of two ints',
  constraints: ['1<=T<=1000', '0<=A,B<=10^9'],
  examples: [{ input: '2\n1 2\n3 4', output: '10' }, { input: '3\n5 6\n7 8\n9 10', output: '20' }],
});
const l1 = planStrategyInputs(linesP as any, { count: 10 });
const lmax = l1.find((x) => x.family === 'max')!;
ck('count-lines max T from constraints', Number(lmax.input.split('\n')[0]) === 1000, lmax.input.split('\n')[0]);
ck('count-lines row structure', lmax.input.trim().split('\n').length === 1001);

// 5. free-text problem → no inputs, no crash
const ft = mk({ constraints: [], examples: [{ input: 'hello world\nsome text', output: 'x' }] });
ck('non-integer → empty plan', planStrategyInputs(ft as any).length === 0);

console.log(fails ? `\n${fails} FAILED` : '\nall ok');
process.exit(fails ? 1 : 0);
