// End-to-end smoke test: parse → judge correct → judge wrong → compile error → cache.
// Run with the API up: node scripts/verify.mjs
import { readFileSync } from 'node:fs';

const API = process.env.API_URL ?? 'http://127.0.0.1:4000';

const BEETLE = `Problem Description
A solid cube of 10 cm x 10cm x 10 cm rests on the ground.  It has a beetle on it, and some sweet honey spots at various locations on the surface of the cube.  The beetle starts at a point on the surface of the cube, and goes to the honey spots in order along the surface of the cube.

1.      If it goes from a point to another point on the same face (say X to Y), it goes in an arc of a circle that subtends an angle of 60 degrees at the centre of the circle

2.      If it goes from one point to another on a different face, it goes by the shortest path on the surface of the cube, except that it never travels along the bottom of the cube

The beetle is a student of Cartesian geometry, and knows the coordinates (x, y, z) of all the points it needs to go to.  The origin of coordinates it uses is one corner of the cube on the ground, and the z axis points up.  Hence, the bottom surface (on which it does not crawl) is z=0, and the top surface is z=10.  The beetle keeps track of all the distances travelled, and rounds the distance travelled to two decimal places once it reaches the next spot, so that the final distance is a sum of the rounded distances from spot to spot.

Input
The first line gives an integer N, the total number of points (including the starting point) the beetle visits

The second line is a set of 3N comma separated non-negative numbers, with up to two decimal places each.  These are to be interpreted in groups of three as the x, y, z coordinates of the points the beetle needs to visit in the given order.

Output
One line with a number giving the total distance travelled by the beetle accurate to two decimal places.  Even if the distance travelled is an integer, the output should have two decimal places.

Constraints
None of the points the beetle visits is on the bottom face (z=0) or on any of the edges of the cube (the lines where two faces meet)
2<=N<=10

Difficulty Level
Complex

Time Limit (secs)
1

Examples
Example 1

Input

3

1,1,10,2,1,10,0,1,9

Output

4.05

Explanation

There are three points visited by the beetle (N=3). The beetle starts on the top face of the cube (z=10) at point (1,1,10) and goes to another point on the same face (2,1,10).  Though the straight line distance is 1, it travels on the arc of a circle subtending an angle of 60 degrees at the centre of the circle, and hence travels (2*pi)/6 or 1.05 (note that it rounds the distance at each leg of the journey).  It then travels from (2,1,10) on the face z=10 to (0,1,9) on the face x=0 along the surface of the cube. This is a distance of 3.  The total distance travelled is 1.05+3=4.05.  The output is 4.05

Example 2

Input

3

1,1,10,2,1,10,0,5,9

Output

6.05

Explanation

There are three points visited by the beetle (N=3). The beetle starts on the top face of the cube (z=10) at point (1,1,10) and goes to another point on the same face (2,1,10).  As before. This distance is 1.05.   It then travels from (2,1,10) on the face z=10 to (0,5,9) on the face x=0 along the surface of the cube. The shortest distance on the surface of the cube between these points is 5.  The total distance travelled is 1.05+5=6.05.  The output is 6.05.
`;

async function post(path, body) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

const ok = (label, pass, extra = '') =>
  console.log(`${pass ? 'PASS ✅' : 'FAIL ❌'}  ${label}${extra ? `  — ${extra}` : ''}`);

// 0. health
const health = await (await fetch(`${API}/api/health`)).json();
ok('health', health.ok, `executor=${health.executor} ai=${health.ai}`);

// 1. parse the pasted statement
const gen = await post('/api/problems/generate', { rawStatement: BEETLE });
const p = gen.json.problem;
ok(
  'parse problem',
  gen.status === 200 && p?.title === 'Problem Description' === false && p?.examples?.length === 2,
  `title="${p?.title}" examples=${p?.examples?.length} comparator=${p?.comparator} tl=${p?.timeLimitSecs}s constraints=${p?.constraints?.length}`,
);
const problemId = gen.json.problemId;

// 2. correct python solution → ACE (float-epsilon comparator)
const goodPy = readFileSync('scripts/beetle_solution.py', 'utf8');
const run1 = await post('/api/submissions', { problemId, language: 'python3', sourceCode: goodPy, mode: 'submit' });
ok(
  'correct solution accepted',
  run1.json.verdict === 'ACE' && run1.json.passed === 2,
  `${run1.json.verdict} ${run1.json.passed}/${run1.json.total} in ${run1.json.timeMs}ms`,
);

// 3. resubmit identical code → cached
const run2 = await post('/api/submissions', { problemId, language: 'python3', sourceCode: goodPy, mode: 'submit' });
ok('result cache hit', run2.json.results.every((r) => r.cached), `cached=${run2.json.results.filter((r) => r.cached).length}/${run2.json.results.length}`);

// 4. wrong solution (straight-line instead of arc/surface) → WA with expected+actual shown
const badPy = `import sys
data = sys.stdin.read().replace(',', ' ').split()
n = int(data[0])
pts = [(float(data[1+3*i]), float(data[2+3*i]), float(data[3+3*i])) for i in range(n)]
total = 0.0
for i in range(n-1):
    total += ((pts[i][0]-pts[i+1][0])**2 + (pts[i][1]-pts[i+1][1])**2 + (pts[i][2]-pts[i+1][2])**2) ** 0.5
print(f'{total:.2f}')
`;
const run3 = await post('/api/submissions', { problemId, language: 'python3', sourceCode: badPy, mode: 'submit' });
const r0 = run3.json.results?.[0];
ok(
  'wrong solution → WA',
  run3.json.verdict === 'WA' && r0?.expected === '4.05' && !!r0?.actual,
  `${run3.json.verdict} test1 expected=${r0?.expected} got=${r0?.actual}`,
);

// 5. C++ compile error → CE short-circuit
const brokenCpp = 'int main() { this is not c++ }';
const run4 = await post('/api/submissions', { problemId, language: 'cpp17', sourceCode: brokenCpp, mode: 'run' });
ok('compile error detected', run4.json.verdict === 'CE', `${run4.json.verdict} after ${run4.json.results?.length} test(s)`);

// 6. C++ correct-ish (arc leg only, prints 4.05 hardcoded) → run mode executes g++ for real
const cppHard = `#include <bits/stdc++.h>
using namespace std;
int main(){ double x; string s; getline(cin,s); cout << fixed; cout << setprecision(2) << 4.05 << endl; }`;
const run5 = await post('/api/submissions', { problemId, language: 'cpp17', sourceCode: cppHard, mode: 'run' });
ok(
  'g++ real execution',
  run5.json.results?.[0]?.verdict === 'ACE' && run5.json.results?.[1]?.verdict === 'WA',
  `test1=${run5.json.results?.[0]?.verdict} (hardcoded 4.05) test2=${run5.json.results?.[1]?.verdict} (must fail)`,
);

console.log('\nDone.');
