import { execFileSync } from 'node:child_process';
const cases = [
  { in: '4\nA S L D\nT R W R\nR M S R\nW R R M', out: 'L S S T W\n\nT W\n\nS W\n\nS\n\nS W\n\nL S W\n\nDESTINATION' },
  { in: '5\nA S L W M\nR S L D T\nM R T R M\nT L R M S\nS L S W T', out: 'S S\n\nL L S T T\n\nL L S T W\n\nL S T T\n\nDESTINATION' },
];
const norm = (s) => s.replace(/\r/g, '').replace(/\s+$/, '').split('\n').map((l) => l.replace(/\s+$/, '')).join('\n');
let ok = true;
cases.forEach((c, i) => {
  const got = execFileSync('python', ['scripts/tmp-route-ref.py'], { input: c.in, encoding: 'utf8' });
  const pass = norm(got) === norm(c.out);
  console.log(`example ${i + 1}: ${pass ? 'MATCH' : 'MISMATCH'}`);
  if (!pass) { ok = false; console.log('--- got ---\n' + got + '--- want ---\n' + c.out); }
});
process.exit(ok ? 0 : 1);
