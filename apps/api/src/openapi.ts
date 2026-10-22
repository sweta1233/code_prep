/**
 * Hand-maintained OpenAPI 3 spec for the CodePrep public API.
 *
 * Every /api/<path> endpoint is mirrored under /api/v1/<path> and requires a
 * Bearer API key there; the open paths stay keyless because the web app calls
 * them directly. The spec is generated for BOTH surfaces from one definition
 * table so the two can never drift apart.
 *
 * Served at /api/openapi.json; browsable at /api/docs (Scalar).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const json = (schema: any) => ({ 'application/json': { schema } });

const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
const notFound = { description: 'Resource not found' };

// one definition per logical operation; paths get /api and /api/v1 variants
const operations: Record<string, any> = {
  '/health': {
    get: {
      tags: ['Meta'],
      summary: 'Service status, executor and enabled languages',
      responses: {
        200: {
          content: json({
            type: 'object',
            example: { ok: true, executor: 'judge0', ai: 'groq (user keys)', languages: ['cpp17', 'python3', 'java'] },
          }),
        },
      },
    },
  },
  '/problems': {
    get: {
      tags: ['Problems'],
      summary: 'List all problems',
      responses: {
        200: {
          content: json({
            type: 'object',
            properties: {
              problems: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    title: { type: 'string' },
                    difficulty: { type: 'string' },
                    source: { type: 'string' },
                    createdAt: { type: 'string' },
                  },
                },
              },
            },
          }),
        },
      },
    },
  },
  '/problems/generate': {
    post: {
      tags: ['Problems'],
      summary: 'Create a problem workspace from a pasted statement (deterministic parser first, AI fallback)',
      requestBody: {
        required: true,
        content: json({
          type: 'object',
          required: ['rawStatement'],
          properties: {
            rawStatement: { type: 'string', description: 'Full problem statement text' },
            groqApiKey: { type: 'string', description: 'Optional Groq key for AI parsing/enrichment' },
            referenceSolution: { type: 'string', description: 'Optional oracle used to mint hidden tests with no AI' },
            referenceLanguage: { type: 'string', enum: ['cpp17', 'python3', 'java'] },
          },
        }),
      },
      responses: {
        200: { content: json({ type: 'object', example: { ok: true, problemId: 'p_abc123', parser: 'rule-based' } }) },
        422: { description: 'Layout unparseable without a Groq key' },
      },
    },
  },
  '/problems/{id}': {
    get: {
      tags: ['Problems'],
      summary: 'Full problem workspace: statement, examples, visible tests, templates',
      parameters: [idParam],
      responses: { 200: { content: json({ type: 'object' }) }, 404: notFound },
    },
  },
  '/submissions': {
    post: {
      tags: ['Judging'],
      summary: 'Run or submit code against the trusted test pool (Judge0 sandbox)',
      requestBody: {
        required: true,
        content: json({
          type: 'object',
          required: ['problemId', 'language', 'sourceCode'],
          properties: {
            problemId: { type: 'string' },
            language: { type: 'string', enum: ['cpp17', 'python3', 'java'] },
            sourceCode: { type: 'string' },
            mode: { type: 'string', enum: ['run', 'submit'], description: 'run = examples only (fast feedback); submit = full hidden pool + crash probes' },
            style: { type: 'string', enum: ['stdin', 'function'], description: 'function mode injects solve() into the validated driver' },
          },
        }),
      },
      responses: {
        200: {
          content: json({
            type: 'object',
            example: {
              submissionId: 'cxa3tzx6h9og',
              verdict: 'ACE',
              passed: 2,
              total: 2,
              timeMs: 18,
              memoryKb: 8752,
              timeBeats: 87.5,
              memoryBeats: 64.1,
              peerCount: 12,
              mock: false,
              results: [{ testNo: 1, verdict: 'ACE', input: '3\\n...', expected: '4.05', actual: '4.05', timeMs: 18, memoryKb: 8752, visible: true }],
              probes: { ran: 10, survived: 10, failed: 0, downgraded: false },
            },
          }),
        },
        404: notFound,
        422: { description: 'No trusted tests yet / language disabled / driver not validated' },
      },
    },
  },
  '/stats': {
    get: {
      tags: ['Meta'],
      summary: 'Live visitors + all-time unique systems',
      responses: { 200: { content: json({ type: 'object', example: { live: 3, total: 42 } }) } },
    },
  },
  '/stats/ping': {
    post: {
      tags: ['Meta'],
      summary: 'Visitor heartbeat (registers the device, refreshes presence)',
      requestBody: {
        required: true,
        content: json({
          type: 'object',
          required: ['visitorId'],
          properties: { visitorId: { type: 'string', format: 'uuid', description: 'Stable per-browser UUID (localStorage)' } },
        }),
      },
      responses: { 200: { content: json({ type: 'object', example: { live: 3, total: 42 } }) } },
    },
  },
  '/feedback': {
    post: {
      tags: ['Meta'],
      summary: 'Submit feedback or support request (optional screenshots as data URLs)',
      requestBody: {
        required: true,
        content: json({
          type: 'object',
          required: ['kind', 'message'],
          properties: {
            kind: { type: 'string', enum: ['feedback', 'support'] },
            message: { type: 'string', maxLength: 4000 },
            email: { type: 'string' },
            page: { type: 'string' },
            images: { type: 'array', maxItems: 4, items: { type: 'string', description: 'data:image/png;base64,... URL' } },
          },
        }),
      },
      responses: { 200: { content: json({ type: 'object', example: { ok: true, mailed: true, images: 0 } }) } },
    },
  },
};

// keyless web-app surface + Bearer-keyed integration surface
const paths: Record<string, any> = {};
for (const [path, def] of Object.entries(operations)) {
  paths[`/api${path}`] = def;
  const keyed = JSON.parse(JSON.stringify(def));
  for (const op of Object.values(keyed)) (op as any).security = [{ bearerAuth: [] }];
  paths[`/api/v1${path}`] = keyed;
}

// key management — lives only under /api, never mirrored into the keyed v1 surface
paths['/api/keys/self-serve'] = {
  post: {
    tags: ['Keys'],
    summary: 'Create a free API key (developer portal — no signup, shown once)',
    description: 'Rate limited to 5 requests/hour/IP. The returned key carries a daily request quota; exceeded quota answers 429 on /api/v1/*.',
    requestBody: {
      required: true,
      content: json({
        type: 'object',
        required: ['email', 'appName'],
        properties: {
          email: { type: 'string', format: 'email' },
          appName: { type: 'string', minLength: 2, maxLength: 60 },
        },
      }),
    },
    responses: {
      200: { content: json({ type: 'object', example: { ok: true, id: 'key_ab12cd34', apiKey: 'cpk_xxx…', dailyLimit: 100, note: 'Shown only once.' } }) },
      400: { description: 'Invalid payload' },
      429: { description: 'Portal rate limit exceeded' },
    },
  },
};

export const openapiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'CodePrep API',
    version: '1.0.0',
    description:
      'AI-powered competitive-programming judge as a cloud service: turn a problem statement into a full workspace, then execute and judge code in a sandboxed Judge0 runner.\n\n' +
      '**Auth:** the `/api/v1/*` surface requires `Authorization: Bearer <apiKey>`. Get a free key in 10 seconds at [codeprep-gules.vercel.app/developers](https://codeprep-gules.vercel.app/developers) (or `POST /api/keys/self-serve`). ' +
      'The `/api/*` surface is keyless and powers the web app.\n\n' +
      '**Limits:** 30 requests/min/IP; free keys are capped at 100 requests/day (429 beyond, `x-key-requests-remaining` header tracks it). Max code submission follows Judge0 256 MB memory / per-problem time limits.',
  },
  servers: [{ url: '/', description: 'This server' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'cpk_ key' },
    },
  },
  tags: [
    { name: 'Meta', description: 'Health, stats, feedback' },
    { name: 'Problems', description: 'Generate and fetch problem workspaces' },
    { name: 'Judging', description: 'Execute and judge submissions' },
    { name: 'Keys', description: 'API key self-service' },
  ],
  paths,
};
