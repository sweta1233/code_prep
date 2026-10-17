import sys

def main():
    toks = sys.stdin.read().replace(',', ' ').split()
    if not toks:
        return
    n = int(toks[0])
    cells = toks[1:1 + n * n]
    grid = [cells[i * n:(i + 1) * n] for i in range(n)]
    hurdles = set('SLWT')
    start = dest = None
    route = set()
    for i in range(n):
        for j in range(n):
            v = grid[i][j]
            if v == 'A':
                start = (i, j)
            elif v == 'D':
                dest = (i, j)
            elif v == 'R':
                route.add((i, j))

    def adj(a, b):
        return max(abs(a[0] - b[0]), abs(a[1] - b[1])) == 1

    order = []
    seen = {start}

    def dfs(cur):
        if len(order) == len(route) and adj(cur, dest):
            return True
        for nxt in sorted(route - seen):
            if adj(cur, nxt):
                seen.add(nxt)
                order.append(nxt)
                if dfs(nxt):
                    return True
                order.pop()
                seen.discard(nxt)
        return False

    if start is None or dest is None or not dfs(start):
        print('DESTINATION')
        return

    lines = []
    for (i, j) in order:
        hs = []
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                if di == 0 and dj == 0:
                    continue
                x, y = i + di, j + dj
                if 0 <= x < n and 0 <= y < n and grid[x][y] in hurdles:
                    hs.append(grid[x][y])
        hs.sort()
        lines.append(' '.join(hs) if hs else 'NO HURDLES')
    lines.append('DESTINATION')
    print('\n\n'.join(lines))

main()
