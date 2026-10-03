export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:4000';
export const GROQ_KEYS_URL = 'https://console.groq.com/keys';

/* ---- per-user Groq key (localStorage; sent with each AI request) ---- */
const KEY_STORE = 'codeprep.groqKey';

export function getGroqKey(): string {
  if (typeof window === 'undefined') return '';
  return window.localStorage.getItem(KEY_STORE) ?? '';
}
export function setGroqKey(key: string) {
  if (key) window.localStorage.setItem(KEY_STORE, key.trim());
  else window.localStorage.removeItem(KEY_STORE);
}

export class ApiError extends Error {
  code?: string;
  keyUrl?: string;
  status?: number;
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
}

export interface ProblemEnrichment {
  status: 'pending' | 'running' | 'done' | 'failed' | 'unavailable';
  reason?: string;
  added: number;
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

/** Fetch with a 30s timeout (generation can be slow due to AI calls). */
function fetchTimeout(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
}

export async function generateFromText(rawStatement: string): Promise<ProblemResponse> {
  const key = getGroqKey();
  return orThrow(
    await fetchTimeout(`${API_URL}/api/problems/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawStatement, ...(key ? { groqApiKey: key } : {}) }),
    }),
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
    }),
  );
}

export async function getProblem(id: string): Promise<ProblemResponse> {
  return orThrow(await fetchTimeout(`${API_URL}/api/problems/${id}`, { cache: 'no-store' }));
}

export async function rebuildHarness(problemId: string): Promise<{ ok: boolean }> {
  const key = getGroqKey();
  return orThrow(
    await fetchTimeout(`${API_URL}/api/problems/${problemId}/harness-rebuild`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(key ? { groqApiKey: key } : {}) }),
    }),
  );
}

export async function rebuildEnrichment(problemId: string): Promise<{ ok: boolean }> {
  const key = getGroqKey();
  return orThrow(
    await fetchTimeout(`${API_URL}/api/problems/${problemId}/enrich-rebuild`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(key ? { groqApiKey: key } : {}) }),
    }),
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
    }),
  );
}
