const API = 'http://127.0.0.1:4000';
const res = await (await fetch(`${API}/api/problems/3bhz55wpdc/enrich-rebuild`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
})).json();
console.log('triggered:', JSON.stringify(res));
for (let i = 0; i < 12; i++) {
  await new Promise((r) => setTimeout(r, 30_000));
  const p = await (await fetch(`${API}/api/problems/3bhz55wpdc`)).json();
  const en = p.problem.enrichment || {};
  const derived = p.testCases.filter((t) => t.origin === 'oracle').length;
  console.log(`poll ${i + 1}: status=${en.status} derived=${derived} reason=${(en.reason ?? '').slice(0, 140)}`);
  if (en.status === 'done' || en.status === 'failed') {
    if (en.diagnostics) console.log('diag:', JSON.stringify(en.diagnostics).slice(0, 600));
    break;
  }
}
