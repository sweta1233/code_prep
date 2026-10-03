import { z } from 'zod';
import {
  enrichmentSchema,
  type Enrichment,
  type LanguageKey,
  type StoredProblem,
  type TestCase,
} from '@codeprep/shared';
import { config, groqKey } from '../../config.js';
import { extractJson } from './groqProvider.js';
import { makeComparator } from '../judging/comparators.js';
import { gradeExecution, runAgainstTest } from '../judging/judge.js';

/**
 * Derived hidden tests with dual-solution cross-validation.
 *
 * Trust model — a candidate test enters the pool ONLY when:
 *   1. two independently prompted solutions (optimal vs simulation) both
 *      first pass EVERY statement example (they agree with ground truth), and
 *   2. they then produce comparator-equivalent output on the candidate input.
 * Agreement of two different approaches on the same input is the oracle;
 * a hallucinating model cannot fake agreement twice in a row as easily as
 * it can fake a single "expected output". Anything less collapses to zero
 * added tests — the pool never gets a wrong verdict source.
 *
 * The LLM is asked for INPUTS only (never expected outputs) — inputs carry
 * no correctness claims.
 */

const CANDIDATES_PROMPT = `Generate 20 diverse VALID test inputs for this competitive-programming problem.
Return JSON: { "inputs": string[] }
- Each input is complete stdin (use \\n between lines).
- Spread coverage across categories: minimum/degenerate case, maximum-size case, several boundary values, off-by-one traps, empty/single-element where legal, and a spread of random mid-size cases.
- Vary the numbers/strings so the cases are genuinely different, not copies.
- NEVER include outputs. Inputs only. Do not repeat the statement's own examples.
Return JSON only.`;

const SOLVER_PROMPTS: Record<'optimal' | 'simulation', string> = {
  optimal: `Solve this problem with the OPTIMAL algorithm (math/greedy/DP).
Return JSON: { "code": string }
- Complete Python 3 program: reads stdin per Input format, prints ONLY the answer.
Return JSON only.`,
  simulation: `Solve this problem with DIRECT simulation or brute-force (different from optimal). Correctness over speed.
Return JSON: { "code": string }
- Complete Python 3 program: reads stdin per Input format, prints ONLY the answer.
Return JSON only.`,
};

const candidatesSchema = z.object({ inputs: z.array(z.string().min(1)).min(1).max(30) });
const codeSchema = z.object({ code: z.string().min(1) });

function problemSpecForPrompt(p: StoredProblem) {
  // keep under Groq free-tier 8K token input limit
  const desc = p.description.length > 600 ? p.description.slice(0, 600) + '…' : p.description;
  return JSON.stringify({
    title: p.title,
    description: desc,
    inputFormat: p.inputFormat,
    outputFormat: p.outputFormat,
    constraints: p.constraints,
    examples: p.examples.map((e) => ({ input: e.input, output: e.output })),
  });
}

async function askJson(jsonPrompt: string, userProblem: string, userKey?: string): Promise<unknown> {
  const { default: OpenAI } = await import('openai');
  const client = new OpenAI({ apiKey: groqKey(userKey), baseURL: config.groq.baseUrl });
  const res = await client.chat.completions.create({
    model: config.groq.model,
    temperature: 0.7, // diversity is the point: two DIFFERENT solutions, not two copies
    max_tokens: 8192,
    reasoning_effort: 'low',
    messages: [
      { role: 'system', content: jsonPrompt },
      { role: 'user', content: `<PROBLEM>\n${userProblem}\n</PROBLEM>` },
    ],
  } as never);
  const content = res.choices[0]?.message?.content ?? '{}';
  return JSON.parse(extractJson(content));
}

/** Retry once on JSON parse failure (model sometimes emits slightly malformed JSON). */
async function askJsonWithRetry(jsonPrompt: string, userProblem: string, userKey?: string): Promise<unknown> {
  try {
    return await askJson(jsonPrompt, userProblem, userKey);
  } catch {
    return await askJson(jsonPrompt, userProblem, userKey);
  }
}

interface RefCheck { ok: boolean; compiled: boolean; detail?: string; }

/**
 * Run one reference through every statement example, reporting WHY it fails
 * (compile error vs which example it got wrong) so the UI can explain a thin
 * derived pool instead of silently dropping candidates.
 */
async function checkReference(
  source: string,
  language: LanguageKey,
  problem: StoredProblem,
  trusted: TestCase[],
): Promise<RefCheck> {
  const comparator = makeComparator(problem.comparator);
  for (let i = 0; i < trusted.length; i++) {
    const test = trusted[i];
    const { result } = await runAgainstTest(source, language, test, problem.timeLimitSecs * 1000);
    if (result.status === 'compile-error') {
      return { ok: false, compiled: false, detail: `compile error: ${(result.compileMessage ?? result.stderr ?? '').slice(0, 240)}` };
    }
    const verdict = gradeExecution(result, test.expectedOutput, comparator).verdict;
    if (verdict !== 'ACE' && verdict !== 'PE') {
      return {
        ok: false,
        compiled: true,
        detail: `example #${i + 1} → ${verdict} (expected "${test.expectedOutput.trim().slice(0, 40)}", got "${(result.stdout ?? result.stderr ?? '').trim().slice(0, 40)}")`,
      };
    }
  }
  return { ok: true, compiled: true };
}

type Agreement =
  | { status: 'agreed'; agreed: string }
  | { status: 'disagreed'; outA: string; outB: string }
  | { status: 'ref-error' };

/** Run both solvers on one candidate; classify agreement and capture outputs. */
async function probeAgreement(
  input: string,
  codeA: string,
  codeB: string,
  probeId: string,
  problem: StoredProblem,
): Promise<Agreement> {
  const comparator = makeComparator(problem.comparator);
  const limitMs = problem.timeLimitSecs * 1000;
  // runAgainstTest only needs id+input; id keeps the result cache honest per candidate
  const probe = { id: probeId, input };

  const [a, b] = await Promise.all([
    runAgainstTest(codeA, 'python3', probe, limitMs),
    runAgainstTest(codeB, 'python3', probe, limitMs),
  ]);
  if (a.result.status !== 'accepted' || b.result.status !== 'accepted') return { status: 'ref-error' };

  const cmp = comparator.compare(a.result.stdout ?? '', b.result.stdout ?? '');
  if (cmp.verdict === 'ACE' || cmp.verdict === 'PE') return { status: 'agreed', agreed: (a.result.stdout ?? '').trim() };
  return {
    status: 'disagreed',
    outA: (a.result.stdout ?? '').trim().slice(0, 120),
    outB: (b.result.stdout ?? '').trim().slice(0, 120),
  }; // disagreement — the candidate is worthless, but we now record why
}

/**
 * Best-effort signal that the input's raw line/whitespace structure carries
 * meaning (so padding it would change the LOGICAL input and invalidate the
 * reused expected output). We only emit robustness variants when this is false.
 * Deliberately conservative: bail out on any explicit line/raw-string cue.
 */
function inputIsWhitespaceInsensitive(problem: StoredProblem): boolean {
  const f = `${problem.inputFormat} ${problem.description}`.toLowerCase();
  const lineSensitive =
    /until (eof|end of file|end-of-file|empty)|empty line|contains spaces|may contain spaces|a sentence|full line|lines? of text|each line.{0,24}(string|word|text|sentence)/.test(
      f,
    );
  return !lineSensitive;
}

/**
 * Deterministic parser-robustness variants of the ground-truth examples.
 * Only produced when the input model is whitespace-insensitive. Each variant
 * strips trailing whitespace then re-appends a different run of spaces/tabs —
 * never a newline, so no blank line (and therefore no new data token) is ever
 * introduced. Expected output is unchanged. Catches fragile parsers that trip
 * on trailing whitespace. No AI involved.
 */
function robustnessVariants(problem: StoredProblem, trusted: TestCase[]): TestCase[] {
  if (!inputIsWhitespaceInsensitive(problem)) return [];
  const suffixes = ['  ', '\t', ' \t '];
  const out: TestCase[] = [];
  trusted.forEach((t, ti) => {
    const base = t.input.replace(/\s+$/, '');
    suffixes.forEach((sfx, si) => {
      const input = base + sfx;
      if (input === t.input) return; // skip no-op padding
      out.push({
        id: `v${problem.id}${ti}${si}`,
        problemId: problem.id,
        input,
        expectedOutput: t.expectedOutput,
        origin: 'variant',
        category: 'adversarial',
        trust: 'trusted',
        isHidden: false,
      });
    });
  });
  return out;
}

/**
 * Full enrichment run. Never throws — every failure path returns an
 * Enrichment with a human-readable reason so the UI stays honest.
 * The caller is responsible for committing `tests` into the store.
 */
export async function enrichTests(
  problem: StoredProblem,
  trustedTests: TestCase[],
  userKey?: string,
): Promise<{ enrichment: Enrichment; tests: TestCase[] }> {
  if (!groqKey(userKey)) {
    return {
      enrichment: enrichmentSchema.parse({ status: 'unavailable', reason: 'no Groq API key — hidden-test derivation skipped', added: 0 }),
      tests: [],
    };
  }
  try {
    const spec = problemSpecForPrompt(problem);

    // 1. candidate inputs (inputs carry no correctness claim — safe to ask AI)
    const candidates = candidatesSchema.parse(await askJsonWithRetry(CANDIDATES_PROMPT, spec, userKey)).inputs;

    // 2. two independent oracles
    const codeA = codeSchema.parse(await askJsonWithRetry(SOLVER_PROMPTS.optimal, spec, userKey)).code;
    const codeB = codeSchema.parse(await askJsonWithRetry(SOLVER_PROMPTS.simulation, spec, userKey)).code;

    // 3. both must first reproduce the STATEMENT examples — otherwise they
    //    misunderstood the problem and their "agreement" means nothing
    const [refA, refB] = await Promise.all([
      checkReference(codeA, 'python3', problem, trustedTests),
      checkReference(codeB, 'python3', problem, trustedTests),
    ]);
    if (!refA.ok || !refB.ok) {
      return {
        enrichment: enrichmentSchema.parse({
          status: 'failed',
          reason: `cross-check aborted — AI reference solution(s) did not reproduce the statement examples (A=${refA.ok} B=${refB.ok})`,
          added: 0,
          diagnostics: {
            candidates: 0,
            agreed: 0,
            disagreed: 0,
            refErrors: 0,
            refA: { compiled: refA.compiled, passedExamples: refA.ok, detail: refA.detail },
            refB: { compiled: refB.compiled, passedExamples: refB.ok, detail: refB.detail },
            samples: [],
          },
        }),
        // derived tests are worthless here, but the free robustness variants still stand
        tests: robustnessVariants(problem, trustedTests),
      };
    }

    // 4. keep only candidates where both approaches agree through the real judge.
    //    Process in concurrent batches (each candidate = 2 python runs) to keep
    //    wall-clock reasonable while widening the pool well past the examples.
    const derived: TestCase[] = [];
    const CAP = 20;
    const BATCH = 5;
    let agreedCount = 0;
    let disagreedCount = 0;
    let refErrorCount = 0;
    const samples: { input: string; outA: string; outB: string }[] = [];
    const fresh = candidates.filter((c) => !trustedTests.some((t) => t.input.trim() === c.trim()));
    for (let start = 0; start < fresh.length && derived.length < CAP; start += BATCH) {
      const batch = fresh.slice(start, start + BATCH);
      const results = await Promise.all(
        batch.map((input, bi) =>
          probeAgreement(input, codeA, codeB, `derive-probe-${problem.id}-${start + bi}`, problem).then((r) => ({ input, r })),
        ),
      );
      for (const { input, r } of results) {
        if (r.status === 'agreed') {
          agreedCount++;
          if (derived.length < CAP) {
            derived.push({
              id: `d${Date.now().toString(36)}${derived.length}`,
              problemId: problem.id,
              input,
              expectedOutput: r.agreed,
              origin: 'oracle',
              category: 'edge',
              trust: 'trusted',
              isHidden: true,
            });
          }
        } else if (r.status === 'disagreed') {
          disagreedCount++;
          if (samples.length < 3) samples.push({ input: input.slice(0, 120), outA: r.outA, outB: r.outB });
        } else {
          refErrorCount++;
        }
      }
    }

    const diagnostics = {
      candidates: fresh.length,
      agreed: agreedCount,
      disagreed: disagreedCount,
      refErrors: refErrorCount,
      refA: { compiled: true, passedExamples: true },
      refB: { compiled: true, passedExamples: true },
      samples,
    };

    // 5. always append the free, AI-independent robustness variants
    const variants = robustnessVariants(problem, trustedTests);

    return {
      enrichment: enrichmentSchema.parse({
        status: 'done',
        reason:
          derived.length === 0
            ? `no candidate survived cross-validation (${disagreedCount} disagreements, ${refErrorCount} reference errors)`
            : undefined,
        added: derived.length,
        diagnostics,
      }),
      tests: [...derived, ...variants],
    };
  } catch (err) {
    return {
      enrichment: enrichmentSchema.parse({ status: 'failed', reason: (err as Error).message.slice(0, 300), added: 0 }),
      tests: [],
    };
  }
}
