// End-to-end DERIVED-TEST verification — the real production path, NO mocks.
//
// For each problem we POST /generate with a correct reference solution. The API
// runs the Tier-5 reference-oracle enrichment: it feeds the DETERMINISTIC
// strategy engine's constraint-widened candidate inputs through the reference on
// the REAL Judge0 sandbox and stores the produced outputs as hidden tests.
//
// We then pull every derived test straight from Postgres and re-check each
// expectedOutput with a COMPLETELY INDEPENDENT JS implementation of the same
// problem. If the system were hardcoding or faking anything, this would catch it.
//
// Three problems, increasing difficulty AND two different input shapes:
//   EASY   Array Sum            -> count-array  (N then N ints)
//   MEDIUM Max Subarray (Kadane) -> count-array  (negatives)
//   HARD   Perfect squares/queries -> count-lines (T then T lines of a b)
import { execFileSync } from 'node:child_process';

const API = 'http://127.0.0.1:4000';
// AI dual-solver mode: pass a real Groq key, send NO reference solution.
const KEY = process.env.GROQ_TEST_KEY || '';
const AI_ONLY = process.argv.includes('--ai');

/* ------------------------------------------------------------------ */
/*  Problem fixtures: statement + reference (oracle) + independent JS  */
/*  verifier that shares NO code with the reference.                   */
/* ------------------------------------------------------------------ */
const PROBLEMS = [
  {
    key: 'EASY',
    title: 'Array Sum',
    statement: `Problem Description
Given N integers, print their total sum.

Input
First line contains an integer N.
Second line contains N space-separated integers.

Output
Print a single integer - the sum of the N integers.

Constraints
1<=N<=100
-1000<=A[i]<=1000

Examples
Example 1
Input
4
1 2 3 4
Output
10
`,
    reference: `import sys
d = sys.stdin.read().replace(',', ' ').split()
n = int(d[0])
print(sum(map(int, d[1:1+n])))
`,
    // independent verifier
    verify(input) {
      const t = input.trim().split(/\s+/).map(Number);
      const n = t[0];
      let s = 0;
      for (let i = 1; i <= n; i++) s += t[i];
      return String(s);
    },
  },
  {
    key: 'MEDIUM',
    title: 'Maximum Subarray Sum',
    statement: `Problem Description
Given an array of N integers (which may be negative), print the maximum sum over all non-empty contiguous subarrays.

Input
First line contains an integer N.
Second line contains N space-separated integers.

Output
Print a single integer - the maximum subarray sum.

Constraints
1<=N<=200
-1000<=A[i]<=1000

Examples
Example 1
Input
9
-2 1 -3 4 -1 2 1 -5 4
Output
6
`,
    reference: `import sys
d = sys.stdin.read().replace(',', ' ').split()
n = int(d[0])
a = list(map(int, d[1:1+n]))
best = cur = a[0]
for x in a[1:]:
    cur = max(x, cur + x)
    best = max(best, cur)
print(best)
`,
    verify(input) {
      const t = input.trim().split(/\s+/).map(Number);
      const n = t[0];
      const a = t.slice(1, 1 + n);
      let best = a[0], cur = a[0];
      for (let i = 1; i < n; i++) {
        cur = Math.max(a[i], cur + a[i]);
        best = Math.max(best, cur);
      }
      return String(best);
    },
  },
  {
    key: 'HARD',
    title: 'Perfect Squares In Range',
    statement: `Problem Description
For each test case you are given two integers a and b. Print how many perfect squares lie in the inclusive range between a and b (order of a and b does not matter).

Input
First line contains an integer T, the number of test cases.
Each of the next T lines contains two space-separated integers a and b.

Output
For each test case print a single line with the count of perfect squares in [min(a,b), max(a,b)].

Constraints
1<=T<=50
1<=a,b<=1000000

Examples
Example 1
Input
2
1 10
4 9
Output
3
2
`,
    reference: `import sys, math
d = sys.stdin.read().replace(',', ' ').split()
t = int(d[0])
idx = 1
out = []
for _ in range(t):
    a = int(d[idx]); b = int(d[idx+1]); idx += 2
    lo, hi = (a if a <= b else b), (b if a <= b else a)
    out.append(str(math.isqrt(hi) - math.isqrt(lo - 1)))
print("\\n".join(out))
`,
    verify(input) {
      const isqrt = (x) => { let r = Math.floor(Math.sqrt(x)); while ((r + 1) * (r + 1) <= x) r++; while (r * r > x) r--; return r; };
      const t = input.trim().split(/\s+/).map(Number);
      const T = t[0];
      const out = [];
      let idx = 1;
      for (let i = 0; i < T; i++) {
        const a = t[idx], b = t[idx + 1]; idx += 2;
        const lo = Math.min(a, b), hi = Math.max(a, b);
        out.push(String(isqrt(hi) - isqrt(lo - 1)));
      }
      return out.join('\n');
    },
  },
];

/* ------------------------------------------------------------------ */
const post = (path, body) =>
  fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
const get = (path) => fetch(API + path).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fetchDerived(id) {
  // pull every oracle-derived test straight from Postgres (inputs are hidden from the API)
  const sql = `SELECT json_agg(json_build_object('input', data->>'input', 'expected', data->>'expectedOutput')) FROM test_cases WHERE problem_id='${id}' AND data->>'origin'='oracle';`;
  const raw = execFileSync('docker', ['exec', 'codeprep-db', 'psql', '-U', 'codeprep', '-d', 'codeprep', '-tA', '-c', sql], { encoding: 'utf8' }).trim();
  if (!raw || raw === 'null') return [];
  return JSON.parse(raw);
}

async function runOne(p) {
  console.log(`\n================ ${p.key}: ${p.title}  [${AI_ONLY ? 'AI dual-solver, no reference' : 'reference-oracle'}] ================`);
  // clear the global 30/min rate window so our own polling doesn't self-throttle
  console.log('  cooling down 62s to reset the rate window...');
  await sleep(62000);
  const body = AI_ONLY
    ? { rawStatement: p.statement, groqApiKey: KEY }
    : { rawStatement: p.statement, referenceSolution: p.reference, referenceLanguage: 'python3' };
  const gen = await post('/api/problems/generate', body);
  if (gen.status !== 200) {
    console.log(`  ❌ generate failed: ${gen.status} ${JSON.stringify(gen.body).slice(0, 200)}`);
    return { key: p.key, ok: false, reason: 'generate-failed' };
  }
  const id = gen.body.problemId;
  console.log(`  workspace created  id=${id}  parser=${gen.body.parser}  hasReference=${gen.body.problem?.hasReference}`);

  // poll until the background enrichment settles (AI dual-solver is far slower)
  let enr = null;
  const tries = AI_ONLY ? 150 : 40;
  for (let i = 0; i < tries; i++) {
    await sleep(4000);
    const pr = await get(`/api/problems/${id}`);
    enr = pr.problem.enrichment;
    const st = enr?.status;
    if (st === 'done' || st === 'failed' || st === 'unavailable') break;
  }
  const oracle = enr?.oracle ?? '(none)';
  const added = enr?.added ?? 0;
  console.log(`  enrichment: status=${enr?.status}  oracle=${oracle}  added=${added}${enr?.reason ? `  reason="${enr.reason}"` : ''}`);

  const derived = fetchDerived(id);
  console.log(`  derived hidden tests in DB: ${derived.length}`);

  // INDEPENDENT verification: recompute each expectedOutput with our own JS impl
  let ok = 0, bad = 0;
  const failures = [];
  for (const t of derived) {
    const want = p.verify(t.input);
    const got = (t.expected ?? '').trim();
    if (want === got) ok++;
    else { bad++; if (failures.length < 3) failures.push({ input: t.input.replace(/\n/g, '\\n').slice(0, 60), want, got }); }
  }
  console.log(`  independent re-verification: ${ok}/${derived.length} correct, ${bad} mismatched`);
  for (const f of failures) console.log(`      MISMATCH input="${f.input}" want=${f.want} got=${f.got}`);

  const pass = enr?.status === 'done' && added > 0 && derived.length > 0 && bad === 0;
  console.log(`  => ${pass ? 'PASS ✅' : 'FAIL ❌'}`);
  return { key: p.key, id, ok: pass, added, derived: derived.length, bad };
}

const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const selected = only.length ? PROBLEMS.filter((p) => only.includes(p.key)) : PROBLEMS;
const results = [];
for (const p of selected) results.push(await runOne(p));

console.log('\n================= SUMMARY =================');
for (const r of results) console.log(`  ${r.ok ? 'PASS ✅' : 'FAIL ❌'}  ${r.key}  added=${r.added ?? 0} derived=${r.derived ?? 0} mismatched=${r.bad ?? '?'}`);
console.log(`\nproblem ids: ${results.map((r) => r.id).join(', ')}`);
console.log('delete them with: docker exec codeprep-db psql -U codeprep -d codeprep -c "DELETE FROM problems WHERE id IN (...)"');
