// Tier 5 E2E: user-pasted reference solution mints hidden tests — NO AI key involved.
// Proves: brute-force oracle → derived pool, honest submit passes everything,
// wrong submit gets WA on a derived test, bad reference is rejected honestly,
// and the oracle never leaks to clients.
const API = process.env.API_URL ?? 'http://127.0.0.1:4000';

const STATEMENT = `Problem Description
Given N integers, print their total sum.

Input
First line contains an integer N
Second line contains N integers separated by spaces

Output
A single integer — the sum of the N integers

Constraints
1<=N<=100000
Each integer is between -10^9 and 10^9

Examples
Example 1

Input

3
1 2 3

Output

6

Example 2

Input

4
10 20 30 40

Output

100
`;

// Deliberately BRUTE-FORCE: unary accumulation, absurdly slow for the stated
// constraints — still ground truth. Proves slow oracles are fine.
const BRUTE_REF = `import sys

data = sys.stdin.read().replace(',', ' ').split()
n = int(data[0])
total = 0
for i in range(1, n + 1):
    v = int(data[i])
    for _ in range(abs(v)):
        total += 1 if v > 0 else -1
print(total)
`;

const HONEST = `import sys
data = sys.stdin.read().replace(',', ' ').split()
n = int(data[0])
print(sum(int(x) for x in data[1:1 + n]))
`;

const WRONG = `import sys
data = sys.stdin.read().replace(',', ' ').split()
print(int(data[0]) * 2)
`;

const BAD_REF = `import sys
data = sys.stdin.read().split()
print(len(data))
`;

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${name}${extra ? ` (${extra})` : ''}`);
  ok ? pass++ : fail++;
};

async function createProblem(referenceSolution) {
  const res = await fetch(`${API}/api/problems/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rawStatement: STATEMENT, referenceSolution, referenceLanguage: 'python3' }),
  });
  if (!res.ok) throw new Error(`generate ${res.status}: ${JSON.stringify(await res.json())}`);
  return res.json();
}

async function waitForEnrichment(id, timeoutMs = 180_000) {
  for (let t = 0; t < timeoutMs; t += 4000) {
    await new Promise((r) => setTimeout(r, 4000));
    const { problem } = await (await fetch(`${API}/api/problems/${id}`)).json();
    if (problem.enrichment && problem.enrichment.status !== 'running') return problem.enrichment;
  }
  throw new Error('enrichment timed out');
}

async function submit(problemId, sourceCode) {
  const res = await fetch(`${API}/api/submissions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ problemId, language: 'python3', sourceCode, mode: 'submit', style: 'stdin' }),
  });
  if (!res.ok) throw new Error(`submit ${res.status}: ${JSON.stringify(await res.json())}`);
  return res.json();
}

/* ---- 1. honest brute-force reference mints a wide hidden pool ---- */
const created = await createProblem(BRUTE_REF);
const id = created.problemId;
console.log(`workspace: ${API.replace('4000', '3000')}/problems/${id}`);

check('rule-based parser used (no key)', created.parser.includes('rule-based'), created.parser);
check('reference never leaks to client', created.problem.referenceSolution === undefined);
check('hasReference flag exposed', created.problem.hasReference === true);

const enr = await waitForEnrichment(id);
check('enrichment done', enr.status === 'done', `status=${enr.status} reason=${enr.reason ?? '-'}`);
check('oracle is user-reference', enr.oracle === 'user-reference');
check('derived tests minted (>= 10)', enr.added >= 10, `added=${enr.added}`);

const detail = await (await fetch(`${API}/api/problems/${id}`)).json();
const hidden = detail.testCases.filter((t) => t.isHidden);
check('derived tests are hidden', hidden.length >= 10, `hidden=${hidden.length}`);
check('hidden inputs not leaked', hidden.every((t) => t.input === null && t.expectedOutput === null));
const total = detail.testCases.length;
check('pool widened well past examples', total >= 14, `pool=${total}`);

/* ---- 2. honest solution passes the WHOLE pool incl. derived ---- */
const good = await submit(id, HONEST);
check('honest submit ACE', good.verdict === 'ACE', `verdict=${good.verdict} passed=${good.passed}/${good.total}`);
check('all derived tests passed', good.passed === good.total && good.total >= 14, `total=${good.total}`);

/* ---- 3. wrong solution caught (may be caught by examples or derived) ---- */
const bad = await submit(id, WRONG);
check('wrong submit WA', bad.verdict === 'WA', `verdict=${bad.verdict} passed=${bad.passed}/${bad.total}`);

/* ---- 4. brute-force ref that FAILS the examples is rejected honestly ---- */
const created2 = await createProblem(BAD_REF);
const enr2 = await waitForEnrichment(created2.problemId);
check('bad reference → failed', enr2.status === 'failed', `status=${enr2.status}`);
check(
  'reason names the pasted reference',
  (enr2.reason ?? '').includes('pasted reference did not reproduce'),
  (enr2.reason ?? '').slice(0, 100),
);
const detail2 = await (await fetch(`${API}/api/problems/${created2.problemId}`)).json();
check('no unvalidated derived tests from bad ref', detail2.testCases.every((t) => t.origin !== 'oracle'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
