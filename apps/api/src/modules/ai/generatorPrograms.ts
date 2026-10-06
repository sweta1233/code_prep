/**
 * Tier 6 — AI-written GENERATOR PROGRAMS, validated by execution.
 *
 * The deterministic Test Strategy Engine covers integer count-array /
 * count-lines / grid shapes. Everything else (strings, trees, mixed formats,
 * semantic constraints like "no point on an edge") honestly gets an empty
 * plan. Tier 6 fills exactly that gap: the model writes small Python programs
 * that PRINT one valid input each (seeded, reads no stdin); we sandbox-run
 * every program on the real judge and keep only outputs that pass structural
 * + constraint-envelope validation.
 *
 * Programs beat raw-text candidates for two reasons:
 *   1. a program can express legality the regex parser can't (valid face
 *      coordinates away from edges, balanced parentheses, trees) — the model
 *      encodes the SEMANTICS once, we verify them by running;
 *   2. execution is a hard filter: a hallucinated format crashes or prints
 *   garbage that the envelope check drops, instead of silently entering
 *   the pool as it would with a copy-pasted text blob.
 *
 * The AI is still never the authority: a generator output is just another
 * candidate INPUT. It becomes a hidden test only after the existing oracle
 * (dual-agreeing solvers or a validated reference) answers it through the
 * judge. The AI here is a fallback layer — invoked only when the
 * deterministic plan is thin, and skipped entirely without a key.
 */

import { z } from 'zod';
import type { StoredProblem } from '@codeprep/shared';
import { runAgainstTest } from '../judging/judge.js';
import { parseConstraintVars, type StrategyInput } from '../testing/strategyEngine.js';

const GENERATORS_PROMPT = `Write up to 8 small Python 3 GENERATOR programs that produce valid test INPUTS for this competitive-programming problem.
Return JSON: { "programs": [ { "code": string } ] }
Hard rules for EVERY program:
- Reads NOTHING from stdin. Prints EXACTLY ONE complete test input to stdout, then exits. No prompts, no labels, no trailing explanation lines.
- Deterministic: the FIRST line of code is random.seed(K) where K is the program's index (1, 2, 3, ...). Use the random module only after seeding.
- The printed input must satisfy EVERY printed constraint and use EXACTLY the token separators and line layout of the statement examples (spaces vs newlines vs commas).
- One strategy per program, in this order:
  1) smallest legal input  2) largest legal input  3) every value at its minimum
  4) every value at its maximum  5) values alternating between extremes
  6) values drawn only from boundary values  7-8) random mid-size legal inputs
- Keep total output under 5000 whitespace-separated tokens.
Return JSON only.`;

const programsSchema = z.object({
  programs: z.array(z.object({ code: z.string().min(20).max(20_000) })).min(1).max(10),
});

// Generators just print a string — anything slower is looping or reading stdin.
// Judge0 CE caps cpu_time_limit at 15s and the executor pads +1s, so stay low.
const GEN_LIMIT_MS = 5_000;
const MAX_GEN_TOKENS = 8_000;

export interface GeneratorStats {
  programs: number; // programs received from the model
  ran: number; // programs that executed cleanly
  valid: number; // outputs that survived validation
}

/**
 * Loosest sanity envelope across every parsed constraint variable
 * ([min lo, max hi]). A generated numeric token OUTSIDE this range is
 * certainly illegal for at least one reading of the constraints — drop it.
 * Null when the statement has no parsable numeric constraints: then we
 * can't judge numerics and rely on structure only.
 */
function constraintEnvelope(problem: StoredProblem): { lo: number; hi: number } | null {
  const vars = parseConstraintVars(problem);
  if (!vars.length) return null;
  return { lo: Math.min(...vars.map((v) => v.lo)), hi: Math.max(...vars.map(v => v.hi)) };
}

const NUM_RE = /^-?\d+(\.\d+)?$/;

/** Returns a rejection reason, or null when the output looks plausible. */
export function validateGeneratorOutput(
  stdout: string,
  env: ReturnType<typeof constraintEnvelope>,
  knownInputs: Set<string>,
): string | null {
  const text = stdout.replace(/\r\n/g, '\n').trimEnd();
  if (!text.trim()) return 'empty output';
  const tokens = text.trim().split(/\s+/);
  if (tokens.length > MAX_GEN_TOKENS) return `too large (${tokens.length} tokens)`;
  if (knownInputs.has(text.trim())) return 'duplicates an existing input';
  if (env) {
    for (const t of tokens) {
      if (!NUM_RE.test(t)) continue; // strings etc: not our jurisdiction
      const n = Number(t);
      if (n < env.lo || n > env.hi) return `value ${t} outside constraint envelope [${env.lo}, ${env.hi}]`;
    }
  }
  return null;
}

/**
 * Ask for generator programs, run each on the judge, validate outputs.
 * `ask` is injected (bound askJsonWithRetry) so this module stays free of
 * provider plumbing and circular imports. Never throws — the caller treats
 * this layer as a bonus.
 */
async function generateViaProgramsInner(
  problem: StoredProblem,
  ask: (prompt: string) => Promise<unknown>,
  knownInputs: Set<string>,
): Promise<{ inputs: StrategyInput[]; stats: GeneratorStats }> {
  const parsed = programsSchema.parse(await ask(GENERATORS_PROMPT));
  const env = constraintEnvelope(problem);
  const inputs: StrategyInput[] = [];
  let ran = 0;

  const BATCH = 4;
  for (let start = 0; start < parsed.programs.length && inputs.length < 12; start += BATCH) {
    const batch = parsed.programs.slice(start, start + BATCH);
    const results = await Promise.all(
      batch.map((p, bi) =>
        // empty stdin: a real generator never reads input; if it blocks it TLEs
        runAgainstTest(p.code, 'python3', { id: `gen6-${problem.id}-${start + bi}`, input: '' }, GEN_LIMIT_MS).then((r) => ({ p, r })),
      ),
    );
    for (const { p, r } of results) {
      if (r.result.status !== 'accepted') continue; // CE/RE/TLE: program dropped, no note kept
      ran++;
      const reject = validateGeneratorOutput(r.result.stdout ?? '', env, knownInputs);
      if (reject) continue;
      const input = (r.result.stdout ?? '').replace(/\r\n/g, '\n').trimEnd();
      if (inputs.some((o) => o.input.trim() === input.trim())) continue;
      inputs.push({ family: 'ai-generator', input });
      knownInputs.add(input.trim());
    }
  }
  return { inputs, stats: { programs: parsed.programs.length, ran, valid: inputs.length } };
}

/** Safe façade: any failure (bad JSON, no programs, judge hiccup) ⇒ empty. */
export async function tryGenerateViaPrograms(
  problem: StoredProblem,
  ask: (prompt: string) => Promise<unknown>,
  trustedInputs: string[],
): Promise<{ inputs: StrategyInput[]; stats?: GeneratorStats }> {
  try {
    const known = new Set(
      [...problem.examples.map((e) => e.input), ...trustedInputs].map((s) => s.replace(/\r\n/g, '\n').trim()),
    );
    return await generateViaProgramsInner(problem, ask, known);
  } catch {
    // Tier 6 is strictly a bonus layer — enrichment proceeds without it
    return { inputs: [] };
  }
}
