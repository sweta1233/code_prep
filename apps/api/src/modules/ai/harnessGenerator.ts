import { z } from 'zod';
import {
  assembleSource,
  harnessSchema,
  type Harness,
  type LanguageKey,
  type StoredProblem,
  type TestCase,
} from '@codeprep/shared';
import { config, groqKey } from '../../config.js';
import { extractJson } from './groqProvider.js';
import { makeComparator } from '../judging/comparators.js';
import { gradeExecution, runAgainstTest } from '../judging/judge.js';

/**
 * Function-mode harness generation (LeetCode-style).
 *
 * The LLM produces, per language:
 *   - signature  : the exact solve() the user must implement
 *   - template   : full driver program with a <<USER_SOLVE>> marker line
 *   - solveImpl  : a reference implementation of solve()
 *
 * Trust gate: a language's harness is only marked `validated` after
 * assemble(template, solveImpl) passes EVERY trusted test through the real
 * judge. An unvalidated harness is never exposed in the UI — a driver that
 * misreads the input format would mark correct solutions WA.
 */

const HARNESS_PROMPT = `You are a competitive-programming judge-driver generator.

Given a structured problem, produce a LeetCode-style driver program per language that:
1. reads stdin EXACTLY as the input format describes (mind separators like commas),
2. calls the user's solve method with the parsed data,
3. prints the output EXACTLY as the output format requires.

Return JSON exactly:
{
  "cpp17":   { "signature": "...", "template": "...", "solveImpl": "...", "stub": "..." },
  "python3": { "signature": "...", "template": "...", "solveImpl": "...", "stub": "..." },
  "java":    { "signature": "...", "template": "...", "solveImpl": "...", "stub": "..." }
}

Hard rules:
- Each "template" is a COMPLETE runnable program containing a line that is exactly: <<USER_SOLVE>>
  The marker MUST be at column 0 (ZERO indentation, no spaces before it). The user's code
  (solveImpl/stub) provides its own indentation.
- Input may contain BLANK LINES and trailing whitespace — parsing must skip them robustly
  (e.g. read ALL remaining stdin and split on whitespace after replacing separators).

- C++ template structure:
  #include <bits/stdc++.h>\nusing namespace std;\n\nclass Solution {\npublic:\n<<USER_SOLVE>>\n};\n\nint main() { ... parse input ... Solution sol; sol.solve(...); ... print result ... }
  IMPORTANT: do NOT use M_PI (not standard on Windows). Use: const double PI = acos(-1.0);

- Python template structure:
  import sys

class Solution:
<<USER_SOLVE>>

def main(): ... parse input ... sol = Solution(); result = sol.solve(...); ... print result
main()
  NOTE: <<USER_SOLVE>> is at column 0. The solve method inside it must have 4-space indent.

- Java template structure:
  import java.util.*;
import java.io.*;

class Solution {
<<USER_SOLVE>>
}

public class Main {
  public static void main(String[] args) { ... parse input ... Solution sol = new Solution(); sol.solve(...); ... print result ... }
}
  NOTE: <<USER_SOLVE>> is at column 0. The solve method inside it must have 4-space indent.

- "solveImpl" is a correct, complete method implementation matching the signature (goes inside the class).
- "stub" is what the USER sees in the editor. Format it like LeetCode:
  C++: "    type solve(params) {\n        \n    }"
  Python: "    def solve(self, params):\n        pass"
  Java: "    public type solve(params) {\n        \n    }"
  Just the method signature with empty body. NO comments, NO class wrapper (that is in the template).
- "signature" is a one-liner showing the method the user must implement.
- Verify your driver against the worked examples mentally: assembling template+solveImpl must print the exact example outputs.
- Do not add prompts or extra output. Print nothing besides the required answer.
Return JSON only.`;

const langHarnessSchema = z.object({
  signature: z.string().min(1),
  template: z.string().min(1),
  solveImpl: z.string().min(1),
  stub: z.string().default(''),
});

const harnessGenSchema = z.object({
  cpp17: langHarnessSchema,
  python3: langHarnessSchema,
  java: langHarnessSchema,
});

function problemSpecForPrompt(p: StoredProblem) {
  return JSON.stringify({
    title: p.title,
    description: p.description,
    inputFormat: p.inputFormat,
    outputFormat: p.outputFormat,
    constraints: p.constraints,
    examples: p.examples.map((e) => ({ input: e.input, output: e.output })),
  });
}

async function askHarness(problem: StoredProblem, userKey?: string): Promise<z.infer<typeof harnessGenSchema>> {
  const { default: OpenAI } = await import('openai');
  const client = new OpenAI({ apiKey: groqKey(userKey), baseURL: config.groq.baseUrl });
  const res = await client.chat.completions.create({
    model: config.groq.model,
    temperature: 0.1, // near-deterministic; GPT-OSS doesn't accept 0
    max_tokens: 16384, // harness JSON is large (3 langs x full code) + reasoning overhead
    reasoning_effort: 'medium', // enough thinking for correct algorithms, still leaves output room
    messages: [
      { role: 'system', content: HARNESS_PROMPT },
      { role: 'user', content: `<PROBLEM>\n${problemSpecForPrompt(problem)}\n</PROBLEM>` },
    ],
  } as never);
  const raw = res.choices[0]?.message?.content ?? '{}';
  console.log(`[harness-debug] model output length=${raw.length} finish=${res.choices[0]?.finish_reason}`);
  console.log(`[harness-debug] first 200: ${raw.slice(0, 200)}`);
  console.log(`[harness-debug] last 100: ${raw.slice(-100)}`);
  return harnessGenSchema.parse(JSON.parse(extractJson(raw)));
}

/** Run assembled reference solution against every trusted test. True = all ACE. */
export async function validateHarnessLanguage(
  language: LanguageKey,
  template: string,
  solveImpl: string,
  problem: StoredProblem,
  tests: TestCase[],
): Promise<boolean> {
  const assembled = assembleSource(template, solveImpl);
  const comparator = makeComparator(problem.comparator);
  const trusted = tests.filter((t) => t.trust === 'trusted');
  if (trusted.length === 0) return false;

  for (const test of trusted) {
    const { result } = await runAgainstTest(assembled, language, test, problem.timeLimitSecs * 1000);
    const verdict = gradeExecution(result, test.expectedOutput, comparator).verdict;
    if (verdict !== 'ACE') {
      console.log(`[harness-validate] ${language} FAILED on ${test.id}: verdict=${verdict} compile=${result.compileMessage?.slice(0,200)} stdout=${result.stdout?.slice(0,100)} stderr=${result.stderr?.slice(0,100)} expected=${test.expectedOutput.slice(0,50)}`);
      return false;
    }
  }
  return true;
}

/**
 * Full pipeline: AI generates harnesses, each language is validated against
 * the examples through the real judge. Never throws — failures degrade to
 * stdin-only mode with a human-readable reason.
 */
export async function buildHarness(
  problem: StoredProblem,
  tests: TestCase[],
  raw: z.infer<typeof harnessGenSchema>,
): Promise<Harness> {
  const languages: Harness['languages'] = {};
  for (const lang of ['cpp17', 'python3', 'java'] as LanguageKey[]) {
    const h = raw[lang];
    let validated = false;
    try {
      validated = await validateHarnessLanguage(lang, h.template, h.solveImpl, problem, tests);
    } catch {
      validated = false;
    }
    languages[lang] = { signature: h.signature, template: h.template, stub: h.stub, solveImpl: h.solveImpl, validated };
  }
  const anyValidated = Object.values(languages).some((l) => l.validated);
  return harnessSchema.parse({
    status: anyValidated ? 'ready' : 'failed',
    reason: anyValidated ? undefined : 'generated drivers did not pass the worked examples',
    languages,
  });
}

export async function generateHarness(
  problem: StoredProblem,
  tests: TestCase[],
  userKey?: string,
): Promise<Harness> {
  if (!groqKey(userKey)) {
    return harnessSchema.parse({
      status: 'unavailable',
      reason: 'no Groq API key provided — add one to unlock solve() mode',
      languages: {},
    });
  }
  try {
    const raw = await askHarness(problem, userKey);
    return await buildHarness(problem, tests, raw);
  } catch (err) {
    return harnessSchema.parse({
      status: 'failed',
      reason: (err as Error).message.slice(0, 300),
      languages: {},
    });
  }
}
