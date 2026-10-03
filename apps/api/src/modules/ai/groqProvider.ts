import { structuredProblemSchema, type StructuredProblem } from '@codeprep/shared';
import { config, groqKey } from '../../config.js';

/**
 * Groq-backed extractor (OpenAI-compatible API). Two entry points:
 *  - extractFromText: messy statement -> structured JSON (strict schema)
 *  - extractFromImages: N screenshots -> vision -> same structured JSON
 * The prompt NEVER asks for generated expected outputs — inputs only, ever.
 *
 * Keys are per-user: the app sends the visitor's own Groq key with each
 * request (config.groq.apiKey env is only a server-wide fallback).
 */

/**
 * GPT-OSS is a reasoning model — Groq's JSON mode conflicts with thinking
 * tokens. Instead we instruct JSON in the prompt and robustly extract it.
 */
export function extractJson(text: string): string {
  // strip markdown code fences if present
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = (fenced?.[1] ?? text).trim();
  // find the outermost JSON object or array using brace counting
  const first = candidate.search(/[\[{]/);
  if (first === -1) return candidate;
  const open = candidate[first];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = first; i < candidate.length; i++) {
    const ch = candidate[i];
    if (escape) { escape = false; continue; }
    if (ch === '\\' && inString) { escape = true; continue; }
    if (ch === '"' && !escape) { inString = !inString; continue; }
    if (inString) continue;
    if (ch === open) depth++;
    else if (ch === close) depth--;
    if (depth === 0) return candidate.slice(first, i + 1);
  }
  // fallback: last occurrence
  const last = candidate.lastIndexOf(close);
  if (last > first) return candidate.slice(first, last + 1);
  return candidate;
}

export class NoKeyError extends Error {
  code = 'API_KEY_REQUIRED';
  constructor() {
    super('A Groq API key is required for this operation. Create a free key at https://console.groq.com/keys');
  }
}

export class BadKeyError extends Error {
  code = 'INVALID_API_KEY';
  constructor() {
    super('Your Groq API key was rejected (401). Check the key and try again — create a new one at https://console.groq.com/keys');
  }
}

const SYSTEM_PROMPT = `You are a competitive-programming problem parser.
Extract the problem into EXACTLY this JSON shape:
{
  "title": string,
  "description": string,          // full problem statement text, keep numbering/rules intact
  "inputFormat": string,          // the "Input" section verbatim-ish
  "outputFormat": string,         // the "Output" section verbatim-ish
  "constraints": string[],        // one entry per constraint line
  "difficulty": string | null,
  "timeLimitSecs": number,        // default 1 if not stated
  "examples": [{ "input": string, "output": string, "explanation": string | null }]
}
Rules:
- Do NOT invent information that is not present.
- Do NOT generate new test cases or expected outputs.
- examples[].input must be the exact sample input text (newlines as \\n).
- Return JSON only.`;

async function groqComplete(messages: unknown[], userKey?: string, vision = false): Promise<string> {
  const apiKey = groqKey(userKey);
  if (!apiKey) throw new NoKeyError();
  // lazy import so the app boots without the package configured
  const { default: OpenAI } = await import('openai');
  const client = new OpenAI({ apiKey, baseURL: config.groq.baseUrl });
  try {
    const res = await client.chat.completions.create({
      model: vision ? config.groq.visionModel : config.groq.model,
      temperature: 0.1, // GPT-OSS recommends >= 0.1
      max_tokens: 8192,
      reasoning_effort: 'low', // minimize thinking, maximize output
      messages: messages as never,
    } as never);
    const content = res.choices[0]?.message?.content ?? '{}';
    return extractJson(content);
  } catch (err) {
    if ((err as { status?: number }).status === 401) throw new BadKeyError();
    throw err;
  }
}

function validate(json: string): StructuredProblem {
  const parsed = structuredProblemSchema.safeParse(JSON.parse(json));
  if (!parsed.success) {
    throw new Error(`LLM output failed schema validation: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  return parsed.data;
}

export async function extractFromText(rawStatement: string, userKey?: string): Promise<StructuredProblem> {
  const json = await groqComplete([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `<PROBLEM>\n${rawStatement}\n</PROBLEM>` },
  ], userKey);
  return validate(json);
}

export interface ImagePayload {
  base64: string;
  mimeType: string;
}

export async function extractFromImages(images: ImagePayload[], userKey?: string): Promise<StructuredProblem> {
  const content = [
    {
      type: 'text',
      text: 'These screenshots, in order, contain one competitive-programming problem statement. Merge them into a single structured problem. Return JSON only.',
    },
    ...images.map((img) => ({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType};base64,${img.base64}`, detail: 'high' },
    })),
  ];
  const json = await groqComplete([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content },
  ], userKey, true);
  return validate(json);
}
