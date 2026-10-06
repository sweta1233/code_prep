// E2E verification for Crash/TLE stress probes (needs dev API + Judge0 running).
//   node scripts/verify-crash-probes.mjs
// Flow: honest reference must stay ACE *with* probes surviving; a hard-coding
// cheat that passes every trusted example must get its verdict DOWNGRADED by a
// probe RE (and must not be recorded for percentiles). Run mode runs no probes.
import { readFileSync } from 'node:fs';

const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4000';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  if (ok) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra ? ' -> ' + extra : ''}`); }
};

const submit = async ({ sourceCode, mode, style = 'stdin', language = 'python3', problemId }) =>
  (await fetch(`${BASE}/api/submissions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ problemId, language, sourceCode, mode, style }),
  })).json();

const list = await (await fetch(`${BASE}/api/problems`)).json();
const problemId = list.problems.find((p) => p.id === 'beetle-and-honey')?.id ?? list.problems[0]?.id;
if (!problemId) throw new Error('No problems seeded on the API at ' + BASE);

// A solution hard-coding the two statement examples (whitespace/comma
// normalised) and crashing on everything else — the exact attack probes exist
// to catch. Trusted examples + variants pass; unseen valid inputs blow up.
const cheat = `import sys
data = ' '.join(sys.stdin.read().replace(',', ' ').split())
if data == '3 1 1 10 2 1 10 0 1 9':
    print('4.05')
elif data == '3 1 1 10 2 1 10 0 5 9':
    print('6.05')
else:
    raise RuntimeError('boom on unseen input')
`;

// 1) RUN mode — fast feedback, no probe phase at all.
const honest = readFileSync(new URL('./beetle_solution.py', import.meta.url), 'utf8');
const runRes = await submit({ sourceCode: honest, mode: 'run', problemId });
check('run: examples pass', runRes.verdict === 'ACE', runRes.verdict);
check('run: no probes', runRes.probes === undefined, JSON.stringify(runRes.probes));

// 2) SUBMIT honest reference — full pool passes, then probes run and survive.
const honestRes = await submit({ sourceCode: honest, mode: 'submit', problemId });
check('honest submit: ACE', honestRes.verdict === 'ACE', honestRes.verdict + ' ' + JSON.stringify(honestRes.results?.find(r => r.verdict !== 'ACE') ?? ''));
check('honest submit: probes ran', (honestRes.probes?.ran ?? 0) >= 1, `ran=${honestRes.probes?.ran}`);
check('honest submit: all survived', honestRes.probes?.downgraded === false && honestRes.probes?.failed === 0, JSON.stringify(honestRes.probes && { d: honestRes.probes.downgraded, f: honestRes.probes.failed }));
check('honest submit: no WA from probes', (honestRes.probes?.results ?? []).every((p) => p.verdict !== 'WA'));

// 3) SUBMIT hard-coding cheat — trusted pool passes, probes must catch the RE.
const cheatRes = await submit({ sourceCode: cheat, mode: 'submit', problemId });
check('cheat submit: trusted pool all passed', cheatRes.passed === cheatRes.total && cheatRes.total > 0, `${cheatRes.passed}/${cheatRes.total}`);
check('cheat submit: probes ran', (cheatRes.probes?.ran ?? 0) >= 1, `ran=${cheatRes.probes?.ran}`);
check('cheat submit: downgraded to RE', cheatRes.verdict === 'RE' && cheatRes.probes?.downgraded === true, `verdict=${cheatRes.verdict} downgraded=${cheatRes.probes?.downgraded}`);
check('cheat submit: failing probe shows its input', (cheatRes.probes?.results ?? []).some((p) => p.verdict !== 'ACE' && typeof p.input === 'string' && p.input.length > 0));
check('cheat submit: NOT recorded for percentiles', cheatRes.timeBeats === undefined && cheatRes.memoryBeats === undefined, `timeBeats=${cheatRes.timeBeats}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
