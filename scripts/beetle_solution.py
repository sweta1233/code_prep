import sys
from math import sqrt, pi

# Reference solution for "Beetle and Honey" — used ONLY to verify the judge
# pipeline end-to-end (not product code; a future curated-problem seed).

def face_of(p):
    x, y, z = p
    if abs(z - 10) < 1e-9: return 'T'
    if abs(x) < 1e-9: return 'W'
    if abs(x - 10) < 1e-9: return 'E'
    if abs(y) < 1e-9: return 'N'
    if abs(y - 10) < 1e-9: return 'S'
    return '?'

ADJ = {('T','N'),('T','S'),('T','E'),('T','W'),('N','E'),('N','W'),('S','E'),('S','W')}
ADJ |= {(b, a) for a, b in ADJ}

def to2d(base, p):
    x, y, z = p
    if base == 'T':
        return {'T': (x, y), 'W': (z - 10, y), 'E': (20 - z, y), 'N': (x, z - 10), 'S': (x, 20 - z)}[base_face]
    if base == 'N':
        return {'N': (x, z), 'W': (-y, z), 'E': (10 + y, z), 'T': (x, 10 + y)}[base_face]
    if base == 'S':
        return {'S': (x, z), 'W': (y - 10, z), 'E': (20 - y, z), 'T': (x, 20 - y)}[base_face]
    if base == 'W':
        return {'W': (y, z), 'N': (-x, z), 'S': (10 + x, z), 'T': (y, 10 + x)}[base_face]
    if base == 'E':
        return {'E': (y, z), 'N': (x - 10, z), 'S': (20 - x, z), 'T': (y, 20 - x)}[base_face]

def leg(p, q):
    global base_face
    f1, f2 = face_of(p), face_of(q)
    if f1 == f2:
        return pi / 3 * sqrt(sum((a - b) ** 2 for a, b in zip(p, q)))
    best = float('inf')
    for base in 'TNSEW':
        if all(f == base or (f, base) in ADJ for f in (f1, f2)):
            base_face = f1; a = to2d(base, p)
            base_face = f2; b = to2d(base, q)
            best = min(best, sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2))
    return best

data = sys.stdin.read().replace(',', ' ').split()
n = int(data[0])
pts = [(float(data[1 + 3 * i]), float(data[2 + 3 * i]), float(data[3 + 3 * i])) for i in range(n)]
total = 0.0
for i in range(n - 1):
    total += round(leg(pts[i], pts[i + 1]), 2)
print(f'{total:.2f}')
