# CodePrep 

> Paste any coding problem — get a clean, LeetCode-style workspace with a real judge behind it.

**Live:** [codeprep-gules.vercel.app](https://codeprep-gules.vercel.app) ·
**API:** [codeprep-app.centralindia.cloudapp.azure.com](https://codeprep-app.centralindia.cloudapp.azure.com) ·
**API docs:** [/api/docs](https://codeprep-app.centralindia.cloudapp.azure.com/api/docs)

CodePrep turns a raw problem statement (pasted text or screenshots) into a full practice workspace: parsed statement, worked examples, hidden tests, starter templates in C++/Python/Java, and sandboxed execution with LeetCode-style verdicts, percentiles, and crash probes.

---

## What makes it different

- **Deterministic-first parsing** — clean statements are parsed by a rule-based engine in milliseconds, with zero AI. Groq LLMs are the fallback for messy layouts and a non-blocking background polish.
- **Honest hidden tests** — derived tests are minted by *dual-solver cross-validation*: two independent reference solutions must agree on every input before it becomes a hidden test. No hallucinated expected outputs.
- **Crash/TLE stress probes** — after you pass the full pool, 10 constraint-aware stress inputs (min/max/all-equal/alternating/boundary) are fired at your code. A crash on any of them downgrades your verdict. Passing here means *actually* passing.
- **Function mode** — LeetCode-style `solve()` harnesses: the backend generates a driver, validates it against a reference solution, and only then offers function mode. Otherwise you get honest stdin/stdout mode.
- **Percentiles that mean something** — time/memory beats-% computed against real accepted runs per problem + language.
- **Result caching** — identical (source, language, test) triples never re-execute.
- **Bring-your-own AI key** — no server-wide API bill; users can paste their own (free) Groq key per problem.
- **Public REST API** — everything the web app does is available programmatically behind Bearer-key auth at `/api/v1`, with a self-serve key portal (Groq-style: no signup, key shown once, daily quota).

## Architecture

```
┌─────────────────────┐        HTTPS        ┌──────────────────────────────────────┐
│  Vercel (Next.js 14)│ ──────────────────► │  Azure VM · Docker Compose           │
│  apps/web           │   /api/v1 + /api/*  │                                      │
│  Monaco, Tailwind,  │                     │  Caddy 2 ── auto-TLS (Let's Encrypt) │
│  Framer Motion      │                     │    └► Fastify API  apps/api          │
└─────────────────────┘                     │        ├► Postgres 16 (write-through)│
                                            │        └► Judge0 CE ── server        │
                                            │              ├ 4 isolated workers    │
                                            │              ├ Postgres 15           │
                                            │              └ Redis                 │
                                            └──────────────────────────────────────┘
```

- **Submission pipeline:** Fastify → strategy engine (test pool planning) → Judge0 sandbox (cpu/memory/real limits, cgroups jail) → output comparators → verdict + probes + percentiles.
- **Persistence:** in-memory store with a serialized write-through queue to Postgres; the API degrades gracefully to pure in-memory when the DB is unreachable (dev-mode friendly).
- **AI layer:** Groq (`openai/gpt-oss-120b` text, vision model for screenshots) with honest graceful degradation — AI failures never break a workspace.
- **Feedback loop:** DB-persisted + Gmail SMTP notifications with screenshot attachments.

## Tech stack

| Layer | Tech |
|---|---|
| Frontend | Next.js 14 (App Router), TypeScript, Tailwind CSS, Framer Motion, Monaco Editor |
| Backend | Node 20+, Fastify 4, TypeScript, Zod validation, tsx runtime |
| Judge | Self-hosted Judge0 CE (privileged Docker, isolated workers) |
| Data | PostgreSQL 16 (app) + 15 (judge0), Redis 7 |
| AI | Groq serverless LLMs (env key or per-user keys) |
| Infra | Docker Compose, Caddy (auto-HTTPS), Vercel, npm workspaces monorepo |

## Quick start (local dev)

Prereqs: **Node ≥ 20**, **Docker Desktop** (Linux containers).

```bash
npm install                          # installs all workspaces

# 1. start the databases + local Judge0 (first boot runs DB migrations)
npm run db:up
npm run judge0:up
npm run judge0:migrate               # only needed on first ever boot

# 2. run the API (:4000) and web (:3000)
npm run dev:api
npm run dev:web
```

Open http://127.0.0.1:3000 — the curated *Beetle and Honey* problem is seeded automatically with judge-validated drivers.

Useful scripts:

```bash
npm run judge0:e2e      # end-to-end: submit a real solution, expect ACE + 10/10 probes
npm run build           # typecheck + build all workspaces
npm run judge0:status   # container health
```

> Windows note: use `127.0.0.1`, not `localhost` — Node resolves `localhost` to `::1` first, which Docker's port proxy doesn't serve.

## Configuration

The API reads `apps/api/.env` locally; production reads `deploy/.env` (see `deploy/.env.prod.example`).

| Variable | Purpose |
|---|---|
| `EXECUTOR` | `judge0` (sandbox) or `mock` (no Docker needed) |
| `JUDGE0_BASE_URL` | Judge0 API endpoint |
| `DATABASE_URL` | Postgres for write-through persistence (unset ⇒ in-memory mode) |
| `GROQ_API_KEY` | optional server-wide AI fallback key |
| `ALLOWED_ORIGIN` | CORS lockdown to the deployed frontend origin |
| `ADMIN_TOKEN` | protects `POST/GET/DELETE /api/keys` (admin key management) |
| `FREE_KEY_DAILY_LIMIT` | daily request cap for self-serve portal keys (default 100) |
| `DISABLED_LANGUAGES` | e.g. `java` on hosts that can't sandbox the JVM |
| `SMTP_*` / `FEEDBACK_TO` | feedback email delivery |

## Production deployment

`deploy/` contains the full single-VPS stack — one command brings up Caddy, the API, both databases, Redis, and Judge0 with 4 workers:

```bash
cd deploy
cp .env.prod.example .env      # set API_DOMAIN, passwords, ALLOWED_ORIGIN
# edit judge0.conf — change the DB/Redis passwords
docker compose -f docker-compose.prod.yml up -d --build
```

Only Caddy is published (80/443); everything else lives on an internal Docker network. Caddy auto-issues and renews Let's Encrypt certificates for `API_DOMAIN`. The web app deploys separately to Vercel with `NEXT_PUBLIC_API_URL` pointing at the API. See [deploy/DEPLOY.md](deploy/DEPLOY.md) for the full walkthrough.

Current deployment: Azure VM (Ubuntu 24.04, 2 vCPU / 8 GB) · `codeprep-app.centralindia.cloudapp.azure.com`.

## Public API

The whole platform is API-first — grab a free key at **[/developers](https://codeprep-gules.vercel.app/developers)** (no signup, no card), drop it in your `.env`, call from anywhere:

```bash
# free self-serve key (100 req/day, shown once, hash-only storage)
curl -X POST https://<host>/api/keys/self-serve \
     -H "content-type: application/json" -d '{"email":"you@project.dev","appName":"my-dsa-bot"}'

# judge a submission
curl -X POST https://<host>/api/v1/submissions \
     -H "Authorization: Bearer cpk_xxx" -H "content-type: application/json" \
     -d '{"problemId":"beetle-and-honey","language":"python3","sourceCode":"...","mode":"submit","style":"stdin"}'
```

Interactive reference with try-it-out: **`/api/docs`** · machine-readable contract: **`/api/openapi.json`** (importable into Postman/Insomnia).

| Surface | Auth | Used by |
|---|---|---|
| `/api/*` | none (CORS-locked) | the web app |
| `/api/v1/*` | `Authorization: Bearer <key>` | third-party integrations |

Self-serve keys are capped at 100 requests/day (429 beyond, tracked via the `x-key-requests-remaining` header); admin-minted keys via `POST /api/keys` + `x-admin-token` are unlimited.

Core endpoints: `POST /problems/generate` (statement → workspace), `GET /problems/:id`, `POST /submissions` (run/submit + verdicts + probes + percentiles), `GET /stats`, `POST /feedback`.

## Project layout

```
apps/web/          Next.js 14 frontend (Vercel)
apps/api/          Fastify API — routes, judging, AI, execution, persistence
  src/modules/
    execution/     CodeExecutor abstraction: Judge0 / local / mock
    judging/       output comparators + verdict logic
    testing/       strategy engine, crash probes
    ai/            Groq providers, rule-based parser, harness generator,
                   test enrichment (dual-solver cross-validation)
    cache/         execution result cache
  src/routes/      problems, submissions, feedback, stats, keys
  src/db/          Postgres client + write-through store
packages/shared/   types + zod schemas shared by api & web
deploy/            production compose, Caddyfile, Dockerfile.api, DEPLOY.md
judge0/            local-dev Judge0 CE compose stack
scripts/           verification suite (e2e judge, probes, derivation, oracle)
```

## Verification

Judging correctness is treated as a testable property, not a hope:

```bash
node scripts/verify-e2e-judge0.mjs      # full pipeline against any running API ($API_BASE)
node scripts/verify-strategy-engine.mjs # constraint-aware test planning
node scripts/verify-crash-probes.mjs    # probe generation + verdict downgrade rules
node scripts/verify-reference-oracle.mjs# dual-solver hidden-test derivation
node scripts/verify-tier6-generators.mjs
```

---

Built as a self-hosted alternative to hosted-code-runner learning platforms — real sandboxing, honest tests, zero per-submission cost.
# code_prep
