import 'dotenv/config';
import { LANGUAGE_KEYS } from '@codeprep/shared';

// Languages to hide from the picker / reject on submit (comma-separated).
// Local Docker Desktop cannot sandbox the JVM (isolate has no working cgroup
// mode here), so set DISABLED_LANGUAGES=java in apps/api/.env. Leave unset on
// the Linux prod host, where cgroups work and Java runs fine.
const disabled = new Set(
  (process.env.DISABLED_LANGUAGES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
);

export const config = {
  port: Number(process.env.PORT ?? 4000),
  // Empty = pure in-memory mode (dev fallback). Local compose: see docker-compose.yml.
  databaseUrl: process.env.DATABASE_URL ?? '',
  executor: (process.env.EXECUTOR ?? 'mock') as 'mock' | 'judge0',
  disabledLanguages: [...disabled],
  availableLanguages: LANGUAGE_KEYS.filter((k) => !disabled.has(k)),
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
    // Hard per-request ceiling. The OpenAI SDK defaults to 10 MINUTES with 2
    // retries — a stalled Groq call would hang the whole generate request long
    // after the browser gives up (120s). Fail fast instead so the route can
    // fall back to the deterministic parser. Comfortably under the web timeout.
    timeoutMs: Number(process.env.GROQ_TIMEOUT_MS ?? 45_000),
    // Reference-solver thinking budget for hidden-test derivation. Groq's FREE
    // tier caps gpt-oss-120b at 8K TPM and 'high' blows past it (413), so the
    // default is 'low'. Server owners with paid user keys can set
    // ENRICH_REASONING_EFFORT=high for better references on hard problems.
    enrichEffort: process.env.ENRICH_REASONING_EFFORT === 'high' ? ('high' as const) : ('low' as const),
  },
  feedback: {
    // Feedback & support submissions always persist; they are ALSO emailed to
    // `to` when SMTP creds exist (Gmail app password on prod). No creds =
    // dev mode: entries log to the console and stay in the DB, never lost.
    to: process.env.FEEDBACK_TO ?? 'sinchan121617@gmail.com',
    smtp: {
      host: process.env.SMTP_HOST ?? '',
      port: Number(process.env.SMTP_PORT ?? 465),
      user: process.env.SMTP_USER ?? '',
      // Gmail displays app passwords in 4-char groups ("abcd efgh ijkl mnop");
      // SMTP requires them concatenated. Strip any spaces so either form works.
      pass: (process.env.SMTP_PASS ?? '').replace(/ /g, ''),
    },
  },
};

/** Effective key for a request: user-supplied first, env fallback second. */
export function groqKey(userKey?: string): string {
  return (userKey ?? '').trim() || config.groq.apiKey;
}
