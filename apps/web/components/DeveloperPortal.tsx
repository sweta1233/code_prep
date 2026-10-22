'use client';

import { useState } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import toast from 'react-hot-toast';
import { API_URL, ApiError, requestSelfServeKey, type SelfServeKeyResponse } from '@/lib/api';

const V1_BASE = `${API_URL}/api/v1`;

/** Copy button with clipboard + legacy fallback (http contexts). */
function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="rounded-lg border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-white/10"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const ta = document.createElement('textarea');
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        setDone(true);
        toast.success('Copied to clipboard');
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? 'Copied ✓' : label}
    </button>
  );
}

const STEPS = [
  { n: '1', title: 'Create a workspace', body: 'POST a raw problem statement — we parse it, build examples and mint hidden tests by dual-solver cross-validation.' },
  { n: '2', title: 'Poll until ready', body: 'GET the problem id; test enrichment and the function-mode harness finish in the background.' },
  { n: '3', title: 'Judge code', body: 'POST a submission — real Judge0 sandbox, LeetCode-style verdicts, crash probes and percentiles in one response.' },
];

export default function DeveloperPortal() {
  const [email, setEmail] = useState('');
  const [appName, setAppName] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SelfServeKeyResponse | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const res = await requestSelfServeKey(email, appName);
      setResult(res);
      toast.success('API key created');
    } catch (err) {
      const e2 = err as ApiError;
      if (e2.status === 429) toast.error('Too many requests — try again in an hour.');
      else toast.error(e2.message || 'Something went wrong — please try again.');
    } finally {
      setBusy(false);
    }
  }

  const snippet = [
    `# .env`,
    `CODEPREP_API_KEY=${result?.apiKey ?? 'cpk_your_key_here'}`,
    ``,
    `# judge a submission`,
    `curl -X POST ${V1_BASE}/submissions \\`,
    `  -H "Authorization: Bearer $CODEPREP_API_KEY" \\`,
    `  -H "content-type: application/json" \\`,
    `  -d '{"problemId":"beetle-and-honey","language":"python3","sourceCode":"import sys;print(sum(map(int,sys.stdin.read().split())))","mode":"submit","style":"stdin"}'`,
  ].join('\n');

  return (
    <main className="relative min-h-screen overflow-hidden bg-[#070b1a] text-slate-100">
      {/* aurora backdrop, same language as the landing page */}
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute -top-32 left-1/4 h-96 w-96 rounded-full bg-indigo-600/25 blur-[120px]" />
        <div className="absolute top-1/3 -right-24 h-80 w-80 rounded-full bg-fuchsia-600/20 blur-[110px]" />
        <div className="absolute -bottom-24 left-10 h-80 w-80 rounded-full bg-emerald-500/15 blur-[110px]" />
      </div>

      <div className="relative mx-auto max-w-3xl px-5 py-10 sm:py-14">
        <Link href="/" className="inline-flex items-center py-1.5 text-sm text-slate-400 transition hover:text-slate-200">
          ← back to CodePrep
        </Link>

        <motion.header
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mt-5"
        >
          <h1 className="text-3xl font-black tracking-tight sm:text-4xl">
            <span className="gradient-text">CodePrep API</span>
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-300 sm:text-base">
            The full judge as a cloud service — problem parsing, hidden tests, sandboxed execution,
            verdicts and percentiles behind one Bearer key. Create a key, drop it in your{' '}
            <code className="rounded bg-white/10 px-1.5 py-0.5 text-[0.85em]">.env</code>, ship.
          </p>
          <div className="mt-4 flex flex-wrap gap-3 text-xs text-slate-400">
            <span className="glass rounded-full px-3 py-1.5">🔑 free tier · 100 req/day</span>
            <span className="glass rounded-full px-3 py-1.5">🖥 cpp17 · python3 · java</span>
            <a
              className="glass rounded-full px-3 py-1.5 transition hover:text-slate-100"
              href={`${API_URL}/api/docs`}
              target="_blank"
              rel="noreferrer"
            >
              📖 interactive docs →
            </a>
          </div>
        </motion.header>

        {!result ? (
          <motion.form
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.1 }}
            onSubmit={onSubmit}
            className="glass mt-8 rounded-2xl p-6 sm:p-7"
          >
            <h2 className="text-lg font-bold">Get your API key</h2>
            <p className="mt-1 text-sm text-slate-400">
              No signup, no card. Your key is generated instantly and shown once — we store only its
              hash, like Groq.
            </p>
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="mb-1.5 block font-semibold text-slate-300">Email</span>
                <input
                  type="email"
                  required
                  maxLength={200}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@project.dev"
                  className="w-full rounded-xl border border-white/10 bg-white/5 px-3.5 py-3 text-base text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-indigo-400/60"
                />
              </label>
              <label className="block text-sm">
                <span className="mb-1.5 block font-semibold text-slate-300">Project / app name</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={60}
                  value={appName}
                  onChange={(e) => setAppName(e.target.value)}
                  placeholder="my-dsa-bot"
                  className="w-full rounded-xl border border-white/10 bg-white/5 px-3.5 py-3 text-base text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-indigo-400/60"
                />
              </label>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="mt-6 w-full rounded-xl bg-gradient-to-r from-indigo-500 to-fuchsia-500 px-5 py-3 text-sm font-bold text-white shadow-lg shadow-indigo-900/40 transition hover:brightness-110 disabled:opacity-60 sm:w-auto"
            >
              {busy ? 'Issuing…' : 'Create API key →'}
            </button>
            <p className="mt-3 text-xs text-slate-500">
              Rate limited to 5 keys/hour per IP. Keys are subject to a daily request quota.
            </p>
          </motion.form>
        ) : (
          <motion.section
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            className="glass mt-8 rounded-2xl p-6 sm:p-7"
          >
            <h2 className="text-lg font-bold text-emerald-300">✓ Your key is ready</h2>
            <p className="mt-1 text-sm text-slate-400">
              This is the <strong className="text-slate-200">only time</strong> it will ever be shown.
              Copy it now, then store it as{' '}
              <code className="rounded bg-white/10 px-1.5 py-0.5">CODEPREP_API_KEY</code>.
            </p>
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-black/40 p-3">
              <code className="min-w-0 flex-1 break-all font-mono text-sm text-emerald-200">{result.apiKey}</code>
              <CopyButton text={result.apiKey} />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span className="glass rounded-full px-3 py-1.5 text-slate-300">id: {result.id}</span>
              <span className="glass rounded-full px-3 py-1.5 text-slate-300">{result.dailyLimit} requests/day · resets midnight UTC</span>
            </div>
          </motion.section>
        )}

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.2 }}
          className="mt-10 grid gap-3 sm:grid-cols-3"
        >
          {STEPS.map((s) => (
            <div key={s.n} className="glass rounded-2xl p-4">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-fuchsia-500 text-xs font-black">
                {s.n}
              </div>
              <h3 className="mt-3 text-sm font-bold">{s.title}</h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">{s.body}</p>
            </div>
          ))}
        </motion.div>

        <motion.section
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.3 }}
          className="mt-8"
        >
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-200">Quickstart</h2>
            <CopyButton text={snippet} label="Copy snippet" />
          </div>
          <pre className="glass overflow-x-auto rounded-2xl p-4 text-xs leading-relaxed text-slate-300">
            <code>{snippet}</code>
          </pre>
          <p className="mt-3 text-xs text-slate-500">
            Full endpoint reference with live try-it-out:{' '}
            <a className="underline hover:text-slate-300" href={`${API_URL}/api/docs`} target="_blank" rel="noreferrer">
              {API_URL}/api/docs
            </a>{' '}
            · machine-readable spec:{' '}
            <a className="underline hover:text-slate-300" href={`${API_URL}/api/openapi.json`} target="_blank" rel="noreferrer">
              openapi.json
            </a>
            . Call from your backend — browser-side calls from other origins are CORS-blocked by design.
          </p>
        </motion.section>
      </div>
    </main>
  );
}
