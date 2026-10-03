// Verify derived-hidden-test enrichment lifecycle (status honesty, key gating,
// pool integrity). Real derivation needs the visitor's Groq key — here we prove
// every NO-key / bad-key path degrades honestly and the judge pool never lies.
const API = 'http://127.0.0.1:4000';

const STATEMENT = `Problem Description
Sum of two numbers.

Input
First line T test cases. Each has a and b.

Output
One line per case with a+b.

Constraints
1<=T<=100

Examples
Example 1
Input
2
1 2
10 20
Output
3
30
`;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS ✅ ' : 'FAIL ❌ '} ${name}${detail ? '  — ' + detail : ''}`);
  ok ? pass++ : fail++;
};
const J = async (path, opts) => {
  const r = await fetch(API + path, opts);
  return { status: r.status, body: await r.json() };
};
const post = (path, body) =>
  J(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// 1. no key → rule-based parse, harness unavailable, enrichment never pretends
const gen = await post('/api/problems/generate', { rawStatement: STATEMENT });
check('workspace created (no key)', gen.status === 200, `parser=${gen.body.parser}`);
const id = gen.body.problemId;

// give the background harness build a beat to settle to 'unavailable'
await new Promise((r) => setTimeout(r, 2500));
const p1 = await J(`/api/problems/${id}`);
const h1 = p1.body.problem.harness;
const e1 = p1.body.problem.enrichment;
check('harness honest (unavailable without key)', h1?.status === 'unavailable', `status=${h1?.status}`);
check('enrichment absent until a key drives it', e1 == null, JSON.stringify(e1) ?? 'undefined');

// 2. enrich-rebuild must key-gate like everything else
const noKey = await post(`/api/problems/${id}/enrich-rebuild`, {});
check('enrich-rebuild without key → API_KEY_REQUIRED', noKey.status === 400 && noKey.body.code === 'API_KEY_REQUIRED', `${noKey.status} ${noKey.body.code}`);

// 3. fake key → running → failed honestly with the Groq error, zero tests added
const ack = await post(`/api/problems/${id}/enrich-rebuild`, { groqApiKey: 'gsk_fake_key_for_testing_401' });
check('enrich-rebuild with key accepted', ack.status === 200);
const running = await J(`/api/problems/${id}`);
check('status flips to running', running.body.problem.enrichment?.status === 'running', `status=${running.body.problem.enrichment?.status}`);

await new Promise((r) => setTimeout(r, 6000));
const p2 = await J(`/api/problems/${id}`);
const e2 = p2.body.problem.enrichment;
check('bad key → failed, added=0, reason surfaced', e2?.status === 'failed' && e2?.added === 0, `status=${e2?.status} reason=${(e2?.reason ?? '').slice(0, 50)}`);
check('no un-trusted test leaked into pool', p2.body.testCases.every((t) => t.trust === 'trusted'), `tests=${p2.body.testCases.length}`);
check('derived inputs/outputs hidden from client', p2.body.testCases.every((t) => t.isHidden ? t.input === null && t.expectedOutput === null : true), 'hidden fields null');

console.log(`\n${pass} passed, ${fail} failed.  workspace: http://localhost:3000/problems/${id}`);
process.exit(fail ? 1 : 0);
