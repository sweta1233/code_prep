export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:4000';
export const GROQ_KEYS_URL = 'https://console.groq.com/keys';

/* ---- per-user Groq key (localStorage; sent with each AI request) ---- */
const KEY_STORE = 'codeprep.groqKey';

// localStorage can THROW (Safari private mode, Edge strict tracking
// prevention, quota) — never let key access crash the app. An in-memory
// mirror keeps the key usable for the current session even when storage is
// blocked, so a "derive again" click right after entering the key still works.
let memKey = '';

export function getGroqKey(): string {
  if (typeof window === 'undefined') return '';
  try {
    const v = window.localStorage.getItem(KEY_STORE);
    if (v) { memKey = v; return v; }
    return memKey;
  } catch {
    return memKey;
  }
}
export function setGroqKey(key: string) {
  const v = key.trim();
  memKey = v;
  try {
    if (v) window.localStorage.setItem(KEY_STORE, v);
    else window.localStorage.removeItem(KEY_STORE);
  } catch {
    /* storage blocked — the in-memory mirror above keeps this session working */
  }
}

export class ApiError extends Error {
  code?: string;
  keyUrl?: string;
  status?: number;
}

/* ---- homepage visitor counters ----
 * A persistent device UUID (localStorage) identifies "one system". It's created
 * once per browser and reused forever, so refreshes and repeat visits never
 * inflate the total. Sent with each heartbeat; the server dedupes by it. */
const VISITOR_STORE = 'codeprep.visitorId';

export function getVisitorId(): string {
  if (typeof window === 'undefined') return '';
  try {
    const existing = window.localStorage.getItem(VISITOR_STORE);
    if (existing && /^[0-9a-f-]{36}$/i.test(existing)) return existing;
    const id =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-4000-8000-${Math.random().toString(16).slice(2, 14)}`;
    window.localStorage.setItem(VISITOR_STORE, id);
    return id;
  } catch {
    // storage blocked (private mode) — return an ephemeral id for this session
    return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '';
  }
}

export interface StatsResponse {
  live: number;
  total: number;
}

/** Heartbeat: registers this device + refreshes presence, returns both counts. */
export async function pingStats(): Promise<StatsResponse> {
  const visitorId = getVisitorId();
  if (!visitorId) return { live: 0, total: 0 };
  const res = await fetchTimeout(
    `${API_URL}/api/stats/ping`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId }),
    },
    10_000,
  );
  return (await res.json().catch(() => ({ live: 0, total: 0 }))) as StatsResponse;
}

export interface HarnessLang {
  signature: string;
  template: string;
  stub: string;
  validated: boolean;
}

export interface ProblemHarness {
  status: 'generating' | 'ready' | 'failed' | 'unavailable';
  reason?: string;
  languages: Record<string, HarnessLang>;
}

export interface EnrichmentDiagnostics {
  candidates: number;
  agreed: number;
  disagreed: number;
  refErrors: number;
  refA?: { compiled: boolean; passedExamples: boolean; detail?: string };
  refB?: { compiled: boolean; passedExamples: boolean; detail?: string };
  samples: { input: string; outA: string; outB: string }[];
  /** Tier 6: AI generator-program funnel (only present when the layer ran) */
  generators?: { programs: number; ran: number; valid: number };
}

export interface ProblemEnrichment {
  status: 'pending' | 'running' | 'done' | 'failed' | 'unavailable';
  reason?: string;
  added: number;
  /** which oracle produced the derived tests */
  oracle?: 'user-reference' | 'dual-solver' | 'single-solver';
  diagnostics?: EnrichmentDiagnostics;
}

export interface TestSummary {
  id: string;
  input: string | null;
  expectedOutput: string | null;
  category: string;
  origin: string;
  trust: string;
  isHidden: boolean;
}

export interface ProblemResponse {
  ok: boolean;
  problemId: string;
  parser: string;
  problem: {
    id: string;
    title: string;
    description: string;
    inputFormat: string;
    outputFormat: string;
    constraints: string[];
    difficulty?: string;
    timeLimitSecs: number;
    comparator: string;
    examples: { input: string; output: string; explanation?: string }[];
    harness?: ProblemHarness;
    enrichment?: ProblemEnrichment;
    /** true when the creator pasted a reference solution — it mints hidden tests server-side */
    hasReference?: boolean;
  };
  testCases: TestSummary[];
  templates: Record<string, string>;
}

async function orThrow<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) {
    const err = new ApiError(body.error ?? `HTTP ${res.status}`);
    err.code = body.code;
    err.keyUrl = body.keyUrl;
    err.status = res.status;
    throw err;
  }
  return body as T;
}

/** Fetch with a per-endpoint timeout. AI generation — especially multi-image
 *  vision — can legitimately take minutes; the old flat 30s aborted healthy
 *  requests and surfaced a raw "signal timed out" DOMException to the user. */
async function fetchTimeout(url: string, init: RequestInit | undefined, ms: number): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
  } catch (err) {
    if ((err as { name?: string })?.name === 'TimeoutError') {
      throw new ApiError(`Timed out after ${Math.round(ms / 1000)}s — the AI may still be finishing; please try again.`);
    }
    throw err;
  }
}

export async function generateFromText(
  rawStatement: string,
  reference?: { solution: string; language: 'python3' | 'cpp17' },
): Promise<ProblemResponse> {
  const key = getGroqKey();
  return orThrow(
    await fetchTimeout(`${API_URL}/api/problems/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rawStatement,
        ...(key ? { groqApiKey: key } : {}),
        ...(reference?.solution.trim() ? { referenceSolution: reference.solution, referenceLanguage: reference.language } : {}),
      }),
    }, 120_000),
  );
}

export async function generateFromImages(files: File[]): Promise<ProblemResponse> {
  const form = new FormData();
  const key = getGroqKey();
  files.forEach((f) => form.append('file', f));
  return orThrow(
    await fetchTimeout(`${API_URL}/api/problems/generate-images`, {
      method: 'POST',
      headers: { ...(key ? { 'x-groq-key': key } : {}) },
      body: form,
    }, 180_000),
  );
}

export async function getProblem(id: string): Promise<ProblemResponse> {
  return orThrow(await fetchTimeout(`${API_URL}/api/problems/${id}`, { cache: 'no-store' }, 30_000));
}

/** Feedback & support intake — persisted server-side and emailed to the operator.
 *  `images` are base64 data URLs (screenshots); they ride only in the email. */
export async function sendFeedback(payload: {
  kind: 'feedback' | 'support';
  message: string;
  email?: string;
  page?: string;
  images?: string[];
}): Promise<{ ok: boolean; mailed: boolean; images: number }> {
  return orThrow(
    await fetchTimeout(`${API_URL}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }, 30_000),
  );
}

/** Server-reported capabilities. `languages` = runnable on this host (others hidden). */
export interface HealthResponse {
  ok: boolean;
  executor: string;
  ai: string;
  languages?: string[];
}

export async function getHealth(): Promise<HealthResponse> {
  const res = await fetch(`${API_URL}/api/health`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  return (await res.json()) as HealthResponse;
}

export async function rebuildHarness(problemId: string): Promise<{ ok: boolean }> {
  const key = getGroqKey();
  return orThrow(
    await fetchTimeout(`${API_URL}/api/problems/${problemId}/harness-rebuild`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(key ? { groqApiKey: key } : {}) }),
    }, 30_000),
  );
}

export async function rebuildEnrichment(problemId: string): Promise<{ ok: boolean }> {
  const key = getGroqKey();
  return orThrow(
    await fetchTimeout(`${API_URL}/api/problems/${problemId}/enrich-rebuild`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(key ? { groqApiKey: key } : {}) }),
    }, 30_000),
  );
}

export interface SubmissionResponse {
  submissionId: string;
  verdict: string;
  passed: number;
  total: number;
  timeMs: number;
  memoryKb: number;
  timeBeats?: number;
  memoryBeats?: number;
  peerCount?: number;
  mock: boolean;
  results: {
    testCaseId: string;
    testNo: number;
    verdict: string;
    input?: string;
    expected?: string;
    actual?: string;
    compileMessage?: string;
    stderr?: string;
    timeMs?: number;
    memoryKb?: number;
    cached: boolean;
    visible: boolean;
  }[];
  /** Crash/TLE stress probes — Submit + stdin + all-passed only. Never produce WA. */
  probes?: {
    ran: number;
    survived: number;
    failed: number;
    downgraded: boolean;
    verdict?: string;
    results: {
      probeNo: number;
      verdict: string;
      input: string;
      timeMs?: number;
      memoryKb?: number;
    }[];
  };
}

export async function runSubmission(payload: {
  problemId: string;
  language: string;
  sourceCode: string;
  mode: 'run' | 'submit';
  style: 'stdin' | 'function';
}): Promise<SubmissionResponse> {
  return orThrow(
    await fetchTimeout(`${API_URL}/api/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }, 120_000),
  );
}

/* ---- developer portal: self-serve API keys ---- */

export interface SelfServeKeyResponse {
  ok: boolean;
  id: string;
  apiKey: string;
  dailyLimit: number;
  note: string;
}

/** Exchange email + app name for a quota-capped /api/v1 key. Shown once —
 *  the server stores only its hash, so a lost key is a revoked key. */
export async function requestSelfServeKey(email: string, appName: string): Promise<SelfServeKeyResponse> {
  return orThrow(
    await fetchTimeout(`${API_URL}/api/keys/self-serve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // 'website' is a honeypot hidden from the UI — bots fill it, humans don't
      body: JSON.stringify({ email, appName, website: '' }),
    }, 15_000),
  );
}
