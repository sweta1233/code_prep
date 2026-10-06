// Test Strategy Engine E2E — constraint-scale stress catches slow-but-correct code.
// Problem: count inversions (classic O(n²) trap). The quadratic solution is
// CORRECT — it passes every trusted test (examples are tiny) — but the engine
// reads "1<=N<=100000" from the statement and stress-probes at N=6000, where
// O(n²) dies. The O(n log n) solution survives everything → ACE.
const API = process.env.API_URL ?? 'http://127.0.0.1:4000';

const STATEMENT = `Problem Description
Given an array of N integers, count the number of inversions: pairs (i, j) with i < j and a[i] > a[j].

Input
First line contains an integer N
Second line contains N integers separated by spaces

Output
A single integer — the number of inversions

Constraints
1<=N<=100000
1<=Ai<=10^9

Examples
Example 1

Input

3
3 2 1

Output

3

Example 2

Input

4
1 3 2 4

Output

1
`;

// correct, but O(n^2) — dies on big N
const QUADRATIC = `import sys
data = sys.stdin.read().split()
n = int(data[0])
a = list(map(int, data[1:1 + n]))
cnt = 0
for i in range(n):
    for j in range(i + 1, n):
        if a[i] > a[j]:
            cnt += 1
print(cnt)
`;

// correct and O(n log n) via merge sort
const OPTIMAL = `import sys

def count_inv(a):
    if len(a) <= 1:
        return a, 0
    mid = len(a) // 2
    l, x = count_inv(a[:mid])
    r, y = count_inv(a[mid:])
    out = []
    i = j = 0
    z = 0
    while i < len(l) and j < len(r):
        if l[i] <= r[j]:
            out.append(l[i]); i += 1
        else:
            out.append(r[j]); j += 1
            z += len(l) - i
    out.extend(l[i:]); out.extend(r[j:])
    return out, x + y + z

data = sys.stdin.read().split()
n = int(data[0])
a = list(map(int, data[1:1 + n]))
print(count_inv(a)[1])
`;

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${name}${extra ? ` (${extra})` : ''}`);
  ok ? pass++ : fail++;
};

const created = await (
  await fetch(`${API}/api/problems/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rawStatement: STATEMENT }),
  })
).json();
if (!created.problemId) throw new Error(JSON.stringify(created));
const id = created.problemId;
console.log(`workspace: ${API.replace('4000', '3000')}/problems/${id}`);

async function submit(sourceCode) {
  const res = await fetch(`${API}/api/submissions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ problemId: id, language: 'python3', sourceCode, mode: 'submit', style: 'stdin' }),
  });
  if (!res.ok) throw new Error(`submit ${res.status}: ${JSON.stringify(await res.json())}`);
  return res.json();
}

/* 1. quadratic-but-correct: trusted tests pass, stress probe catches it */
const slow = await submit(QUADRATIC);
check('quadratic passes all trusted tests', slow.passed === slow.total && slow.total >= 4, `passed=${slow.passed}/${slow.total}`);
check('quadratic verdict downgraded to TLE', slow.verdict === 'TLE', `verdict=${slow.verdict}`);
check('probes ran (constraint-scale plan)', slow.probes && slow.probes.ran >= 8, `ran=${slow.probes?.ran}`);
check('probe downgrade flagged honestly', slow.probes?.downgraded === true, `caught=${slow.probes?.verdict}`);
const stressProbe = slow.probes?.results.find((r) => r.verdict !== 'ACE');
const stressTokens = (stressProbe?.input ?? '').split(/\s+/).length;
check('catching probe is constraint-scale (>= 1000 tokens)', stressTokens >= 1000, `tokens=${stressTokens}`);
check('no percentile for downgraded verdict', slow.timeBeats === undefined);

/* 2. optimal solution survives everything */
const fast = await submit(OPTIMAL);
check('optimal submit ACE', fast.verdict === 'ACE', `verdict=${fast.verdict} passed=${fast.passed}/${fast.total}`);
check('all probes survived', fast.probes && fast.probes.failed === 0 && fast.probes.ran >= 8, `ran=${fast.probes?.ran} survived=${fast.probes?.survived}`);

/* 3. percentile needs a meaningful peer pool (>= 3 accepted runs by design) */
let last = fast;
for (let i = 0; i < 4 && last.timeBeats === undefined; i++) last = await submit(OPTIMAL);
check('ACE eventually records percentile vs peers', typeof last.timeBeats === 'number' && (last.peerCount ?? 0) >= 3, `beats=${last.timeBeats} peers=${last.peerCount}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
