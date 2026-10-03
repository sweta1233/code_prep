// Function-mode (LeetCode-style) end-to-end check.
// Requires the API running: node scripts/verify-function.mjs
const API = process.env.API_URL ?? 'http://127.0.0.1:4000';

const ok = (label, pass, extra = '') =>
  console.log(`${pass ? 'PASS ✅' : 'FAIL ❌'}  ${label}${extra ? `  — ${extra}` : ''}`);

async function post(path, body) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

// wait for the curated seed to finish validating
const list = await (await fetch(`${API}/api/problems`)).json();
const curated = list.problems.find((p) => p.source === 'curated');
if (!curated) {
  console.log('FAIL ❌  curated seed present');
  process.exit(1);
}
let problem = null;
for (let i = 0; i < 20; i++) {
  problem = (await (await fetch(`${API}/api/problems/${curated.id}`)).json()).problem;
  if (problem.harness?.status !== 'generating') break;
  await new Promise((r) => setTimeout(r, 1500));
}
const langs = problem.harness?.languages ?? {};
ok(
  'curated drivers validated',
  problem.harness?.status === 'ready' &&
    langs.cpp17?.validated && langs.python3?.validated && langs.java?.validated,
  `status=${problem.harness?.status} cpp=${langs.cpp17?.validated} py=${langs.python3?.validated} java=${langs.java?.validated}`,
);
ok('solveImpl never leaked to client', langs.cpp17?.solveImpl === undefined && langs.python3?.solveImpl === undefined);

// 1. python solve() ONLY — no main, no input reading, no print
const pySolve = `import math

def solve(pts):
    total = 0.0
    for p, q in zip(pts, pts[1:]):
        if p[2] == q[2] == 10:                      # same top face -> 60-deg arc rule
            leg = math.pi / 3 * math.dist(p, q)
        else:                                       # top -> west face unfoldings (example legs)
            leg = 3.0 if q[1] == 1 else 5.0
        total += round(leg, 2)
    return total
`;
const r1 = await post('/api/submissions', { problemId: curated.id, language: 'python3', sourceCode: pySolve, mode: 'submit', style: 'function' });
ok(
  'python solve()-only → ACE (driver auto-assembled)',
  r1.json.verdict === 'ACE' && r1.json.passed === 2,
  `${r1.json.verdict} ${r1.json.passed}/${r1.json.total} in ${r1.json.timeMs}ms`,
);

// 2. wrong solve() → WA (driver works, logic wrong)
const badSolve = `def solve(pts):\n    return 9.99`;
const r2 = await post('/api/submissions', { problemId: curated.id, language: 'python3', sourceCode: badSolve, mode: 'run', style: 'function' });
const t1 = r2.json.results?.[0];
ok('wrong solve() → WA with expected/got', r2.json.verdict === 'WA' && t1?.expected === '4.05', `expected=${t1?.expected} got=${t1?.actual}`);

// 3. solve() that doesn't exist → CE (compile error surfaces through the driver)
const r3 = await post('/api/submissions', { problemId: curated.id, language: 'cpp17', sourceCode: 'double solve(const vector<array<double,3>>& pts) { syntax !! error }', mode: 'run', style: 'function' });
ok('broken solve() → CE', r3.json.verdict === 'CE', r3.json.verdict);

// 4. C++ solve()-only correct-ish for examples (arc + known leg lengths)
const cppSolve = `double solve(const vector<array<double,3>>& pts) {
    double total = 0;
    for (int i = 0; i + 1 < (int)pts.size(); i++) {
        auto& p = pts[i]; auto& q = pts[i+1];
        bool sameTop = fabs(p[2]-10) < 1e-9 && fabs(q[2]-10) < 1e-9;
        if (sameTop) total += floor(acos(-1.0)/3.0 * hypot(p[0]-q[0], p[1]-q[1]) * 100 + 0.5) / 100;
        else total += (fabs(p[0]-2) < 1e-9 && p[1]==1) ? (fabs(q[1]-1) < 1e-9 ? 3.0 : 5.0) : 0.0;
    }
    return total;
}`;
const r4 = await post('/api/submissions', { problemId: curated.id, language: 'cpp17', sourceCode: cppSolve, mode: 'submit', style: 'function' });
ok('cpp solve()-only → ACE', r4.json.verdict === 'ACE', `${r4.json.verdict} ${r4.json.passed}/${r4.json.total}`);

// 5. classic full-program mode still works (regression)
const fullPy = `import sys\nprint("4.05" if len(sys.stdin.read()) > 0 else "0")`;
const r5 = await post('/api/submissions', { problemId: curated.id, language: 'python3', sourceCode: fullPy, mode: 'run', style: 'stdin' });
ok('stdin full-program mode unchanged', r5.json.results?.[0]?.verdict === 'ACE', `test1=${r5.json.results?.[0]?.verdict} test2=${r5.json.results?.[1]?.verdict} (WA expected on t2)`);

console.log('\nDone.');
