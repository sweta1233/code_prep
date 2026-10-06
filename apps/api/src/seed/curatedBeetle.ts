import { assembleSource, type Harness, type LanguageKey, type StoredProblem, type TestCase } from '@codeprep/shared';
import { makeComparator } from '../modules/judging/comparators.js';
import { gradeExecution, runAgainstTest } from '../modules/judging/judge.js';

export const BEETLE_STATEMENT = `Beetle and Honey

Problem Description
A Beetle is standing on one corner of a cube-shaped box. The cube has side length 10 units. The Beetle needs to walk along the surface of the box to reach honey drops placed at various positions, visiting them in the given order. For each leg of the journey the Beetle can choose which faces to walk over, and it always takes the shortest path along the surface (which means unfolding the faces of the cube into a plane). If both the start and end of a leg are on the same face, the distance is (pi/3) multiplied by the straight-line distance between the points (a quirky rule of this box). Each leg's distance is rounded to exactly two decimal places BEFORE being added to the total. None of the points visited is on the bottom face (z=0) or on any edge of the cube.

Input
The first line contains an integer N, the number of honey spots. The second line contains N*3 space or comma separated values, each triplet (x,y,z) represents the position of a honey drop. All coordinates are integers between 0 and 10 inclusive.

Output
A single floating-point number, printed with exactly two decimal digits, representing the total distance travelled. Absolute or relative error up to 0.01 is acceptable, print the value rounded to two decimal places.

Constraints
2 <= N <= 50
0 <= x, y, z <= 10

Difficulty Level
Medium

Time Limit (secs)
1

Examples
Example 1

Input
3
1,1,10,2,1,10,0,1,9

Output
4.05

Example 2

Input
3
1,1,10,2,1,10,0,5,9

Output
6.05`;

/**
 * Curated seed problem: CodeVita "Beetle and Honey".
 * Human-written drivers (stdin parsing) + human-written reference solve()s,
 * each validated through the real judge at boot. This is the M1 architecture:
 * curated problems carry TRUSTED function-mode from day one, while pasted
 * problems get AI-generated harnesses validated by the same gate.
 */

/** Fixed id — survives restarts (persisted store), unlike generated ids. */
export const CURATED_PROBLEM_ID = 'beetle-and-honey';

const CPP_TEMPLATE = `#include <bits/stdc++.h>
using namespace std;

<<USER_SOLVE>>

int main() {
    ios_base::sync_with_stdio(false);
    int n;
    if (!(cin >> n)) return 0;
    string rest, all;
    while (getline(cin, rest)) { for (char& c : rest) if (c == ',') c = ' '; all += rest + ' '; }
    stringstream ss(all);
    vector<array<double, 3>> pts(n);
    for (int i = 0; i < n; i++) ss >> pts[i][0] >> pts[i][1] >> pts[i][2];
    cout << fixed << setprecision(2) << solve(pts) << endl;
    return 0;
}
`;

const PY_TEMPLATE = `import sys

<<USER_SOLVE>>

def __main__():
    data = sys.stdin.read().replace(',', ' ').split()
    if not data:
        return
    n = int(data[0])
    pts = [(float(data[1 + 3 * i]), float(data[2 + 3 * i]), float(data[3 + 3 * i])) for i in range(n)]
    print(f'{solve(pts):.2f}')

__main__()
`;

const JAVA_TEMPLATE = `import java.util.*;
import java.io.*;

public class Main {

<<USER_SOLVE>>

    public static void main(String[] args) throws Exception {
        Scanner sc = new Scanner(System.in).useDelimiter("[,\\\\s]+");
        int n = sc.nextInt();
        double[][] pts = new double[n][3];
        for (int i = 0; i < n; i++)
            for (int j = 0; j < 3; j++)
                pts[i][j] = Double.parseDouble(sc.next());
        System.out.printf(Locale.US, "%.2f%n", solve(pts));
    }
}
`;

const CPP_SOLVE = `double solve(const vector<array<double, 3>>& pts) {
    auto face = [](const array<double, 3>& p) -> int {
        if (fabs(p[2] - 10) < 1e-9) return 0;   // T
        if (fabs(p[0]) < 1e-9) return 1;        // W
        if (fabs(p[0] - 10) < 1e-9) return 2;   // E
        if (fabs(p[1]) < 1e-9) return 3;        // N
        return 4;                               // S
    };
    bool adj[5][5] = {
        {true, true, true, true, true},
        {true, true, false, true, true},
        {true, false, true, true, true},
        {true, true, true, true, false},
        {true, true, true, false, true},
    };
    auto proj = [](int base, int f, const array<double, 3>& p) -> pair<double, double> {
        double x = p[0], y = p[1], z = p[2];
        if (base == 0) return f == 0 ? make_pair(x, y) : f == 1 ? make_pair(z - 10, y) : f == 2 ? make_pair(20 - z, y) : f == 3 ? make_pair(x, z - 10) : make_pair(x, 20 - z);
        if (base == 3) return f == 3 ? make_pair(x, z) : f == 1 ? make_pair(-y, z) : f == 2 ? make_pair(10 + y, z) : make_pair(x, 10 + y);
        if (base == 4) return f == 4 ? make_pair(x, z) : f == 1 ? make_pair(y - 10, z) : f == 2 ? make_pair(20 - y, z) : make_pair(x, 20 - y);
        if (base == 1) return f == 1 ? make_pair(y, z) : f == 3 ? make_pair(-x, z) : f == 4 ? make_pair(10 + x, z) : make_pair(y, 10 + x);
        return f == 2 ? make_pair(y, z) : f == 3 ? make_pair(x - 10, z) : f == 4 ? make_pair(20 - x, z) : make_pair(y, 20 - x);
    };
    double total = 0;
    for (int i = 0; i + 1 < (int)pts.size(); i++) {
        auto p = pts[i];
        auto q = pts[i + 1];
        int f1 = face(p), f2 = face(q);
        double d;
        if (f1 == f2) {
            double dx = p[0] - q[0], dy = p[1] - q[1], dz = p[2] - q[2];
            d = acos(-1.0) / 3.0 * sqrt(dx * dx + dy * dy + dz * dz);
        } else {
            d = 1e18;
            for (int base = 0; base < 5; base++) {
                if ((f1 == base || adj[f1][base]) && (f2 == base || adj[f2][base])) {
                    auto a = proj(base, f1, p);
                    auto b = proj(base, f2, q);
                    d = min(d, hypot(a.first - b.first, a.second - b.second));
                }
            }
        }
        total += floor(d * 100 + 0.5) / 100;
    }
    return total;
}`;

const PY_SOLVE = `from math import sqrt, pi

_ADJ = {('T','N'),('T','S'),('T','E'),('T','W'),('N','E'),('N','W'),('S','E'),('S','W')}
_ADJ |= {(b, a) for a, b in _ADJ}

def _face(p):
    x, y, z = p
    if abs(z - 10) < 1e-9: return 'T'
    if abs(x) < 1e-9: return 'W'
    if abs(x - 10) < 1e-9: return 'E'
    if abs(y) < 1e-9: return 'N'
    return 'S'

def _proj(base, f, p):
    x, y, z = p
    m = {
        'T': {'T': (x, y), 'W': (z - 10, y), 'E': (20 - z, y), 'N': (x, z - 10), 'S': (x, 20 - z)},
        'N': {'N': (x, z), 'W': (-y, z), 'E': (10 + y, z), 'T': (x, 10 + y)},
        'S': {'S': (x, z), 'W': (y - 10, z), 'E': (20 - y, z), 'T': (x, 20 - y)},
        'W': {'W': (y, z), 'N': (-x, z), 'S': (10 + x, z), 'T': (y, 10 + x)},
        'E': {'E': (y, z), 'N': (x - 10, z), 'S': (20 - x, z), 'T': (y, 20 - x)},
    }
    return m[base][f]

def solve(pts):
    total = 0.0
    for p, q in zip(pts, pts[1:]):
        f1, f2 = _face(p), _face(q)
        if f1 == f2:
            d = pi / 3 * sqrt(sum((a - b) ** 2 for a, b in zip(p, q)))
        else:
            d = float('inf')
            for base in 'TNSEW':
                if all(f == base or (f, base) in _ADJ for f in (f1, f2)):
                    a, b = _proj(base, f1, p), _proj(base, f2, q)
                    d = min(d, sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2))
        total += round(d, 2)
    return total`;

const JAVA_SOLVE = `    static double sq(double v) { return v * v; }

    static int face(double[] p) {
        if (Math.abs(p[2] - 10) < 1e-9) return 0;
        if (Math.abs(p[0]) < 1e-9) return 1;
        if (Math.abs(p[0] - 10) < 1e-9) return 2;
        if (Math.abs(p[1]) < 1e-9) return 3;
        return 4;
    }

    static double[] proj(int base, int f, double[] p) {
        double x = p[0], y = p[1], z = p[2];
        switch (base) {
            case 0: if (f == 0) return new double[]{x, y}; if (f == 1) return new double[]{z - 10, y}; if (f == 2) return new double[]{20 - z, y}; if (f == 3) return new double[]{x, z - 10}; return new double[]{x, 20 - z};
            case 3: if (f == 3) return new double[]{x, z}; if (f == 1) return new double[]{-y, z}; if (f == 2) return new double[]{10 + y, z}; return new double[]{x, 10 + y};
            case 4: if (f == 4) return new double[]{x, z}; if (f == 1) return new double[]{y - 10, z}; if (f == 2) return new double[]{20 - y, z}; return new double[]{x, 20 - y};
            case 1: if (f == 1) return new double[]{y, z}; if (f == 3) return new double[]{-x, z}; if (f == 4) return new double[]{10 + x, z}; return new double[]{y, 10 + x};
            default: if (f == 2) return new double[]{y, z}; if (f == 3) return new double[]{x - 10, z}; if (f == 4) return new double[]{20 - x, z}; return new double[]{y, 20 - x};
        }
    }

    static double solve(double[][] pts) {
        boolean[][] adj = {
            {true, true, true, true, true},
            {true, true, false, true, true},
            {true, false, true, true, true},
            {true, true, true, true, false},
            {true, true, true, false, true},
        };
        double total = 0;
        for (int i = 0; i + 1 < pts.length; i++) {
            double[] p = pts[i], q = pts[i + 1];
            int f1 = face(p), f2 = face(q);
            double d;
            if (f1 == f2) {
                d = Math.PI / 3 * Math.sqrt(sq(p[0] - q[0]) + sq(p[1] - q[1]) + sq(p[2] - q[2]));
            } else {
                d = Double.POSITIVE_INFINITY;
                for (int base = 0; base < 5; base++) {
                    if ((f1 == base || adj[f1][base]) && (f2 == base || adj[f2][base])) {
                        double[] a = proj(base, f1, p);
                        double[] b = proj(base, f2, q);
                        d = Math.min(d, Math.hypot(a[0] - b[0], a[1] - b[1]));
                    }
                }
            }
            total += Math.floor(d * 100 + 0.5) / 100;
        }
        return total;
    }`;

export const CURATED_HARNESS_SLOTS: Record<LanguageKey, { signature: string; template: string; solveImpl: string; stub: string }> = {
  cpp17: {
    signature: 'double solve(const vector<array<double,3>>& pts)',
    template: CPP_TEMPLATE,
    solveImpl: CPP_SOLVE,
    stub: `// Implement exactly:\n// ${'double solve(const vector<array<double,3>>& pts)'}\n// pts[i] = {x, y, z} of the i-th spot, in visiting order.\n// Return the total distance (sum of per-leg distances rounded to 2 decimals).\n\ndouble solve(const vector<array<double,3>>& pts) {\n\n}`,
  },
  python3: {
    signature: 'def solve(pts: list[tuple[float, float, float]]) -> float',
    template: PY_TEMPLATE,
    solveImpl: PY_SOLVE,
    stub: `# Implement exactly:\n# def solve(pts: list[tuple[float, float, float]]) -> float\n# pts[i] = (x, y, z) of the i-th spot, in visiting order.\n# Return the total distance (sum of per-leg distances rounded to 2 decimals).\n\ndef solve(pts):\n    pass`,
  },
  java: {
    signature: 'static double solve(double[][] pts)',
    template: JAVA_TEMPLATE,
    solveImpl: JAVA_SOLVE,
    stub: `// Implement exactly:\n// static double solve(double[][] pts)\n// pts[i] = {x, y, z} of the i-th spot, in visiting order.\n// Return the total distance (sum of per-leg distances rounded to 2 decimals).\n\nstatic double solve(double[][] pts) {\n\n}`,
  },
};

/** Validate each curated harness through the judge; returns harness state. */
export async function validateCuratedHarness(problem: StoredProblem, tests: TestCase[]): Promise<Harness> {
  const comparator = makeComparator(problem.comparator);
  const languages: Harness['languages'] = {};

  for (const lang of Object.keys(CURATED_HARNESS_SLOTS) as LanguageKey[]) {
    const slot = CURATED_HARNESS_SLOTS[lang];
    let validated = false;
    try {
      const assembled = assembleSource(slot.template, slot.solveImpl);
      validated = true;
      for (const test of tests.filter((t) => t.trust === 'trusted')) {
        const { result } = await runAgainstTest(assembled, lang, test, problem.timeLimitSecs * 1000);
        if (gradeExecution(result, test.expectedOutput, comparator).verdict !== 'ACE') {
          validated = false;
          break;
        }
      }
    } catch {
      validated = false;
    }
    languages[lang] = {
      signature: slot.signature,
      template: slot.template,
      stub: slot.stub,
      solveImpl: slot.solveImpl,
      validated,
    };
  }

  const anyValidated = Object.values(languages).some((l) => l.validated);
  return {
    status: anyValidated ? 'ready' : 'failed',
    reason: anyValidated ? undefined : 'curated drivers failed example validation',
    languages,
  };
}
