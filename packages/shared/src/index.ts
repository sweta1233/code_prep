import { z } from 'zod';

/* ------------------------------------------------------------------ */
/*  Structured problem — the ONLY shape the AI/parser may emit.        */
/*  Note: no expectedOutput for generated tests here by design.        */
/* ------------------------------------------------------------------ */

export const exampleSchema = z.object({
  input: z.string(),
  output: z.string(),
  explanation: z.string().optional(),
});

export const structuredProblemSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  inputFormat: z.string().default(''),
  outputFormat: z.string().default(''),
  constraints: z.array(z.string()).default([]),
  difficulty: z.string().optional(),
  timeLimitSecs: z.number().int().positive().max(30).default(1),
  examples: z.array(exampleSchema).min(1, 'a judge needs at least one example'),
});
export type StructuredProblem = z.infer<typeof structuredProblemSchema>;

/* ------------------------------------------------------------------ */
/*  Persistence shapes                                                 */
/* ------------------------------------------------------------------ */

export const LANGUAGE_KEYS = ['cpp17', 'python3', 'java'] as const;
export type LanguageKey = (typeof LANGUAGE_KEYS)[number];

/* ------------------------------------------------------------------ */
/*  Function-mode harness (LeetCode-style: user writes solve() only)   */
/*  The driver template contains the <<USER_SOLVE>> marker where the   */
/*  user's function definition is injected before execution.           */
/* ------------------------------------------------------------------ */

export const harnessLangSchema = z.object({
  signature: z.string(),
  template: z.string(),
  stub: z.string().default(''),       // starter code shown in the editor (function mode)
  solveImpl: z.string().optional(),   // reference impl used for validation
  validated: z.boolean().default(false),
});

export const harnessSchema = z.object({
  status: z.enum(['generating', 'ready', 'failed', 'unavailable']),
  reason: z.string().optional(),
  languages: z.record(z.enum(LANGUAGE_KEYS), harnessLangSchema).default({}),
});
export type Harness = z.infer<typeof harnessSchema>;
export type HarnessLang = z.infer<typeof harnessLangSchema>;

export const SOLVE_MARKER = '<<USER_SOLVE>>';

export function assembleSource(template: string, userSolve: string): string {
  return template.replace(SOLVE_MARKER, userSolve);
}

export const testCaseSchema = z.object({
  id: z.string(),
  problemId: z.string(),
  input: z.string(),
  expectedOutput: z.string(),
  origin: z.enum(['example', 'oracle', 'ai-unverified', 'variant']),
  category: z.enum(['basic', 'boundary', 'edge', 'precision', 'adversarial', 'example']),
  trust: z.enum(['trusted', 'unverified']),
  isHidden: z.boolean(),
});
export type TestCase = z.infer<typeof testCaseSchema>;

/* ------------------------------------------------------------------ */
/*  Test-pool enrichment (derived hidden tests via dual-solver gate)   */
/* ------------------------------------------------------------------ */

export const enrichmentDiagnosticsSchema = z.object({
  candidates: z.number().int().default(0),
  agreed: z.number().int().default(0),
  disagreed: z.number().int().default(0),
  refErrors: z.number().int().default(0),
  refA: z.object({ compiled: z.boolean(), passedExamples: z.boolean(), detail: z.string().optional() }).optional(),
  refB: z.object({ compiled: z.boolean(), passedExamples: z.boolean(), detail: z.string().optional() }).optional(),
  samples: z.array(z.object({ input: z.string(), outA: z.string(), outB: z.string() })).default([]),
  /** Tier 6: AI generator-program funnel (only present when the layer ran) */
  generators: z.object({ programs: z.number().int(), ran: z.number().int(), valid: z.number().int() }).optional(),
});
export type EnrichmentDiagnostics = z.infer<typeof enrichmentDiagnosticsSchema>;

export const enrichmentSchema = z.object({
  status: z.enum(['pending', 'running', 'done', 'failed', 'unavailable']),
  reason: z.string().optional(),
  added: z.number().int().min(0).default(0),
  /** which oracle produced the derived tests */
  oracle: z.enum(['user-reference', 'dual-solver', 'single-solver']).optional(),
  diagnostics: enrichmentDiagnosticsSchema.optional(),
});
export type Enrichment = z.infer<typeof enrichmentSchema>;

export const storedProblemSchema = structuredProblemSchema.extend({
  id: z.string(),
  source: z.enum(['text-paste', 'image-upload', 'ai', 'curated']),
  rawStatement: z.string(),
  comparator: z.enum(['exact', 'trimmed', 'tokens', 'float-epsilon']),
  createdAt: z.string(),
  harness: harnessSchema.optional(),
  enrichment: enrichmentSchema.optional(),
  groqApiKey: z.string().optional(),   // server-only: used for background harness builds, never sent to clients
  referenceSolution: z.string().optional(), // server-only: user-pasted oracle for test minting, never sent to clients
  referenceLanguage: z.enum(['python3', 'cpp17']).optional(),
});
export type StoredProblem = z.infer<typeof storedProblemSchema>;

/* ------------------------------------------------------------------ */
/*  Execution layer (CodeExecutor contract)                            */
/* ------------------------------------------------------------------ */

export interface ExecutionRequest {
  language: LanguageKey;
  sourceCode: string;
  stdin: string;
  cpuTimeLimitMs: number;
  memoryLimitKb: number;
}

export interface ExecutionJob {
  externalId: string;
}

export type ExecutionStatus =
  | 'accepted'
  | 'timeout'
  | 'memory-limit'
  | 'runtime-error'
  | 'compile-error'
  | 'internal-error';

export interface ExecutionResult {
  status: ExecutionStatus;
  stdout?: string;
  stderr?: string;
  cpuTimeMs?: number;
  memoryKb?: number;
  compileMessage?: string;
}

/* ------------------------------------------------------------------ */
/*  Verdicts                                                           */
/* ------------------------------------------------------------------ */

export const VERDICTS = ['ACE', 'WA', 'TLE', 'MLE', 'RE', 'CE', 'PE', 'IE'] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface TestOutcome {
  testCaseId: string;
  testNo: number;
  verdict: Verdict;
  input?: string;
  expected?: string;
  actual?: string;
  compileMessage?: string;
  stderr?: string;
  timeMs?: number;
  memoryKb?: number;
  cached: boolean;
  visible: boolean; // hidden tests never leak expected/actual
}

export interface SubmissionResponse {
  submissionId: string;
  verdict: Verdict;
  passed: number;
  total: number;
  timeMs: number;
  memoryKb: number;
  /** Percentile (0-100) of this runtime vs past accepted submissions for the same problem+language. Only set on ACE submits. */
  timeBeats?: number;
  /** Percentile (0-100) of this memory vs past accepted submissions for the same problem+language. Only set on ACE submits. */
  memoryBeats?: number;
  /** Total accepted submissions recorded for this problem+language (pool size behind the percentile). */
  peerCount?: number;
  mock: boolean;
  results: TestOutcome[];
  /**
   * Crash/TLE stress probes — run ONLY on Submit, ONLY after every trusted test
   * passes, and ONLY in stdin mode. Inputs are generated from the statement
   * examples' own shape (valid by construction, no AI). They carry NO expected
   * output, so they can never produce WA — but a RE/TLE/MLE here is a genuine
   * bug (crash or blow-up on a valid input) and downgrades the verdict.
   */
  probes?: {
    ran: number;
    survived: number;
    failed: number;
    downgraded: boolean; // true when a probe turned an otherwise-ACE into RE/TLE/MLE
    verdict?: Verdict; // the catching verdict when downgraded
    results: ProbeOutcome[];
  };
}

export interface ProbeOutcome {
  probeNo: number;
  verdict: Verdict; // 'ACE' = survived (output not compared); RE/TLE/MLE = caught
  input: string; // the generated (valid) input, shown to help debugging
  timeMs?: number;
  memoryKb?: number;
}

/* ------------------------------------------------------------------ */
/*  API request bodies                                                 */
/* ------------------------------------------------------------------ */

export const generateTextRequestSchema = z.object({
  rawStatement: z.string().min(20, 'paste a real problem statement'),
  groqApiKey: z.string().trim().min(8, 'Groq keys are much longer than this').optional(),
  // Optional setter-grade oracle: a known-correct solution pasted by the user.
  // Validated against the statement examples, then used to mint hidden tests
  // (works on hard problems where no AI solver can be trusted).
  referenceSolution: z.string().max(20_000, 'Reference solution exceeds 20 KB').optional(),
  referenceLanguage: z.enum(['python3', 'cpp17']).optional(),
});

export const runRequestSchema = z.object({
  problemId: z.string(),
  language: z.enum(LANGUAGE_KEYS),
  // 50 KB hard cap — guards the judge pipeline against paste-bombs before execution
  sourceCode: z.string().min(1).max(50_000, 'Source code exceeds the 50 KB limit'),
  mode: z.enum(['run', 'submit']).default('run'),
  style: z.enum(['stdin', 'function']).default('stdin'),
});
export type RunRequest = z.infer<typeof runRequestSchema>;
