// Tier 6 E2E — AI generator programs give a STRING problem (no inferable
// integer shape ⇒ deterministic plan is empty) a real derived hidden pool.
// The Groq key is reused from one already stored server-side (never printed).
import pg from 'pg';

const API = process.env.API_URL ?? 'http://127.0.0.1:4000';

const STATEMENT = `Problem Description
Given a list of words, for each word print its reversal where every vowel (a, e, i, o, u) has been replaced by the character 'x'.

Input
First line contains an integer T, the number of test cases.
Each of the next T lines contains one word S consisting of lowercase English letters.

Output
For each test case, print one line: the reversed word with all vowels replaced by 'x'.

Constraints
1<=T<=20
1<=length of S<=50

Examples
Example 1

Input

2
hello
world

Output

xllxh
dlxrw

Example 2

Input

1
aeiou

Output

xxxxx
`;

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${name}${extra ? ` (${extra})` : ''}`);
  ok ? pass++ : fail++;
};

/* 0. fetch a stored key server-side (from a problem whose enrichment succeeded) */
if (!process.env.DATABASE_URL) {
  console.log('missing DATABASE_URL — import apps/api/.env before running');
  process.exit(1);
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const { rows } = await client.query(
  `SELECT data->>'groqApiKey' AS key FROM problems
   WHERE data->>'groqApiKey' IS NOT NULL
     AND (data->'enrichment'->>'status')::text = 'done' LIMIT 1`,
);
await client.end();
const key = rows[0]?.key;
if (!key) {
  console.log('FAIL — no stored working Groq key found in DB; run this after deriving any problem in the UI with your key');
  process.exit(1);
}
console.log(`using a stored server-side key (len=${key.length}, not printed)`);

/* 1. generate the string problem WITH the key → Tier 6 path */
const created = await (
  await fetch(`${API}/api/problems/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rawStatement: STATEMENT, groqApiKey: key }),
  })
).json();
if (!created.problemId) throw new Error(JSON.stringify(created));
const id = created.problemId;
console.log(`workspace: http://127.0.0.1:3000/problems/${id}`);

/* 2. poll enrichment (dual-solver + Tier 6 + Judge0 batches take minutes) */
let en = null, resp = null;
const deadline = Date.now() + 10 * 60_000;
while (Date.now() < deadline) {
  resp = await (await fetch(`${API}/api/problems/${id}`)).json();
  en = resp.problem?.enrichment;
  const s = en?.status;
  if (s && s !== 'running' && s !== 'pending') break;
  await new Promise((r) => setTimeout(r, 15_000));
}
const hidden = (resp.testCases ?? []).filter((t) => t.isHidden);
console.log(`enrichment=${en?.status} added=${en?.added} hidden=${hidden.length} reason="${(en?.reason ?? '').slice(0, 140)}"`);
if (en?.diagnostics) console.log('diagnostics:', JSON.stringify(en.diagnostics).slice(0, 400));

check('enrichment completed', en?.status === 'done', `status=${en?.status}`);
check('Tier 6 layer ran (generator stats present)', en?.diagnostics?.generators != null, JSON.stringify(en?.diagnostics?.generators));
check('generator programs produced valid inputs', (en?.diagnostics?.generators?.valid ?? 0) >= 1, `valid=${en?.diagnostics?.generators?.valid}`);
check('hidden tests derived', (en?.added ?? 0) >= 3 && hidden.length >= 3, `added=${en?.added} hidden=${hidden.length}`);
const stringy = hidden.filter((t) => /[a-z]{2,}/i.test(t.input ?? '')).length;
check('hidden inputs are string-bearing (not integer shapes)', stringy >= 2, `stringy=${stringy}`);
check('no expected-output leaks on hidden tests', hidden.every((t) => t.expectedOutput === null));

/* 3. honest keyless twin: same statement without a key → no AI layers at all */
const keyless = await (
  await fetch(`${API}/api/problems/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rawStatement: STATEMENT }),
  })
).json();
const kr = await (await fetch(`${API}/api/problems/${keyless.problemId}`)).json();
const kHidden = (kr.testCases ?? []).filter((t) => t.isHidden).length;
check('keyless twin stays honest (no fake hidden tests)', kHidden === 0 && (kr.testCases ?? []).length >= 2, `pool=${kr.testCases?.length} hidden=${kHidden}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
