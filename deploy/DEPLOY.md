# Deploying CodePrep to production (single VPS + Vercel)

Architecture:

```
Reddit users ──> Vercel (apps/web, Next.js)  ──HTTPS──>  VPS
                                                         ├─ caddy        (80/443, auto-HTTPS)
                                                         ├─ api          (Fastify, codeprep image)
                                                         ├─ db           (Postgres 16 — problems/tests/percentiles)
                                                         └─ judge0-server/worker + judge0-db + judge0-redis (sandboxed execution)
```

Only **caddy** is publicly reachable. Judge0 and both databases have no published ports.

Requirements for the Reddit launch: **≥ 2 vCPU / 4 GB RAM / 40 GB disk** (the Judge0
compilers image alone is ~3.3 GB). Hetzner CX22 (~€4/mo) is the sweet spot.

## 1. VPS bootstrap (Hetzner / any Docker provider)

```bash
# as root on a fresh Ubuntu 24.04 box
apt update && apt install -y docker.io docker-compose-v2 git ufw
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
git clone <your-repo-url> /opt/codeprep && cd /opt/codeprep
```

## 2. Configure secrets

```bash
cd deploy
cp .env.prod.example .env
nano .env            # API_DOMAIN, CODEPREP_DB_PW, ALLOWED_ORIGIN (your Vercel URL)
nano judge0.conf     # change both passwords (POSTGRES_PASSWORD, REDIS_PASSWORD)
```

DNS: create an **A record** for `API_DOMAIN` (e.g. `api.yourdomain.com`) → VPS IP,
**before** starting the stack — Caddy needs it to issue the Let's Encrypt cert.

⚠️ `judge0.conf` must keep **LF** line endings (it is `source`d by bash in-container).

## 3. Launch

```bash
cd /opt/codeprep/deploy
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps       # api should go (healthy)
docker compose -f docker-compose.prod.yml logs -f api --tail 50
```

First boot seeds `beetle-and-honey` and validates its drivers through Judge0
(~1 min). Subsequent boots restore from Postgres and skip validation.

Smoke test from anywhere:

```bash
curl https://api.yourdomain.com/api/health
# {"ok":true,"executor":"judge0","ai":"groq (user keys)"}
API_BASE=https://api.yourdomain.com node scripts/verify-e2e-judge0.mjs
```

## 4. Web on Vercel

`vercel.json` already builds `apps/web`. In the Vercel project set:

| Env var | Value |
|---|---|
| `NEXT_PUBLIC_API_URL` | `https://api.yourdomain.com` |

Redeploy so the new URL is baked into the client bundle. Then open the app,
paste the Beetle example input, Run → Submit once to confirm the round trip.

## 5. Ops cheatsheet

```bash
docker compose -f docker-compose.prod.yml restart api     # zero-downtime-ish
docker compose -f docker-compose.prod.yml build --pull api # fresh base images
docker volume ls                                            # data lives in *_pg_data volumes
pg_dump via: docker compose exec db pg_dump -U codeprep codeprep > backup.sql
```

Backups: cron the `pg_dump` line above daily + snapshot the Hetzner volume weekly.

## Pre-launch hardening checklist

- [ ] Both DB passwords changed from defaults (`judge0.conf`, `deploy/.env`)
- [ ] `ALLOWED_ORIGIN` set to the exact Vercel URL (CORS lockdown)
- [ ] Rate limit verified: 30 req/min/IP is already active in the API
- [x] Source-code size cap per submission (50 KB, enforced in runRequestSchema)
- [ ] Uptime monitor on `/api/health` (UptimeRobot free tier, 1-min pings)
- [ ] `docker system prune` scheduled weekly (Judge0 leaves build temp in container fs, not host)
