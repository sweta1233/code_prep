'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Editor from '@monaco-editor/react';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import FeedbackSupport from './FeedbackSupport';
import { getProblem, rebuildEnrichment, rebuildHarness, runSubmission, ApiError, type ProblemResponse, type SubmissionResponse } from '@/lib/api';
import { useApiHealth, useAvailableLanguages } from '@/lib/useApiHealth';

const LANGUAGES = [
  { key: 'cpp17', label: 'C++17', monaco: 'cpp' },
  { key: 'python3', label: 'Python 3', monaco: 'python' },
  { key: 'java', label: 'Java', monaco: 'java' },
] as const;

const VERDICT_META: Record<string, { icon: string; color: string; label: string }> = {
  ACE: { icon: '✓', color: 'text-emerald-400', label: 'Accepted' },
  WA: { icon: '✗', color: 'text-rose-400', label: 'Wrong Answer' },
  TLE: { icon: '⏱', color: 'text-amber-400', label: 'Time Limit Exceeded' },
  MLE: { icon: '💾', color: 'text-amber-400', label: 'Memory Limit Exceeded' },
  RE: { icon: '💥', color: 'text-rose-400', label: 'Runtime Error' },
  CE: { icon: '🔧', color: 'text-orange-400', label: 'Compilation Error' },
  PE: { icon: '≈', color: 'text-yellow-300', label: 'Presentation Error' },
  IE: { icon: '⚠', color: 'text-slate-400', label: 'Internal Error' },
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  if (!children) return null;
  return (
    <div className="mt-5">
      <h3 className="text-xs font-bold uppercase tracking-widest text-cyan-300/80">{title}</h3>
      <div className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-300">{children}</div>
    </div>
  );
}

function HealthDot() {
  const health = useApiHealth();
  if (health === 'online') return null; // don't clutter when everything is fine
  return (
    <span className={`flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] ${health === 'offline' ? 'bg-rose-500/10 text-rose-300 border border-rose-500/30' : 'bg-yellow-500/10 text-yellow-300 border border-yellow-500/30'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${health === 'offline' ? 'bg-rose-400' : 'bg-yellow-400 animate-pulse'}`} />
      {health === 'offline' ? 'API offline' : 'checking…'}
    </span>
  );
}

export default function WorkspaceClient({ problemId }: { problemId: string }) {
  const router = useRouter();
  const [data, setData] = useState<ProblemResponse | null>(null);
  const [lang, setLang] = useState<(typeof LANGUAGES)[number]['key']>('cpp17');
  // Hide languages the server can't run (e.g. Java on local Docker Desktop).
  const available = useAvailableLanguages();
  const visibleLanguages = useMemo(
    () => (available ? LANGUAGES.filter((l) => available.includes(l.key)) : [...LANGUAGES]),
    [available],
  );
  useEffect(() => {
    if (available && !available.includes(lang)) {
      const first = visibleLanguages[0];
      if (first) setLang(first.key);
    }
  }, [available, lang, visibleLanguages]);
  const [style, setStyle] = useState<'stdin' | 'function'>('stdin');
  const [code, setCode] = useState('');
  const [running, setRunning] = useState<'run' | 'submit' | null>(null);
  const [result, setResult] = useState<SubmissionResponse | null>(null);
  const [lastMode, setLastMode] = useState<'run' | 'submit' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandedTest, setExpandedTest] = useState<string | null>(null);
  // resizable split: percentage for left panel (problem), and results panel height (px)
  const [splitPct, setSplitPct] = useState(40);
  const [resultH, setResultH] = useState(300);
  const dragAxis = useRef<'x' | 'y' | null>(null);
  // mirror of dragAxis as state so the results panel can drop its spring
  // animation *while* dragging (a spring makes manual resize feel laggy/dead)
  const [dragging, setDragging] = useState<'x' | 'y' | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  // separate buffer per (language, style) so switching never loses work
  const buffers = useRef<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const LS_KEY = `codeprep:solutions:${problemId}`;

  const hydrateBuffers = (): Record<string, string> => {
    try {
      const raw = localStorage.getItem(LS_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch { return {}; }
  };

  const persistBuffers = (bufs: Record<string, string>) => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(bufs)); } catch { /* quota */ }
  };

  const harnessFor = (l: string) => data?.problem.harness?.languages[l];
  const defaultCode = (l: string, s: 'stdin' | 'function') =>
    s === 'function' ? (harnessFor(l)?.stub || harnessFor(l)?.signature || '') : data?.templates[l] ?? '';

  const loadBuffer = (l: string, s: 'stdin' | 'function') => {
    const key = `${l}:${s}`;
    const next = buffers.current[key] ?? defaultCode(l, s);
    buffers.current[key] = next;
    setCode(next);
  };

  // retry the solve() driver build — the server uses our stored key, falling
  // back to the key saved with the problem at creation. Only if BOTH are
  // missing does it answer API_KEY_REQUIRED — then send the visitor to the panel.
  const needsKey = (e: unknown) => {
    const code = (e as ApiError).code;
    return code === 'API_KEY_REQUIRED' || code === 'INVALID_API_KEY' || code === 'PARSE_FAILED_NEEDS_KEY';
  };

  const retryHarness = async () => {
    try {
      await rebuildHarness(problemId);
      toast.success('Rebuilding solve() driver…');
      setData((d) =>
        d && {
          ...d,
          problem: { ...d.problem, harness: { ...(d.problem.harness ?? { languages: {} }), status: 'generating' as const } },
        },
      );
    } catch (e) {
      if (needsKey(e)) {
        router.push('/?addkey=1');
        return;
      }
      toast.error((e as Error).message);
    }
  };

  // re-run the derived-hidden-test cross-validation (same key fallback)
  const retryEnrichment = async () => {
    try {
      await rebuildEnrichment(problemId);
      toast.success('Deriving hidden tests…');
      setData((d) => (d && { ...d, problem: { ...d.problem, enrichment: { status: 'running' as const, added: 0 } } }));
    } catch (e) {
      if (needsKey(e)) {
        router.push('/?addkey=1');
        return;
      }
      toast.error((e as Error).message);
    }
  };

  useEffect(() => {
    getProblem(problemId)
      .then((res) => {
        setData(res);
        // Hydrate saved buffers from localStorage
        const savedBuffers = hydrateBuffers();
        // light up function mode by default when the driver is validated
        const initial = res.problem.harness?.languages.cpp17?.validated ? 'function' : 'stdin';
        setStyle(initial);
        const defaultC = initial === 'function' ? (res.problem.harness!.languages.cpp17.stub ?? '') : (res.templates.cpp17 ?? '');
        buffers.current = { ...savedBuffers, [`cpp17:${initial}`]: savedBuffers[`cpp17:${initial}`] ?? defaultC };
        setCode(buffers.current[`cpp17:${initial}`]);
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 404) { setError('404 — Problem not found'); return; }
        setError(e.message);
      });
  }, [problemId]);

  // poll while the backend is building/validating the function-mode driver OR enriching tests
  useEffect(() => {
    const needsPoll =
      data?.problem.harness?.status === 'generating' ||
      data?.problem.enrichment?.status === 'running' ||
      data?.problem.enrichment?.status === 'pending';
    if (!needsPoll) return;
    const t = setInterval(() => {
      getProblem(problemId).then((res) => setData(res)).catch((e) => {
        if (e instanceof ApiError && e.status === 404) { router.push('/'); }
      });
    }, 3000);
    return () => clearInterval(t);
  }, [data?.problem.harness?.status, data?.problem.enrichment?.status, problemId]);

  useEffect(() => {
    loadBuffer(lang, style);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, style]);

  // Debounced auto-save: persist code to localStorage 500ms after last keystroke
  useEffect(() => {
    if (!data) return; // don't save before initial load
    buffers.current[`${lang}:${style}`] = code;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      persistBuffers(buffers.current);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    }, 500);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [code, lang, style, data]);

  const monacoLang = useMemo(() => LANGUAGES.find((l) => l.key === lang)?.monaco ?? 'cpp', [lang]);

  // --- resizable split drag handlers (x = problem/editor, y = results panel) ---
  const startDrag = useCallback((axis: 'x' | 'y') => (e: React.MouseEvent) => {
    e.preventDefault();
    dragAxis.current = axis;
    setDragging(axis);
    document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
  }, []);
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!dragAxis.current) return;
      if (dragAxis.current === 'x' && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const pct = ((e.clientX - rect.left) / rect.width) * 100;
        setSplitPct(Math.min(70, Math.max(20, pct)));
      } else if (dragAxis.current === 'y' && resultsRef.current) {
        const parent = resultsRef.current.parentElement;
        if (!parent) return;
        const rect = parent.getBoundingClientRect();
        const h = rect.bottom - e.clientY;
        setResultH(Math.min(rect.height - 160, Math.max(120, h)));
      }
    };
    const onMouseUp = () => {
      dragAxis.current = null;
      setDragging(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => { window.removeEventListener('mousemove', onMouseMove); window.removeEventListener('mouseup', onMouseUp); };
  }, []);

  // Mobile: set results panel to 45vh (no drag handle shown)
  useEffect(() => {
    const adjust = () => {
      if (window.innerWidth < 1024) {
        setResultH(Math.round(window.innerHeight * 0.45));
      }
    };
    adjust();
    window.addEventListener('resize', adjust);
    return () => window.removeEventListener('resize', adjust);
  }, []);

  const execute = async (mode: 'run' | 'submit') => {
    if (!data) return;
    if (!code.trim()) { toast.error('Write some code first'); return; }
    setRunning(mode);
    setError(null);
    setResult(null);
    buffers.current[`${lang}:${style}`] = code;
    try {
      const res = await runSubmission({ problemId, language: lang, sourceCode: code, mode, style });
      setResult(res);
      setLastMode(mode);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRunning(null);
    }
  };

  // Keyboard shortcuts: Ctrl+Enter = Run, Ctrl+Shift+Enter = Submit
  const executeRef = useRef(execute);
  executeRef.current = execute;
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void executeRef.current(e.shiftKey ? 'submit' : 'run');
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  if (error && !data) {
    return (
      <div className="grid min-h-screen place-items-center px-6">
        <div className="glass max-w-md p-8 text-center">
          <div className="text-3xl">{error.includes('404') ? '🗑️' : '⚠️'}</div>
          <p className="mt-3 font-semibold text-slate-100">
            {error.includes('404') ? 'Workspace no longer exists' : 'Failed to load'}
          </p>
          <p className="mt-2 text-sm text-slate-400">
            {error.includes('404')
              ? 'The server was restarted and all in-memory workspaces were cleared.'
              : error}
          </p>
          <Link href="/" className="mt-5 inline-block rounded-xl bg-gradient-to-r from-fuchsia-600 to-cyan-500 px-5 py-2 text-sm font-bold text-white transition hover:-translate-y-px">
            Create a new workspace
          </Link>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-screen flex-col lg:flex-row">
        {/* left panel skeleton */}
        <div className="w-full lg:w-[40%] shrink-0 border-b lg:border-b-0 lg:border-r border-white/10 bg-panel/60 p-6 space-y-4">
          <div className="h-4 w-24 rounded bg-white/10 animate-pulse" />
          <div className="h-7 w-3/4 rounded bg-white/10 animate-pulse" />
          <div className="space-y-2 pt-4">
            {[100, 90, 80, 95, 70, 85, 60].map((w, i) => (
              <div key={i} className="h-3.5 rounded bg-white/5 animate-pulse" style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
        {/* editor skeleton */}
        <div className="flex flex-1 flex-col">
          <div className="flex items-center gap-3 border-b border-white/10 bg-black/20 px-4 py-2.5">
            <div className="h-7 w-20 rounded-lg bg-white/10 animate-pulse" />
            <div className="h-7 w-20 rounded-lg bg-white/10 animate-pulse" />
            <div className="ml-auto h-8 w-16 rounded-lg bg-white/10 animate-pulse" />
            <div className="h-8 w-16 rounded-lg bg-white/10 animate-pulse" />
          </div>
          <div className="flex-1 p-6 space-y-2">
            {[95, 80, 88, 72, 90, 65, 85, 78, 92, 70].map((w, i) => (
              <div key={i} className="h-4 rounded bg-white/5 animate-pulse" style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
      </div>
    );
  }

  const p = data.problem;
  const verdict = result ? VERDICT_META[result.verdict] ?? VERDICT_META.IE : null;

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh lg:overflow-hidden">
      {/* top bar */}
      <header className="flex items-center justify-between border-b border-white/10 bg-panel px-4 py-2.5">
        <Link href="/" className="flex shrink-0 items-center gap-2 text-sm font-bold">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-fuchsia-500 to-cyan-400 text-black">⚡</span>
          Code<span className="gradient-text">Prep</span>
        </Link>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2 text-xs text-slate-400 sm:gap-3">
          <FeedbackSupport small />
          <HealthDot />
          {result?.mock && (
            <span className="hidden rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-amber-300 sm:inline">
              local executor
            </span>
          )}
          {/* TL/comparator detail hides on phones — it was clipping the difficulty chip off-screen */}
          <span className="hidden whitespace-nowrap rounded-full border border-white/10 px-2.5 py-0.5 sm:inline">TL {p.timeLimitSecs}s · {p.comparator}</span>
          {p.difficulty && <span className="whitespace-nowrap rounded-full border border-fuchsia-500/30 bg-fuchsia-500/10 px-2.5 py-0.5 text-fuchsia-300">{p.difficulty}</span>}
        </div>
      </header>

      <div ref={containerRef} className="flex flex-col lg:min-h-0 lg:flex-1 lg:flex-row lg:overflow-hidden" style={{ ['--split' as string]: `${splitPct}%` } as React.CSSProperties}>
        {/* problem panel — on phones it flows in natural height and the whole
            page scrolls; on desktop it is the fixed side panel with inner scroll */}
        <aside className="w-full min-w-0 shrink-0 break-words border-b bg-panel/60 p-6 lg:h-auto lg:w-[var(--split)] lg:overflow-y-auto lg:overflow-x-hidden lg:border-b-0 lg:border-r border-white/10">
          <motion.h1 initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="text-2xl font-bold">
            {p.title}
          </motion.h1>
          <Section title="Problem">{p.description}</Section>
          <Section title="Input">{p.inputFormat}</Section>
          <Section title="Output">{p.outputFormat}</Section>
          {p.constraints.length > 0 && (
            <Section title="Constraints">
              <ul className="list-inside list-disc space-y-1">
                {p.constraints.map((c, i) => <li key={i}>{c}</li>)}
              </ul>
            </Section>
          )}

          <div className="mt-6 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-widest text-cyan-300/80">Examples</h3>
            {p.examples.map((ex, i) => (
              <details key={i} className="glass group !rounded-xl p-3.5 open:pb-4">
                <summary className="cursor-pointer select-none text-sm font-semibold text-slate-200">
                  Example {i + 1} <span className="text-emerald-400">→ {ex.output.split('\n')[0]}</span>
                </summary>
                <pre className="mt-3 overflow-x-auto rounded-lg bg-black/50 p-3 font-mono text-xs text-slate-300">{ex.input}</pre>
                <pre className="mt-2 overflow-x-auto rounded-lg bg-black/50 p-3 font-mono text-xs text-emerald-300">{ex.output}</pre>
                {ex.explanation && <p className="mt-3 text-xs leading-relaxed text-slate-400">{ex.explanation}</p>}
              </details>
            ))}
          </div>

          <div className="mt-6">
            <h3 className="text-xs font-bold uppercase tracking-widest text-cyan-300/80">Test pool</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              {(() => {
                const example = data.testCases.filter((t) => t.origin === 'example').length;
                const oracle = data.testCases.filter((t) => t.origin === 'oracle').length;
                return (
                  <>
                    <span
                      className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300"
                      title="Ground-truth tests copied straight from the problem statement's worked examples."
                    >
                      📄 {example} statement
                    </span>
                    <span
                      className="rounded-lg border border-violet-500/30 bg-violet-500/10 px-2.5 py-1 text-xs text-violet-300"
                      title={
                        data.problem.enrichment?.oracle === 'user-reference'
                          ? 'Hidden tests minted by the reference solution the creator pasted — validated against every statement example through the real judge, then run on fresh candidate inputs. No AI involved.'
                          : data.problem.enrichment?.oracle === 'single-solver'
                          ? 'One independently generated AI solution reproduced every statement example through the real judge; the second failed to RUN (an error, not a wrong answer), so hidden tests were minted from the one validated oracle — same trust level as a pasted reference.'
                          : 'Cross-verified hidden tests: two independently generated AI solutions agreed on the output through the real judge.'
                      }
                    >
                      🧪 {oracle} derived ✓
                    </span>
                    <span className="rounded-lg border border-white/10 px-2.5 py-1 text-xs text-slate-400">
                      = {data.testCases.length} trusted
                    </span>
                  </>
                );
              })()}
              {data.problem.enrichment?.status === 'running' && (
                <span className="flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs text-cyan-300">
                  <span className="h-2.5 w-2.5 animate-spin rounded-full border-2 border-cyan-400/30 border-t-cyan-300" />
                  deriving hidden tests…
                </span>
              )}
            </div>
            <p className="mt-2 text-[11px] text-slate-500">
              {data.problem.hasReference ? (
                <>A verdict only counts tests we can <span className="text-emerald-400">trust</span>: <span className="text-emerald-400">statement</span> examples are ground truth, and <span className="text-violet-400">derived</span> tests here come from <span className="text-violet-400">the reference solution pasted at creation</span> — validated on every example through the judge, then run on fresh candidate inputs (no AI).</>
              ) : (
                <>A verdict only counts tests we can <span className="text-emerald-400">trust</span>: <span className="text-emerald-400">statement</span> examples are ground truth, and <span className="text-violet-400">derived</span> tests enter only when two independent AI solutions agree through the judge.</>
              )}
            </p>
            {!data.problem.enrichment && (
              <div className="mt-1 text-[11px]">
                <span className="text-slate-500">hidden tests have not been derived for this problem yet</span>
                <button
                  onClick={retryEnrichment}
                  className="ml-2 text-cyan-300 underline underline-offset-2 hover:text-cyan-200"
                >
                  ↻ derive now
                </button>
              </div>
            )}
            {(data.problem.enrichment?.status === 'done' || data.problem.enrichment?.status === 'failed' || data.problem.enrichment?.status === 'unavailable') && (
              <div className="mt-1 text-[11px]">
                {data.problem.enrichment.status === 'done' && data.problem.enrichment.added > 0 && (
                  <span className="text-violet-300">✓ {data.problem.enrichment.added} derived test(s) added{data.problem.enrichment.oracle === 'user-reference' ? ' from the pasted reference solution' : data.problem.enrichment.oracle === 'single-solver' ? ' from one validated AI solution (the other failed to run, not disagreed)' : ''} — all examples still pass</span>
                )}
                {data.problem.enrichment.status === 'done' && data.problem.enrichment.added === 0 && (
                  <span className="text-slate-500">derivation found no new cross-verified tests — {data.problem.enrichment.reason ?? 'AI solutions disagreed on candidates'}</span>
                )}
                {(data.problem.enrichment.status === 'failed' || data.problem.enrichment.status === 'unavailable') && (
                  <span className="text-amber-300/80">⚠ {data.problem.enrichment.reason?.slice(0, 90) ?? 'derivation unavailable'}</span>
                )}
                {data.problem.enrichment.status !== 'done' || data.problem.enrichment.added === 0 ? (
                  <button
                    onClick={retryEnrichment}
                    className="ml-2 text-cyan-300 underline underline-offset-2 hover:text-cyan-200"
                  >
                    ↻ derive again
                  </button>
                ) : null}
                {(() => {
                  const d = data.problem.enrichment.diagnostics;
                  if (!d) return null;
                  return (
                    <details className="group mt-1.5">
                      <summary className="cursor-pointer select-none text-cyan-300/70 underline underline-offset-2 hover:text-cyan-200">
                        why {data.problem.enrichment.added} derived? &nbsp;({d.candidates} candidate inputs cross-checked)
                      </summary>
                      <div className="mt-1.5 space-y-1 border-l border-white/10 pl-2.5 text-slate-400">
                        <p>
                          🅰️ ref A: {d.refA?.passedExamples ? <span className="text-emerald-400">reproduces examples ✓</span> : <span className="text-rose-400">✗ {d.refA?.detail ?? 'failed'}</span>}
                        </p>
                        <p>
                          🅱️ ref B: {d.refB?.passedExamples ? <span className="text-emerald-400">reproduces examples ✓</span> : <span className="text-rose-400">✗ {d.refB?.detail ?? 'failed'}</span>}
                        </p>
                        <p className="text-slate-500">
                          {d.agreed} agreed · {d.disagreed} disagreed · {d.refErrors} reference errors
                        </p>
                        {d.samples.length > 0 && (
                          <div className="mt-1 space-y-1">
                            <p className="text-slate-500">where the two disagreed:</p>
                            {d.samples.map((s, i) => (
                              <div key={i} className="rounded bg-black/40 p-1.5 font-mono text-[10px] leading-relaxed">
                                <p className="text-slate-500">in: {s.input.replace(/\n/g, '⏎')}</p>
                                <p className="text-emerald-400/80">A: {s.outA.replace(/\n/g, '⏎') || '(empty)'}</p>
                                <p className="text-rose-400/80">B: {s.outB.replace(/\n/g, '⏎') || '(empty)'}</p>
                              </div>
                            ))}
                          </div>
                        )}
                        <p className="pt-0.5 text-slate-600">Only agreed inputs become hidden tests — a disagreement means the AI references misunderstand the problem, so we drop it rather than risk a false verdict.</p>
                      </div>
                    </details>
                  );
                })()}
              </div>
            )}
          </div>
        </aside>

        {/* drag handle */}
        <div
          onMouseDown={startDrag('x')}
          className="hidden lg:flex w-1.5 cursor-col-resize items-center justify-center bg-white/5 hover:bg-cyan-500/20 transition group shrink-0"
          title="Drag to resize panels"
        >
          <div className="h-8 w-0.5 rounded-full bg-white/20 group-hover:bg-cyan-400/60 transition" />
        </div>

        {/* editor + results */}
        <main className="flex h-[65vh] min-w-0 flex-col overflow-hidden bg-ink lg:h-auto lg:min-h-0 lg:flex-1">
          <div className="flex flex-wrap items-center justify-between gap-y-2 border-b border-white/10 px-4 py-2">
            <div className="flex gap-1.5">
              {visibleLanguages.map((l) => (
                <button
                  key={l.key}
                  onClick={() => setLang(l.key)}
                  className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition sm:px-3 sm:py-1.5 ${
                    lang === l.key ? 'bg-gradient-to-r from-fuchsia-600/40 to-cyan-500/30 text-white ring-1 ring-fuchsia-400/40' : 'text-slate-400 hover:bg-white/5'
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>

            {/* function-mode toggle (LeetCode-style) — only for validated drivers */}
            <div className="flex items-center gap-2">
              {harnessFor(lang)?.validated ? (
                <div className="flex rounded-lg border border-white/10 bg-black/30 p-0.5 text-xs font-semibold">
                  <button
                    onClick={() => setStyle('function')}
                    className={`rounded-md px-2.5 py-1 transition ${style === 'function' ? 'bg-gradient-to-r from-emerald-500/30 to-cyan-500/20 text-emerald-300 ring-1 ring-emerald-400/40' : 'text-slate-400 hover:text-slate-200'}`}
                    title="Write only solve() — the backend runs it with an auto-generated, example-validated driver"
                  >
                    ⚡ solve() only
                  </button>
                  <button
                    onClick={() => setStyle('stdin')}
                    className={`rounded-md px-2.5 py-1 transition ${style === 'stdin' ? 'bg-white/10 text-white' : 'text-slate-400 hover:text-slate-200'}`}
                    title="Classic CodeChef/GfG style: you write main(), read stdin yourself"
                  >
                    📄 full program
                  </button>
                </div>
              ) : data?.problem.harness?.status === 'generating' ? (
                <span className="flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] text-cyan-300">
                  <span className="h-2.5 w-2.5 animate-spin rounded-full border-2 border-cyan-400/30 border-t-cyan-300" />
                  building solve() driver…
                </span>
              ) : data?.problem.harness && (data.problem.harness.status === 'failed' || data.problem.harness.status === 'unavailable') ? (
                <>
                  <span
                    className="max-w-[300px] truncate rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] text-amber-300"
                    title={data.problem.harness.reason ?? 'Add a Groq API key to unlock solve() mode'}
                  >
                    ⚠️ solve() driver unavailable — {data.problem.harness.reason?.slice(0, 64) || 'no Groq key'} · full program mode works
                  </span>
                  <button
                    onClick={retryHarness}
                    className="rounded-full border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-300 transition hover:bg-cyan-500/20"
                  >
                    ↻ use my Groq key
                  </button>
                </>
              ) : null}
              {style === 'function' && harnessFor(lang)?.validated && (
                <span className="hidden max-w-[260px] truncate rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-2 py-1 font-mono text-[11px] text-emerald-300/90 xl:block" title={harnessFor(lang)?.signature}>
                  fn {harnessFor(lang)?.signature}
                </span>
              )}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => execute('run')}
                disabled={running !== null}
                title="Run examples (Ctrl+Enter)"
                className="rounded-xl border border-cyan-400/40 bg-cyan-500/10 px-5 py-2.5 text-sm font-bold text-cyan-300 transition hover:bg-cyan-500/20 disabled:opacity-40 sm:py-1.5"
              >
                {running === 'run' ? 'Running…' : '▶ Run'}
              </button>
              <button
                onClick={() => execute('submit')}
                disabled={running !== null}
                title="Submit full pool (Ctrl+Shift+Enter)"
                className="rounded-xl bg-gradient-to-r from-fuchsia-600 to-cyan-500 px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-fuchsia-500/25 transition hover:-translate-y-px disabled:opacity-40 sm:py-1.5"
              >
                {running === 'submit' ? 'Judging…' : '↑ Submit'}
              </button>
              <span className={`self-center text-[11px] transition-opacity duration-300 ${saved ? 'text-emerald-400 opacity-100' : 'opacity-0'}`}>
                ✓ Saved
              </span>
            </div>
          </div>

          {/* z-0 + overflow-hidden isolates Monaco's high-z-index layers in
              their own stacking context so they can't paint over the drag bar */}
          <div className="relative z-0 min-h-[140px] min-w-0 flex-1 overflow-hidden">
            {style === 'function' && (
              <div className="border-b border-white/5 bg-emerald-500/5 px-4 py-1.5 text-[11px] text-emerald-300/80">
                🧠 driver loaded — <span className="font-semibold">input parsing &amp; output printing are handled for you</span>. Just implement <span className="font-mono">solve()</span>.
              </div>
            )}
            <Editor
              height="100%"
              language={monacoLang}
              theme="vs-dark"
              value={code}
              onChange={(v) => setCode(v ?? '')}
              options={{
                fontSize: 14,
                fontFamily: 'JetBrains Mono',
                minimap: { enabled: false },
                padding: { top: 14 },
                scrollBeyondLastLine: false,
                automaticLayout: true,
              }}
            />
          </div>

          {/* persistent drag bar — a sibling of the panel so it is never
              clipped or animated away by the results console's height spring */}
          {(result || error) && (
            <div
              onMouseDown={startDrag('y')}
              style={{ height: 22 }}
              className={`group relative z-20 flex shrink-0 cursor-row-resize touch-none items-center justify-center border-y border-white/10 transition ${
                dragging === 'y' ? 'bg-cyan-500/30' : 'bg-panel hover:bg-cyan-500/20'
              }`}
              title="Drag to resize results"
            >
              <div style={{ height: 4, width: 64 }} className={`rounded-full transition ${dragging === 'y' ? 'bg-cyan-300' : 'bg-slate-500 group-hover:bg-cyan-400'}`} />
            </div>
          )}
          <AnimatePresence>
            {(result || error) && (
              <motion.div
                ref={resultsRef}
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: resultH, opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={dragging === 'y' ? { duration: 0 } : { type: 'spring', bounce: 0.12, duration: 0.45 }}
                className="relative z-10 flex shrink-0 flex-col overflow-hidden bg-panel"
              >
                <div className="min-h-0 flex-1 overflow-y-auto p-4">
                  {error && <p className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">{error}</p>}
                  {result && verdict && (
                    <>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span className={`text-xl font-bold ${verdict.color}`}>
                          {verdict.icon} {verdict.label}
                        </span>
                        <span className="text-sm text-slate-400">
                          <span className="font-semibold text-slate-200">{result.passed} / {result.total}</span>{' '}
                          {lastMode === 'submit' ? 'testcases passed (full pool)' : 'examples passed'}
                          {lastMode === 'run' && (
                            <span className="ml-1.5 text-xs text-slate-500">— press Submit to run the full hidden pool</span>
                          )}
                        </span>
                        {result.results.some((r) => r.cached) && (
                          <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-xs text-violet-300">
                            ⚡ {result.results.filter((r) => r.cached).length} cached
                          </span>
                        )}
                      </div>

                      {/* LeetCode-style performance summary (submit only) */}
                      {lastMode === 'submit' && (
                        <div className="mt-3 grid grid-cols-2 gap-3">
                          <div className="rounded-xl border border-white/10 bg-black/30 p-3">
                            <div className="flex items-center justify-between text-xs text-slate-400">
                              <span>⏱ Runtime</span>
                              {typeof result.timeBeats === 'number' && (
                                <span className="text-emerald-300">Beats {result.timeBeats}% 🌊</span>
                              )}
                            </div>
                            <div className="mt-1 text-lg font-bold text-slate-100">{result.timeMs} ms</div>
                            <div className="text-[11px] text-slate-500">
                              {typeof result.timeBeats === 'number'
                                ? `vs ${result.peerCount} prior accepted ${result.peerCount === 1 ? 'run' : 'runs'} on this problem`
                                : `slowest of ${result.total} tests · percentile appears after 3+ accepted runs`}
                            </div>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-black/30 p-3">
                            <div className="flex items-center justify-between text-xs text-slate-400">
                              <span>💾 Memory</span>
                              {typeof result.memoryBeats === 'number' && (
                                <span className="text-emerald-300">Beats {result.memoryBeats}% 🌊</span>
                              )}
                            </div>
                            <div className="mt-1 text-lg font-bold text-slate-100">
                              {result.memoryKb > 0 ? `${(result.memoryKb / 1024).toFixed(2)} MB` : '—'}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {typeof result.memoryBeats === 'number'
                                ? `peak across ${result.total} tests`
                                : `peak across ${result.total} tests · percentile appears after 3+ accepted runs`}
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Crash/TLE stress probes (submit only, ran after the full pool passed) */}
                      {result.probes && (
                        <div className="mt-3 rounded-xl border border-white/10 bg-black/30 p-3">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                            <span className="font-semibold text-slate-200">🧨 Stress probes</span>
                            {result.probes.downgraded ? (
                              <span className="text-rose-300">
                                {result.probes.failed} / {result.probes.ran} crashed your solution ({result.probes.verdict}) — the verdict was downgraded
                              </span>
                            ) : (
                              <span className="text-emerald-300">
                                {result.probes.survived} / {result.probes.ran} survived — no crashes or blow-ups on extra valid inputs
                              </span>
                            )}
                            <span className="text-[11px] text-slate-500">
                              inputs re-generated from the examples’ own shape · outputs are never compared, so these can’t cause WA
                            </span>
                          </div>
                          {result.probes.results.filter((pr) => pr.verdict !== 'ACE').length > 0 && (
                            <div className="mt-2 space-y-1.5">
                              {result.probes.results.filter((pr) => pr.verdict !== 'ACE').map((pr) => (
                                <details key={pr.probeNo} className="rounded-lg bg-white/5 px-2.5 py-1.5">
                                  <summary className="cursor-pointer select-none text-xs text-rose-300">
                                    Probe #{pr.probeNo} — {pr.verdict} ({pr.timeMs ?? 0} ms)
                                  </summary>
                                  <p className="mt-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">Input that broke it:</p>
                                  <pre className="mt-1 max-h-[120px] overflow-auto rounded-lg bg-black/60 p-2 font-mono text-[11px] text-slate-300">{pr.input.slice(0, 500)}{pr.input.length > 500 ? '…' : ''}</pre>
                                </details>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      <div className="mt-3 space-y-1.5">
                        {result.results.map((r) => {
                          const meta = VERDICT_META[r.verdict] ?? VERDICT_META.IE;
                          const isExpanded = expandedTest === r.testCaseId;
                          return (
                            <motion.div
                              key={r.testCaseId}
                              initial={{ opacity: 0, x: -8 }}
                              animate={{ opacity: 1, x: 0 }}
                              className="glass !rounded-lg px-3 py-2 text-sm"
                            >
                              <button
                                onClick={() => setExpandedTest(isExpanded ? null : r.testCaseId)}
                                className="flex w-full items-center justify-between text-left"
                              >
                                <span className={meta.color}>
                                  {meta.icon} Test #{r.testNo} — {meta.label}
                                  {r.cached && <span className="ml-2 text-[10px] text-slate-500">(cached)</span>}
                                </span>
                                <span className="flex items-center gap-2 text-xs text-slate-500">
                                  {r.timeMs ?? 0} ms
                                  <span className={`transition-transform ${isExpanded ? 'rotate-180' : ''}`}>▼</span>
                                </span>
                              </button>
                              {/* Expanded detail panel */}
                              {isExpanded && r.visible && (
                                <div className="mt-2 space-y-2 border-t border-white/5 pt-2">
                                  {r.compileMessage && (
                                    <div>
                                      <p className="text-[10px] font-bold uppercase tracking-wide text-orange-400">Compiler Output:</p>
                                      <pre className="mt-1 max-h-[150px] overflow-auto rounded-lg bg-black/60 p-2.5 font-mono text-[11px] leading-relaxed text-orange-200">{r.compileMessage}</pre>
                                    </div>
                                  )}
                                  {r.stderr && (
                                    <div>
                                      <p className="text-[10px] font-bold uppercase tracking-wide text-rose-400">Runtime Error:</p>
                                      <pre className="mt-1 max-h-[100px] overflow-auto rounded-lg bg-black/60 p-2.5 font-mono text-[11px] leading-relaxed text-rose-200">{r.stderr}</pre>
                                    </div>
                                  )}
                                  {r.input && (
                                    <div>
                                      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Input:</p>
                                      <pre className="mt-1 max-h-[100px] overflow-auto rounded-lg bg-black/50 p-2 font-mono text-[11px] text-slate-300">{r.input.slice(0, 500)}{r.input.length > 500 ? '…' : ''}</pre>
                                    </div>
                                  )}
                                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    {r.expected && (
                                      <div>
                                        <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-400">Expected Output:</p>
                                        <pre className="mt-1 rounded-lg bg-emerald-500/10 p-2 font-mono text-[11px] text-emerald-200">{r.expected.slice(0, 300)}</pre>
                                      </div>
                                    )}
                                    {r.actual !== undefined && (
                                      <div>
                                        <p className="text-[10px] font-bold uppercase tracking-wide text-amber-400">Your Output:</p>
                                        <pre className={`mt-1 rounded-lg p-2 font-mono text-[11px] ${r.verdict === 'ACE' ? 'bg-emerald-500/10 text-emerald-200' : 'bg-rose-500/10 text-rose-200'}`}>{r.actual.slice(0, 300) || '(empty)'}</pre>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )}
                              {/* Compact view for non-expanded failed tests */}
                              {!isExpanded && r.verdict !== 'ACE' && r.visible && (r.expected || r.compileMessage) && (
                                <div className="mt-1.5 font-mono text-xs">
                                  {r.compileMessage && <span className="text-orange-300">{r.compileMessage.split('\n')[0]?.slice(0, 80)}</span>}
                                  {!r.compileMessage && r.expected && <span className="text-slate-500">expected: <span className="text-emerald-300">{r.expected.slice(0, 40)}</span> got: <span className="text-rose-300">{(r.actual ?? '(empty)').slice(0, 40)}</span></span>}
                                </div>
                              )}
                            </motion.div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </main>
      </div>
    </div>
  );
}
