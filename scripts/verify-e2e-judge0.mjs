// One-off E2E check: submit the reference Beetle solution through the CodePrep API.
import { readFileSync } from 'node:fs';

const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4000';
const sourceCode = readFileSync(new URL('../scripts/beetle_solution.py', import.meta.url), 'utf8');
// Resolves the curated problem live so the check works against any boot state.
const list = await (await fetch(`${BASE}/api/problems`)).json();
const problemId =
  list.problems.find((p) => p.id === 'beetle-and-honey')?.id ?? list.problems[0]?.id;
if (!problemId) throw new Error('No problems seeded on the API at ' + BASE);
const res = await fetch(`${BASE}/api/submissions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    problemId,
    language: 'python3',
    sourceCode,
    mode: 'submit',
    style: 'stdin',
  }),
});
console.log(JSON.stringify(await res.json(), null, 2));
