import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CodeExecutor, ExecutionJob, ExecutionRequest, ExecutionResult } from './CodeExecutor.js';

/**
 * DEV-ONLY executor: compiles/runs on the local machine with a hard timeout.
 * NOT a sandbox — never expose this to other users. It exists so the whole
 * product loop (parse -> workspace -> run -> verdict) works before you have
 * a Judge0 key. Switch with EXECUTOR=judge0.
 */

type Tool = { cmd: string; args: string[] };

const whichCache = new Map<string, boolean>();
function has(cmd: string): Promise<boolean> {
  if (whichCache.has(cmd)) return Promise.resolve(whichCache.get(cmd)!);
  return new Promise((resolve) => {
    execFile(cmd, ['--version'], { timeout: 5000, shell: process.platform === 'win32' }, (err) => {
      whichCache.set(cmd, !err);
      resolve(!err);
    });
  });
}

function runTool(tool: Tool, cwd: string): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      tool.cmd,
      tool.args,
      { cwd, timeout: 30_000, maxBuffer: 4 * 1024 * 1024, shell: process.platform === 'win32' },
      (err, _out, stderr) => {
        resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stderr });
      },
    );
  });
}

/** Use the java.exe that ships in the SAME bin dir as javac — PATH may point at
 *  an older JRE (e.g. javac 17 + java 8 => UnsupportedClassVersionError). */
let javaPath: Promise<string> | null = null;
function javaLauncher(): Promise<string> {
  if (!javaPath) {
    javaPath = new Promise((resolve) => {
      execFile('where', ['javac'], { timeout: 5000 }, (err, out) => {
        if (err) return resolve('java');
        const javac = out.split(/\r?\n/).map((l) => l.trim()).find((l) => /javac\.exe$/i.test(l));
        if (!javac) return resolve('java');
        const candidate = join(javac.replace(/javac\.exe$/i, ''), 'java.exe');
        resolve(existsSync(candidate) ? candidate : 'java');
      });
    });
  }
  return javaPath;
}

function runProgram(
  cmd: string,
  args: string[],
  opts: { cwd: string; stdin: string; timeoutMs: number; noShell?: boolean },
): Promise<ExecutionResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(cmd, args, { cwd: opts.cwd, shell: opts.noShell ? false : process.platform === 'win32' });
    let stdout = '';
    let stderr = '';
    let killed = false;

    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGKILL');
    }, opts.timeoutMs);

    child.stdout?.on('data', (d) => (stdout += d));
    child.stderr?.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ status: 'internal-error', stderr: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const cpuTimeMs = Date.now() - started;
      if (killed) resolve({ status: 'timeout', stdout, cpuTimeMs });
      else if (code !== 0) resolve({ status: 'runtime-error', stdout, stderr, cpuTimeMs });
      else resolve({ status: 'accepted', stdout, stderr, cpuTimeMs });
    });

    child.stdin?.write(opts.stdin);
    child.stdin?.end();
  });
}

export class LocalExecutor implements CodeExecutor {
  async submit(req: ExecutionRequest): Promise<ExecutionJob> {
    const dir = mkdtempSync(join(tmpdir(), `codeprep-${randomUUID().slice(0, 8)}-`));
    const job: ExecutionJob & { dir: string } = { externalId: randomUUID(), dir };

    if (req.language === 'python3') {
      writeFileSync(join(dir, 'solution.py'), req.sourceCode);
      const py = (await has('python')) ? 'python' : (await has('py')) ? 'py' : null;
      if (!py) return this.fail(job, 'internal-error', 'No local python found. Install Python or set EXECUTOR=judge0.');
      const result = await runProgram(py, ['solution.py'], {
        cwd: dir, stdin: req.stdin, timeoutMs: req.cpuTimeLimitMs + 2000,
      });
      this.settle(job, result);
      return job;
    }

    if (req.language === 'cpp17') {
      writeFileSync(join(dir, 'solution.cpp'), req.sourceCode);
      if (!(await has('g++'))) return this.fail(job, 'internal-error', 'No local g++ found. Install MinGW or set EXECUTOR=judge0.');
      const exe = process.platform === 'win32' ? 'solution.exe' : 'solution';
      const compiled = await runTool({ cmd: 'g++', args: ['-std=c++17', '-O2', '-static', 'solution.cpp', '-o', exe] }, dir);
      if (compiled.code !== 0) return this.fail(job, 'compile-error', compiled.stderr);
      const result = await runProgram(join(dir, exe), [], { cwd: dir, stdin: req.stdin, timeoutMs: req.cpuTimeLimitMs + 2000, noShell: true });
      this.settle(job, result);
      return job;
    }

    // java
    writeFileSync(join(dir, 'Main.java'), req.sourceCode);
    if (!(await has('javac'))) return this.fail(job, 'internal-error', 'No local JDK found. Install Java or set EXECUTOR=judge0.');
    const compiled = await runTool({ cmd: 'javac', args: ['Main.java'] }, dir);
    if (compiled.code !== 0) return this.fail(job, 'compile-error', compiled.stderr);
    const result = await runProgram(await javaLauncher(), ['-cp', '.', 'Main'], { cwd: dir, stdin: req.stdin, timeoutMs: req.cpuTimeLimitMs + 2000, noShell: true });
    this.settle(job, result);
    return job;
  }

  private results = new Map<string, ExecutionResult>();

  private fail(job: ExecutionJob, status: ExecutionResult['status'], message: string): ExecutionJob {
    this.results.set(job.externalId, { status, stderr: message, compileMessage: status === 'compile-error' ? message : undefined });
    return job;
  }

  private settle(job: ExecutionJob, result: ExecutionResult) {
    this.results.set(job.externalId, result);
  }

  async poll(job: ExecutionJob): Promise<ExecutionResult | 'pending'> {
    // LocalExecutor finishes inside submit(); poll just reads the result.
    return this.results.get(job.externalId) ?? { status: 'internal-error', stderr: 'job result lost' };
  }
}
