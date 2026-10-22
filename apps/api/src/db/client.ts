import { Pool } from 'pg';
import { config } from '../config.js';

/**
 * Postgres connection layer for the write-through store.
 * The API MUST still boot without a database: if DATABASE_URL is unset or
 * the server is unreachable we log once and run in pure in-memory mode
 * (identical to the old V1 behaviour). This keeps `npm run dev` working on
 * a bare laptop while production gets real persistence.
 */

let pool: Pool | null = null;
let enabled = false;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS problems (
  id text PRIMARY KEY,
  data jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS test_cases (
  id text PRIMARY KEY,
  problem_id text NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
  data jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS accepted_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  problem_id text NOT NULL,
  language text NOT NULL,
  time_ms double precision NOT NULL,
  memory_kb double precision NOT NULL
);
CREATE INDEX IF NOT EXISTS test_cases_problem_idx ON test_cases (problem_id);
CREATE INDEX IF NOT EXISTS accepted_runs_key_idx ON accepted_runs (problem_id, language);
CREATE TABLE IF NOT EXISTS feedback (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- one row per distinct device/browser that has ever opened the app. The id is a
-- UUID the client keeps in localStorage, so refreshes never double-count.
CREATE TABLE IF NOT EXISTS visitors (
  id text PRIMARY KEY,
  first_seen timestamptz NOT NULL DEFAULT now()
);
-- API keys for the /api/v1 surface. Only the sha256 hash is stored; the
-- plaintext key is shown exactly once at creation (Groq-style).
CREATE TABLE IF NOT EXISTS api_keys (
  id text PRIMARY KEY,
  key_hash text NOT NULL UNIQUE,
  label text NOT NULL DEFAULT 'default',
  email text,
  daily_limit integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
-- self-serve portal columns (idempotent — keeps pre-existing tables current)
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS daily_limit integer;
`;

export async function initDb(): Promise<boolean> {
  if (!config.databaseUrl) {
    console.log('[db] DATABASE_URL not set — pure in-memory mode (dev fallback)');
    return false;
  }
  try {
    pool = new Pool({ connectionString: config.databaseUrl, max: 5, connectionTimeoutMillis: 5000 });
    await pool.query('SELECT 1');
    await pool.query(SCHEMA);
    enabled = true;
    console.log('[db] connected — schema ensured');
    return true;
  } catch (err) {
    console.warn(`[db] unavailable (${(err as Error).message}) — falling back to in-memory mode`);
    await pool?.end().catch(() => {});
    pool = null;
    enabled = false;
    return false;
  }
}

export const dbEnabled = () => enabled;
export const getPool = () => pool;
