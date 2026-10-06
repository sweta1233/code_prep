import type { CodeExecutor, ExecutionJob, ExecutionResult } from './CodeExecutor.js';
import { config } from '../../config.js';

/**
 * Judge0 CE adapter (cloud or self-hosted — only the baseUrl changes).
 * Async token flow ONLY: create submission -> poll. Never wait=true.
 * This is the single file that knows Judge0's wire format.
 */

const LANGUAGE_IDS: Record<string, number> = {
  cpp17: 54,
  python3: 71,
  java: 62,
};

// Judge0 base64 codec: text fields (source_code, stdin, stdout, stderr,
// compile_output) are base64 when base64_encoded=true. Decoding is lossy-UTF-8
// so stray non-text bytes from compiler messages never crash the pipeline.
function toB64(s?: string): string | undefined {
  return s == null ? undefined : Buffer.from(s, 'utf8').toString('base64');
}
function fromB64(s?: string | null): string | undefined {
  if (s == null || s === '') return undefined;
  return Buffer.from(s, 'base64').toString('utf8');
}

interface Judge0Submission {
  token: string;
}

interface Judge0Result {
  status: { id: number; description: string };
  stdout: string | null;
  stderr: string | null;
  compile_output: string | null;
  message: string | null;
  time: string | null;
  memory: number | null;
}

function mapStatus(r: Judge0Result): ExecutionResult['status'] {
  // Judge0 CE v1.13 status ids: 3 Accepted, 4 Wrong Answer, 5 TLE,
  // 6 Compilation Error, 7 Runtime Error, 8 MLE, 9 Output Limit,
  // 10 Thread/Process Limit, 11 Forbidden Function, 12 Internal, 13 Exec Format.
  switch (r.status.id) {
    case 3: // Accepted
    case 4: // Wrong Answer — execution succeeded, judge logic decides WA
      return 'accepted';
    case 5:
      return 'timeout';
    case 6:
      return 'compile-error';
    case 8:
      return 'memory-limit';
    case 7:
    case 9:
    case 10:
    case 11:
      return 'runtime-error';
    case 12:
    case 13:
    default:
      return 'internal-error';
  }
}

export class Judge0Executor implements CodeExecutor {
  private headers(): Record<string, string> {
    const key = config.judge0.apiKey;
    if (!key) return {};
    // RapidAPI-hosted Judge0 expects X-RapidAPI-Key; self-hosted Judge0 CE expects X-Auth-Token.
    return /rapidapi\.com/i.test(config.judge0.baseUrl)
      ? { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': 'judge0.p.rapidapi.com' }
      : { 'X-Auth-Token': key };
  }

  async submit(req: Parameters<CodeExecutor['submit']>[0]): Promise<ExecutionJob> {
    // base64_encoded=true is mandatory for robustness: some compiler/runtime
    // messages contain non-UTF-8 bytes, and Judge0 returns HTTP 400
    // (“cannot be converted to UTF-8”) for plain-text requests that hit them.
    const res = await fetch(`${config.judge0.baseUrl}/submissions?base64_encoded=true&wait=false`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.headers() },
      body: JSON.stringify({
        language_id: LANGUAGE_IDS[req.language],
        source_code: toB64(req.sourceCode),
        stdin: toB64(req.stdin),
        cpu_time_limit: Math.ceil(req.cpuTimeLimitMs / 1000) + 1,
        memory_limit: req.memoryLimitKb, // Judge0 CE expects kilobytes (min 2048)
        // Per-process/thread limits make the worker skip isolate's `--cg` (cgroup v1),
        // which is unavailable on Docker Desktop / cgroup v2 hosts. Single-process
        // submissions are unaffected semantically.
        enable_per_process_and_thread_time_limit: true,
        enable_per_process_and_thread_memory_limit: true,
      }),
    });
    if (!res.ok) throw new Error(`Judge0 submit failed: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as Judge0Submission;
    return { externalId: body.token };
  }

  async poll(job: ExecutionJob): Promise<ExecutionResult | 'pending'> {
    const res = await fetch(`${config.judge0.baseUrl}/submissions/${job.externalId}?base64_encoded=true`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`Judge0 poll failed: ${res.status} ${await res.text()}`);
    const r = (await res.json()) as Judge0Result;
    if (r.status.id <= 2) return 'pending'; // In Queue / Processing
    return {
      status: mapStatus(r),
      stdout: fromB64(r.stdout) ?? '',
      stderr: fromB64(r.stderr) ?? '',
      compileMessage: fromB64(r.compile_output) ?? undefined,
      cpuTimeMs: r.time ? Math.round(parseFloat(r.time) * 1000) : undefined,
      memoryKb: r.memory ?? undefined,
    };
  }
}
