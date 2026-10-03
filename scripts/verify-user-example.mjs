// Test with the user's EXACT pasted Beetle statement: parse -> workspace -> judge examples.
// Run with the API up: node scripts/verify-user-example.mjs
import { readFileSync } from 'node:fs';

const API = process.env.API_URL ?? 'http://127.0.0.1:4000';

const USER_STATEMENT = `Problem Description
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

There are three points visited by the beetle (N=3). The beetle starts on the top face of the cube (z=10) at point (1,1,10) and goes to another point on the same face (2,1,10).  As before. This distance is 1.05.   It then travels from (2,1,10) on the face z=10 to (0,5,9) on the face x=0 along the surface of the cube. The shortest distance on the surface of the cube between these points is 5.  The total distance travelled is 1.05+5=6.05.  The output is 6.05.`;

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

// 1. your exact paste -> workspace
const gen = await post('/api/problems/generate', { rawStatement: USER_STATEMENT });
const p = gen.json.problem;
ok(
  'your statement → workspace created',
  gen.status === 200 && p?.examples?.length === 2,
  `parser=${gen.json.parser} examples=${p?.examples?.length} comparator=${p?.comparator} tl=${p?.timeLimitSecs}s difficulty=${p?.difficulty}`,
);
ok(
  'both examples captured with exact expected outputs',
  p?.examples?.[0]?.output === '4.05' && p?.examples?.[1]?.output === '6.05',
  `ex1=${p?.examples?.[0]?.input.replace(/\n/g, ' / ')} → ${p?.examples?.[0]?.output}, ex2 → ${p?.examples?.[1]?.output}`,
);
const problemId = gen.json.problemId;
console.log(`   workspace: http://localhost:3000/problems/${problemId}\n`);

// 2. correct solution (python) judged against YOUR two examples
const goodPy = readFileSync('scripts/beetle_solution.py', 'utf8');
const r1 = await post('/api/submissions', { problemId, language: 'python3', sourceCode: goodPy, mode: 'submit', style: 'stdin' });
ok(
  'correct python solution → ACE on your examples',
  r1.json.verdict === 'ACE' && r1.json.passed === 2 && r1.json.total === 2,
  r1.json.results?.map((t) => `test${t.testNo}=${t.verdict}`).join(' '),
);

// 3. correct solution (C++, full program) judged against YOUR two examples
const goodCpp = `#include <bits/stdc++.h>
using namespace std;

int face(array<double,3>& p) {
    if (fabs(p[2]-10) < 1e-9) return 0;
    if (fabs(p[0]) < 1e-9) return 1;
    if (fabs(p[0]-10) < 1e-9) return 2;
    if (fabs(p[1]) < 1e-9) return 3;
    return 4;
}

pair<double,double> proj(int base, int f, array<double,3> p) {
    double x=p[0], y=p[1], z=p[2];
    if (base==0) return f==0?make_pair(x,y):f==1?make_pair(z-10,y):f==2?make_pair(20-z,y):f==3?make_pair(x,z-10):make_pair(x,20-z);
    if (base==3) return f==3?make_pair(x,z):f==1?make_pair(-y,z):f==2?make_pair(10+y,z):make_pair(x,10+y);
    if (base==4) return f==4?make_pair(x,z):f==1?make_pair(y-10,z):f==2?make_pair(20-y,z):make_pair(x,20-y);
    if (base==1) return f==1?make_pair(y,z):f==3?make_pair(-x,z):f==4?make_pair(10+x,z):make_pair(y,10+x);
    return f==2?make_pair(y,z):f==3?make_pair(x-10,z):f==4?make_pair(20-x,z):make_pair(y,20-x);
}

int main() {
    int N; string line, all;
    if (!(cin >> N)) return 0;
    while (getline(cin, line)) { for (auto& c : line) if (c == ',') c = ' '; all += line + ' '; }
    stringstream ss(all);
    vector<array<double,3>> pts(N);
    for (int i = 0; i < N; i++) ss >> pts[i][0] >> pts[i][1] >> pts[i][2];
    bool adj[5][5] = {{1,1,1,1,1},{1,1,0,1,1},{1,0,1,1,1},{1,1,1,1,0},{1,1,1,0,1}};
    double total = 0;
    for (int i = 0; i + 1 < N; i++) {
        int f1 = face(pts[i]), f2 = face(pts[i+1]);
        double d;
        if (f1 == f2) {
            double dx=pts[i][0]-pts[i+1][0], dy=pts[i][1]-pts[i+1][1], dz=pts[i][2]-pts[i+1][2];
            d = acos(-1.0)/3.0*sqrt(dx*dx+dy*dy+dz*dz);
        } else {
            d = 1e18;
            for (int b = 0; b < 5; b++) {
                if ((f1==b||adj[f1][b]) && (f2==b||adj[f2][b])) {
                    auto A = proj(b,f1,pts[i]), B = proj(b,f2,pts[i+1]);
                    d = min(d, hypot(A.first-B.first, A.second-B.second));
                }
            }
        }
        total += floor(d*100 + 0.5)/100;
    }
    cout << fixed << setprecision(2) << total << endl;
}`;
const r2 = await post('/api/submissions', { problemId, language: 'cpp17', sourceCode: goodCpp, mode: 'submit', style: 'stdin' });
ok(
  'correct C++ solution → ACE on your examples',
  r2.json.verdict === 'ACE' && r2.json.passed === 2,
  r2.json.results?.map((t) => `test${t.testNo}=${t.verdict}(${t.timeMs}ms)`).join(' '),
);

// 4. wrong answer on YOUR example → shows expected vs got
const badPy = `import sys\nprint('5.00')`;
const r3 = await post('/api/submissions', { problemId, language: 'python3', sourceCode: badPy, mode: 'run', style: 'stdin' });
const t1 = r3.json.results?.[0];
ok(
  'wrong solution → WA with your expected 4.05 vs got',
  r3.json.verdict === 'WA' && t1?.expected === '4.05',
  `expected=${t1?.expected} got=${t1?.actual}`,
);

// 5. function mode state for YOUR pasted problem (needs OpenAI credits)
ok(
  'solve()-driver state reported honestly',
  ['failed', 'unavailable', 'ready', 'generating'].includes(p?.harness?.status ?? 'failed'),
  `harness=${p?.harness?.status ?? gen.json.problem.harness?.status ?? 'n/a'} — UI chip explains why`,
);

console.log('\nDone.');
