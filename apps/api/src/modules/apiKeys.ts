import { createHash, randomBytes } from 'node:crypto';
import { getPool } from '../db/client.js';

/**
 * API keys — makes the /api/v1 surface usable like a cloud service
 * (Groq/MongoDB-style: create a key, send it as a Bearer token).
 *
 * Only the sha256 hash is persisted; the plaintext key is returned once at
 * creation and never recoverable. Like the rest of the store we keep an
 * in-memory mirror so verification is a Map lookup (no per-request SQL), and
 * everything degrades gracefully with the DB down (keys live in memory only).
 */

export interface ApiKeyInfo {
  id: string;
  label: string;
  /** set for self-serve portal keys; admin-minted keys have none */
  email?: string;
  /** requests/day; null/undefined = unlimited (admin trust) */
  dailyLimit?: number | null;
  createdAt: string;
  lastUsedAt: string | null;
}

// sha256(key) -> metadata
const keysByHash = new Map<string, ApiKeyInfo>();

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function hashKey(plain: string): string {
  return createHash('sha256').update(plain).digest('hex');
}

/** cpk_ + 32 url-safe-ish chars. Prefix makes leaked keys recognisable to scanners. */
function newKey(): string {
  const bytes = randomBytes(32);
  let out = 'cpk_';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

/** Load existing key hashes at boot so restarts don't invalidate live keys. */
export async function loadKeys(): Promise<void> {
  const pool = getPool();
  if (!pool) return;
  try {
    const res = await pool.query('SELECT id, key_hash, label, email, daily_limit, created_at, last_used_at FROM api_keys');
    for (const r of res.rows) {
      keysByHash.set(r.key_hash, {
        id: r.id,
        label: r.label,
        email: r.email ?? undefined,
        dailyLimit: r.daily_limit ?? null,
        createdAt: r.created_at.toISOString(),
        lastUsedAt: r.last_used_at ? r.last_used_at.toISOString() : null,
      });
    }
    console.log(`[api-keys] loaded ${keysByHash.size} key(s)`);
  } catch (err) {
    console.warn(`[api-keys] load failed (${(err as Error).message}) — running with in-memory keys only`);
  }
}

export async function createKey(
  label: string,
  opts?: { email?: string; dailyLimit?: number | null },
): Promise<{ id: string; secret: string }> {
  const secret = newKey();
  const hash = hashKey(secret);
  const id = 'key_' + hash.slice(0, 8);
  const info: ApiKeyInfo = {
    id,
    label,
    ...(opts?.email ? { email: opts.email } : {}),
    dailyLimit: opts?.dailyLimit ?? null,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
  };
  keysByHash.set(hash, info);
  const pool = getPool();
  if (pool) {
    try {
      await pool.query(
        'INSERT INTO api_keys (id, key_hash, label, email, daily_limit) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
        [id, hash, label, opts?.email ?? null, opts?.dailyLimit ?? null],
      );
    } catch (err) {
      console.warn(`[api-keys] persist failed (${(err as Error).message}) — key works until restart`);
    }
  }
  return { id, secret };
}

/** Returns the key's metadata when valid, else null. Touches lastUsedAt lazily. */
export async function verifyKey(plain: string): Promise<ApiKeyInfo | null> {
  const info = keysByHash.get(hashKey(plain));
  if (!info) return null;
  info.lastUsedAt = new Date().toISOString();
  const pool = getPool();
  if (pool) {
    void pool.query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [info.id]).catch(() => {});
  }
  return info;
}

export function listKeys(): (ApiKeyInfo & { usedToday: number })[] {
  const day = utcDay();
  return [...keysByHash.values()].map((k) => ({
    ...k,
    usedToday: usage.get(k.id)?.day === day ? usage.get(k.id)!.count : 0,
  }));
}

/* ---- daily quota (per key, UTC-day) -------------------------------------
 * In-memory counters: a restart zeroes the day's usage — acceptable for
 * beta abuse-control, NOT for billing. Unlimited when dailyLimit is null. */
const usage = new Map<string, { day: string; count: number }>();
const utcDay = () => new Date().toISOString().slice(0, 10);

export function consumeQuota(info: ApiKeyInfo): { allowed: boolean; remaining: number } {
  if (!info.dailyLimit) return { allowed: true, remaining: Infinity };
  const day = utcDay();
  const cur = usage.get(info.id)?.day === day ? usage.get(info.id)! : { day, count: 0 };
  if (cur.count >= info.dailyLimit) return { allowed: false, remaining: 0 };
  cur.count++;
  usage.set(info.id, cur);
  return { allowed: true, remaining: info.dailyLimit - cur.count };
}

export async function revokeKey(id: string): Promise<boolean> {
  let found = false;
  for (const [hash, info] of keysByHash) {
    if (info.id === id) {
      keysByHash.delete(hash);
      found = true;
    }
  }
  const pool = getPool();
  if (pool) {
    try {
      await pool.query('DELETE FROM api_keys WHERE id = $1', [id]);
    } catch {
      /* memory already revoked */
    }
  }
  return found;
}
