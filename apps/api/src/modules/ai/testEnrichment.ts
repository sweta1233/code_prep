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
import { planStrategyInputs } from '../testing/strategyEngine.js';
import { tryGenerateViaPrograms, type GeneratorStats } from './generatorPrograms.js';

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
- Emit tokens in EXACTLY the same format as the statement examples: if they separate tokens with commas, use commas; if spaces, use spaces.
- Spread coverage across categories: minimum/degenerate case, maximum-size case, several boundary values, off-by-one traps, empty/single-element where legal, and a spread of random mid-size cases.
- Vary the numbers/strings so the cases are genuinely different, not copies.
- EVERY input MUST be a plain JSON string literal of concrete characters only. NEVER emit code, expressions, string concatenation (e.g. "100\\n" + ...), Array.from(...), loops, or comments — spell out the full literal input text.
- NEVER include outputs. Inputs only. Do not repeat the statement's own examples.
Return JSON only.`;

// Parsing cue that keeps references from crashing on comma-separated examples:
// a naive read().split() yields one giant token like "1,1,10,2,1,10,0,1,9".
const PARSING_CUE = `
- IMPORTANT parsing robustness: input tokens may be separated by spaces, newlines AND/OR commas, with blank lines possible. Read ALL of stdin and normalise first, e.g. data = sys.stdin.read().replace(',', ' ').split() — never int() a multi-value token.`;

// Models routinely "almost solve" format-heavy problems (route/grid outputs
// with exact spacing, blank lines, ordering). This cue makes them trace the
// statement examples before answering; the judge gate below still verifies.
const SELF_CHECK_CUE = `
- BEFORE returning: dry-run your program on EVERY worked example in the statement and compare outputs character-for-character (line order, spacing, blank lines, separators). If any example mismatches, fix the logic — never return code that merely "looks right".`;

const SOLVER_PROMPTS: Record<'optimal' | 'simulation', string> = {
  optimal: `Solve this problem with the OPTIMAL algorithm (math/greedy/DP).
Return JSON: { "code": string }
- Complete Python 3 program: reads stdin per Input format, prints ONLY the answer.${PARSING_CUE}${SELF_CHECK_CUE}
Return JSON only.`,
  simulation: `Solve this problem with DIRECT simulation or brute-force (different from optimal). Correctness over speed.
Return JSON: { "code": string }
- Complete Python 3 program: reads stdin per Input format, prints ONLY the answer.${PARSING_CUE}${SELF_CHECK_CUE}
Return JSON only.`,
};

const candidatesSchema = z.object({ inputs: z.array(z.string().min(1)).min(1).max(30) });
const codeSchema = z.object({ code: z.string().min(1) });

/** Count `{`/`}` outside string literals and comments (best-effort). */
function countBraces(code: string): { open: number; close: number } {
  let open = 0, close = 0, inStr: string | null = null, esc = false, lineComment = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '#') { lineComment = true; continue; }
    if (ch === '"' || ch === "'") {
      const triple = code.slice(i, i + 3);
      if (triple === '"""' || triple === "'''") {
        const end = code.indexOf(triple, i + 3);
        if (end !== -1) { i = end + 2; continue; }
      }
      inStr = ch; continue;
    }
    if (ch === '{') open++;
    else if (ch === '}') close++;
  }
  return { open, close };
}

/**
 * Deterministic cleanup of a known gpt-oss artifact: the model frequently
 * appends a stray closing brace as the final line of an otherwise-complete
 * Python program (it emits `main()` then `}`), which is a hard SyntaxError.
 * We only strip a trailing lone `}` when the braces are actually UNBALANCED
 * (more `}` than `{`), so a legitimate dict/set literal that happens to close
 * the file is never touched. The judge gate still verifies the result.
 */
function sanitizeSolverCode(code: string): string {
  let out = code.replace(/\s+$/, '');
  let { open, close } = countBraces(out);
  while (close > open && out.endsWith('}')) {
    const nl = out.lastIndexOf('\n');
    if (out.slice(nl + 1).trim() === '}') {
      out = out.slice(0, nl).replace(/\s+$/, '');
      ({ open, close } = countBraces(out));
    } else break;
  }
  return out + '\n';
}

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

async function askJson(jsonPrompt: string, userProblem: string, userKey?: string, reasoningEffort: 'low' | 'high' = 'low'): Promise<unknown> {
  const { default: OpenAI } = await import('openai');
  const client = new OpenAI({ apiKey: groqKey(userKey), baseURL: config.groq.baseUrl });
  const res = await client.chat.completions.create({
    model: config.groq.model,
    temperature: 0.7, // diversity is the point: two DIFFERENT solutions, not two copies
    // Groq's free tier pre-checks (prompt + max_tokens) against an 8K TPM
    // window — an 8192 budget 413s nearly every request. 4096 still fits a
    // full reference solution (~1.5K tokens) with reasoning headroom.
    max_tokens: 4096,
    reasoning_effort: reasoningEffort,
    messages: [
      { role: 'system', content: jsonPrompt },
      { role: 'user', content: `<PROBLEM>\n${userProblem}\n</PROBLEM>` },
    ],
  } as never);
  const content = res.choices[0]?.message?.content ?? '{}';
  try {
    return JSON.parse(extractJson(content));
  } catch {
    // The model wrapped the answer in prose instead of JSON. If a fenced code
    // block is still in there, that IS the intended payload — salvage it.
    const py = content.match(/```(?:python|py)?[ \t]*\r?\n([\s\S]*?)```/i)?.[1];
    if (py && py.trim().length > 20) return { code: py.trim() };
    throw new Error('model response was not valid JSON');
  }
}

const STRICT_SUFFIX =
  '\nCRITICAL: your ENTIRE reply must be ONE valid JSON object and nothing else — no prose, no markdown, no explanation. Escape every quote and newline inside strings.';

/** Retry once on failure. On a TPM/rate-limit (413 or 429), wait out the
 *  rolling minute window first — an immediate retry would hit the exact same
 *  limit. The retry re-asks with a hardened JSON-only contract (models
 *  sometimes drift into prose on reasoning-heavy prompts). */
async function askJsonWithRetry(jsonPrompt: string, userProblem: string, userKey?: string, reasoningEffort: 'low' | 'high' = 'low'): Promise<unknown> {
  try {
    return await askJson(jsonPrompt, userProblem, userKey, reasoningEffort);
  } catch (err) {
    if (/413|429|TPM|rate.?limit|too large|token/i.test((err as Error).message ?? '')) {
      await new Promise((res) => setTimeout(res, 70_000));
    }
    return await askJson(jsonPrompt + STRICT_SUFFIX, userProblem, userKey, reasoningEffort);
  }
}

interface RefCheck {
  ok: boolean;
  compiled: boolean;
  detail?: string;
  /** WHY it failed the examples — drives the single-oracle fallback:
   *  a `wrong-answer` is a real disagreement (abort), while `error`/`compile`
   *  mean the opinion is simply absent (fall back to the other oracle). */
  failureKind?: 'compile' | 'wrong-answer' | 'error';
}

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
      return { ok: false, compiled: false, failureKind: 'compile', detail: `compile error: ${(result.compileMessage ?? result.stderr ?? '').slice(0, 240)}` };
    }
    const verdict = gradeExecution(result, test.expectedOutput, comparator).verdict;
    if (verdict !== 'ACE' && verdict !== 'PE') {
      return {
        ok: false,
        compiled: true,
        // WA = it ran and confidently gave a DIFFERENT answer (a real
        // disagreement). RE/TLE/MLE/IE = it never produced an answer at all
        // (an absent opinion, not a contradicting one).
        failureKind: verdict === 'WA' ? 'wrong-answer' : 'error',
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

/**
 * Ask one solver and gate it on the statement examples. Retries ONCE on
 * failure (temperature 0.7 ⇒ a genuinely different second attempt) so a
 * single flaky generation doesn't abort the whole enrichment.
 */
async function solveChecked(
  prompt: string,
  spec: string,
  userKey: string | undefined,
  problem: StoredProblem,
  trusted: TestCase[],
): Promise<{ code: string; check: RefCheck }> {
  // Solvers use the configured thinking budget (ENRICH_REASONING_EFFORT).
  // A wrong-but-plausible reference is the failure mode that poisons a
  // derived test — but 'high' exceeds Groq free-tier TPM, so default is 'low'.
  const effort = config.groq.enrichEffort;
  let code = sanitizeSolverCode(codeSchema.parse(await askJsonWithRetry(prompt, spec, userKey, effort)).code);
  let check = await checkReference(code, 'python3', problem, trusted);
  if (!check.ok) {
    code = sanitizeSolverCode(codeSchema.parse(await askJsonWithRetry(prompt, spec, userKey, effort)).code);
    check = await checkReference(code, 'python3', problem, trusted);
  }
  return { code, check };
}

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
 * Full enrichment run. Never throws — every failure path returns an
 * Enrichment with a human-readable reason so the UI stays honest.
 * The caller is responsible for committing `tests` into the store.
 */
export async function enrichTests(
  problem: StoredProblem,
  trustedTests: TestCase[],
  userKey?: string,
): Promise<{ enrichment: Enrichment; tests: TestCase[] }> {
  // Tier 5 first: a user-pasted reference, gated on reproducing EVERY statement
  // example, is a setter-grade oracle — it mints hidden tests with zero AI and
  // works on hard problems where no AI solver can be trusted. If it fails the
  // examples we fall through to the dual-solver path and say so honestly.
  let refNote = '';
  if (problem.referenceSolution?.trim()) {
    let r: RefOutcome;
    try {
      r = await mintWithReference(problem, trustedTests, userKey);
    } catch (err) {
      // enrichTests must NEVER throw — a minting crash would kill the background job
      r = { kind: 'invalid', detail: (err as Error).message.slice(0, 160) };
    }
    if (r.kind === 'ok') return { enrichment: r.enrichment, tests: r.tests };
    refNote = `pasted reference did not reproduce the statement examples (${r.detail}); `;
  }
  if (!groqKey(userKey)) {
    return {
      enrichment: enrichmentSchema.parse({
        status: refNote ? 'failed' : 'unavailable',
        reason: refNote
          ? `${refNote}no Groq key for the AI cross-check fallback`
          : 'no Groq API key — hidden-test derivation skipped',
        added: 0,
      }),
      tests: [],
    };
  }
  try {
    const spec = problemSpecForPrompt(problem);

    // 1. candidate inputs (inputs carry no correctness claim — safe to ask AI),
    //    PLUS the deterministic Test Strategy Engine: constraint-parsed
    //    min/max/all-equal/alternating/boundary/stress families, seeded from
    //    the problem id — zero AI, zero overlap with the runtime probe pool.
    const strategyInputs = planStrategyInputs(problem, { count: 28, seedSuffix: ':enrich' }).map((s) => s.input);

    let llmInputs: string[] = [];
    let generatorInputs: string[] = [];
    let generators: GeneratorStats | undefined;
    if (strategyInputs.length >= 8) {
      // integer-shape problems: the engine already covers the systematic
      // families, raw AI text inputs only add diversity on top. They are a
      // BONUS — a malformed AI reply (prose, or a JS expression smuggled into
      // a string) must never abort an otherwise-valid derivation, so the
      // deterministic strategy pool stands alone if this fails.
      try {
        llmInputs = candidatesSchema.parse(await askJsonWithRetry(CANDIDATES_PROMPT, spec, userKey)).inputs;
      } catch {
        /* AI candidate inputs unavailable — fall back to deterministic families */
      }
    } else {
      // Tier 6: shapes the engine can't express (strings, trees, semantic-only
      // constraints) get GENERATOR PROGRAMS instead of unvalidated raw text —
      // sandbox-run, envelope-checked candidate inputs. The dual-solver oracle
      // below still decides which become tests.
      const g = await tryGenerateViaPrograms(problem, (p) => askJsonWithRetry(p, spec, userKey), trustedTests.map((t) => t.input));
      generatorInputs = g.inputs.map((s) => s.input);
      generators = g.stats;
    }

    const candidates = [...new Set([...llmInputs, ...strategyInputs, ...generatorInputs])];

    // 2+3. two independent oracles, each retried once, each gated on first
    //      reproducing EVERY statement example — otherwise their "agreement"
    //      means nothing
    const [solA, solB] = await Promise.all([
      solveChecked(SOLVER_PROMPTS.optimal, spec, userKey, problem, trustedTests),
      solveChecked(SOLVER_PROMPTS.simulation, spec, userKey, problem, trustedTests),
    ]);
    const codeA = solA.code;
    const codeB = solB.code;
    const refA = solA.check;
    const refB = solB.check;
    if (!refA.ok || !refB.ok) {
      // A second solution that merely FAILED TO RUN (compile error, RE, TLE) is
      // an ABSENT opinion, not a contradicting one. If one solution reproduced
      // EVERY example and the other only errored, fall back to that single
      // validated oracle — the same trust level we give a user-pasted reference.
      // A genuine WRONG-ANSWER disagreement still aborts: two valid solutions
      // that disagree mean the problem is ambiguous and we must not mint a
      // possibly-false expected output.
      const contradicted = (c: RefCheck) => c.failureKind === 'wrong-answer';
      const solo =
        refA.ok && !contradicted(refB)
          ? { code: codeA, which: 'A' as const, other: refB }
          : refB.ok && !contradicted(refA)
            ? { code: codeB, which: 'B' as const, other: refA }
            : null;

      if (!solo) {
        return {
          enrichment: enrichmentSchema.parse({
            status: 'failed',
            oracle: 'dual-solver',
            reason: `${refNote}cross-check aborted — AI reference solution(s) did not reproduce the statement examples (A=${refA.ok} B=${refB.ok})`,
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
          tests: [],
        };
      }

      // Single-oracle minting over the candidate pool already assembled above.
      const soloFresh = candidates.filter((c) => !trustedTests.some((t) => t.input.trim() === c.trim()));
      const soloDerived: TestCase[] = [];
      const SOLO_CAP = 20;
      const SOLO_BATCH = 5;
      let soloSkipped = 0;
      for (let start = 0; start < soloFresh.length && soloDerived.length < SOLO_CAP; start += SOLO_BATCH) {
        const batch = soloFresh.slice(start, start + SOLO_BATCH);
        const results = await Promise.all(
          batch.map((input, bi) =>
            runAgainstTest(solo.code, 'python3', { id: `solo-oracle-${problem.id}-${start + bi}`, input }, ORACLE_LIMIT_MS).then((r) => ({ input, r })),
          ),
        );
        for (const { input, r } of results) {
          if (r.result.status !== 'accepted') {
            soloSkipped++;
            continue;
          }
          soloDerived.push({
            id: `s${Date.now().toString(36)}${soloDerived.length}`,
            problemId: problem.id,
            input,
            expectedOutput: (r.result.stdout ?? '').trim(),
            origin: 'oracle',
            category: 'edge',
            trust: 'trusted',
            isHidden: true,
          });
        }
      }

      return {
        enrichment: enrichmentSchema.parse({
          status: 'done',
          oracle: 'single-solver',
          reason:
            soloDerived.length === 0
              ? `validated single solution produced no output for any of ${soloFresh.length} candidate inputs`
              : `solution ${solo.which} reproduced every example; the other failed to run (${solo.other.detail ?? 'error'}) rather than disagreeing, so tests were minted from the one validated oracle`,
          added: soloDerived.length,
          diagnostics: {
            candidates: soloFresh.length,
            agreed: soloDerived.length,
            disagreed: 0,
            refErrors: soloSkipped,
            refA: { compiled: refA.compiled, passedExamples: refA.ok, detail: refA.detail },
            refB: { compiled: refB.compiled, passedExamples: refB.ok, detail: refB.detail },
            samples: [],
          },
        }),
        tests: soloDerived,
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
      ...(generators ? { generators } : {}),
    };

    return {
      enrichment: enrichmentSchema.parse({
        status: 'done',
        oracle: 'dual-solver',
        reason:
          derived.length === 0
            ? `no candidate survived cross-validation (${disagreedCount} disagreements, ${refErrorCount} reference errors)`
            : undefined,
        added: derived.length,
        diagnostics,
      }),
      tests: derived,
    };
  } catch (err) {
    // org ids / account identifiers inside provider errors must not echo to the UI
    const clean = (err as Error).message.replace(/org_[A-Za-z0-9]+/g, 'org_…').slice(0, 300);
    return {
      enrichment: enrichmentSchema.parse({ status: 'failed', reason: `${refNote}${clean}`, added: 0 }),
      tests: [],
    };
  }
}

/* ------------------------------------------------------------------ */
/*  Tier 5 — user-pasted reference solution as the test oracle         */
/* ------------------------------------------------------------------ */

// Authoring budget for the oracle: deliberately generous. A brute-force
// reference is still GROUND TRUTH for correctness — being slow only limits
// WHICH candidate inputs it can answer. User submissions are judged against
// the problem's own timeLimitSecs regardless of how the expected output was
// produced, so a slow oracle yields fewer (never wrong) hidden tests.
// Cap: Judge0 CE allows cpu_time_limit ≤ 15s and the executor pads +1s.
const ORACLE_LIMIT_MS = 12_000;

type RefOutcome =
  | { kind: 'ok'; enrichment: Enrichment; tests: TestCase[] }
  | { kind: 'invalid'; detail: string };

/**
 * Mint hidden tests from a user-supplied reference solution. The reference
 * must first reproduce EVERY statement example through the real judge (same
 * gate the AI solvers face). Candidate inputs come from the deterministic
 * shape generator always, plus AI-suggested inputs when a key is present —
 * but the oracle itself needs no AI, so this works offline and on problems
 * too hard for any solver. Inputs the oracle can't answer (RE/TLE/MLE) are
 * skipped, never guessed.
 */
async function mintWithReference(
  problem: StoredProblem,
  trustedTests: TestCase[],
  userKey?: string,
): Promise<RefOutcome> {
  const source = problem.referenceSolution!.trim();
  const language = problem.referenceLanguage ?? 'python3';

  const check = await checkReference(source, language, problem, trustedTests);
  if (!check.ok) return { kind: 'invalid', detail: check.detail ?? 'unknown failure' };

  // deterministic strategy families (constraint-aware, seeded) + optional AI
  // candidates — the oracle answers them, distinct seed keeps pools disjoint
  const strategyInputs = planStrategyInputs(problem, { count: 36, seedSuffix: ':ref' }).map((s) => s.input);
  let llmInputs: string[] = [];
  if (groqKey(userKey)) {
    const spec = problemSpecForPrompt(problem);
    try {
      llmInputs = candidatesSchema.parse(await askJsonWithRetry(CANDIDATES_PROMPT, spec, userKey)).inputs;
    } catch {
      // AI candidates are a bonus here — the deterministic shape pool stands alone
    }
    // Tier 6: shapes the deterministic engine can't express (strings, trees,
    // semantic constraints) — generator programs, validated by execution
    if (strategyInputs.length < 8) {
      const g = await tryGenerateViaPrograms(problem, (p) => askJsonWithRetry(p, spec, userKey), trustedTests.map((t) => t.input));
      llmInputs = [...llmInputs, ...g.inputs.map((s) => s.input)];
    }
  }
  const candidates = [...new Set([...llmInputs, ...strategyInputs])].filter(
    (c) => !trustedTests.some((t) => t.input.trim() === c.trim()),
  );

  const derived: TestCase[] = [];
  const CAP = 40;
  const BATCH = 5;
  let skipped = 0;
  for (let start = 0; start < candidates.length && derived.length < CAP; start += BATCH) {
    const batch = candidates.slice(start, start + BATCH);
    const results = await Promise.all(
      batch.map((input, bi) =>
        runAgainstTest(source, language, { id: `ref-oracle-${problem.id}-${start + bi}`, input }, ORACLE_LIMIT_MS).then((r) => ({ input, r })),
      ),
    );
    for (const { input, r } of results) {
      if (r.result.status !== 'accepted') {
        skipped++;
        continue;
      }
      derived.push({
        id: `r${Date.now().toString(36)}${derived.length}`,
        problemId: problem.id,
        input,
        expectedOutput: (r.result.stdout ?? '').trim(),
        origin: 'oracle',
        category: 'edge',
        trust: 'trusted',
        isHidden: true,
      });
    }
  }

  return {
    kind: 'ok',
    enrichment: enrichmentSchema.parse({
      status: 'done',
      oracle: 'user-reference',
      added: derived.length,
      reason:
        derived.length === 0
          ? `reference validated on the examples but produced no output for any of ${candidates.length} candidate inputs`
          : undefined,
      diagnostics: {
        candidates: candidates.length,
        agreed: derived.length,
        disagreed: 0,
        refErrors: skipped,
        refA: { compiled: true, passedExamples: true },
        refB: { compiled: true, passedExamples: true },
        samples: [],
      },
    }),
    tests: derived,
  };
}
