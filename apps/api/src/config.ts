import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  executor: (process.env.EXECUTOR ?? 'mock') as 'mock' | 'judge0',
  judge0: {
    baseUrl: process.env.JUDGE0_BASE_URL ?? 'https://judge0.com',
    apiKey: process.env.JUDGE0_API_KEY ?? '',
  },
  groq: {
    // Groq is OpenAI-compatible; keys are supplied PER-USER from the app.
    // The env key below is only an optional server-wide fallback.
    baseUrl: process.env.GROQ_BASE_URL ?? 'https://api.groq.com/openai/v1',
    apiKey: process.env.GROQ_API_KEY ?? '',
    model: process.env.GROQ_MODEL ?? 'openai/gpt-oss-120b',
    visionModel: process.env.GROQ_VISION_MODEL ?? 'qwen/qwen3.8-27b',
  },
};

/** Effective key for a request: user-supplied first, env fallback second. */
export function groqKey(userKey?: string): string {
  return (userKey ?? '').trim() || config.groq.apiKey;
}
