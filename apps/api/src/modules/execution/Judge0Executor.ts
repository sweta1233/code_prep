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
  switch (r.status.id) {
    case 3: // Accepted
    case 4: // Wrong Answer — execution succeeded, judge logic decides WA
      return 'accepted';
    case 5:
      return 'timeout';
    case 6:
      return 'memory-limit';
    case 7:
    case 8:
    case 11:
    case 12:
      return 'runtime-error';
    case 9:
      return 'compile-error';
    default:
      return 'internal-error';
  }
}

export class Judge0Executor implements CodeExecutor {
  private headers(): Record<string, string> {
    return config.judge0.apiKey ? { 'X-Auth-Token': config.judge0.apiKey } : {};
  }

  async submit(req: Parameters<CodeExecutor['submit']>[0]): Promise<ExecutionJob> {
    const res = await fetch(`${config.judge0.baseUrl}/submissions?base64_encoded=false&wait=false`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.headers() },
      body: JSON.stringify({
        language_id: LANGUAGE_IDS[req.language],
        source_code: req.sourceCode,
        stdin: req.stdin,
        cpu_time_limit: Math.ceil(req.cpuTimeLimitMs / 1000) + 1,
        memory_limit: Math.ceil(req.memoryLimitKb / 1024 / 1024), // MB for judge0
      }),
    });
    if (!res.ok) throw new Error(`Judge0 submit failed: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as Judge0Submission;
    return { externalId: body.token };
  }

  async poll(job: ExecutionJob): Promise<ExecutionResult | 'pending'> {
    const res = await fetch(`${config.judge0.baseUrl}/submissions/${job.externalId}?base64_encoded=false`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`Judge0 poll failed: ${res.status}`);
    const r = (await res.json()) as Judge0Result;
    if (r.status.id <= 2) return 'pending'; // In Queue / Processing
    return {
      status: mapStatus(r),
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
      compileMessage: r.compile_output ?? undefined,
      cpuTimeMs: r.time ? Math.round(parseFloat(r.time) * 1000) : undefined,
      memoryKb: r.memory ?? undefined,
    };
  }
}
