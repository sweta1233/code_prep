'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import FeedbackSupport from './FeedbackSupport';
import { ApiError, GROQ_KEYS_URL, generateFromImages, generateFromText, getGroqKey, setGroqKey } from '@/lib/api';
import { useApiHealth } from '@/lib/useApiHealth';
import { useVisitorStats } from '@/lib/useVisitorStats';

type Mode = 'text' | 'images';

/** Tween a number toward its target for an eye-catching roll-up effect. */
function useCountUp(target: number, durationMs = 700): number {
  const [display, setDisplay] = useState(0);
  const fromRef = useRef(0);
  useEffect(() => {
    const from = fromRef.current;
    if (from === target) return;
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(from + (target - from) * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
      else fromRef.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return display;
}

function VisitorStats() {
  const { live, total } = useVisitorStats();
  const liveN = useCountUp(live);
  const totalN = useCountUp(total);
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, delay: 0.3 }}
      className="mx-auto mt-8 flex flex-wrap items-center justify-center gap-3"
    >
      <span className="glass flex items-center gap-2.5 rounded-full px-4 py-2 text-sm">
        <span className="relative flex h-2.5 w-2.5">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
        </span>
        <span className="font-bold tabular-nums text-emerald-300">{liveN}</span>
        <span className="text-slate-400">online now</span>
      </span>
      <span className="glass flex items-center gap-2 rounded-full px-4 py-2 text-sm">
        <span className="text-base">🚀</span>
        <span className="font-bold tabular-nums gradient-text">{totalN.toLocaleString()}</span>
        <span className="text-slate-400">coders solved here</span>
      </span>
    </motion.div>
  );
}

function HealthBadge() {
  const health = useApiHealth();
  return (
    <div className="flex items-center gap-2 text-xs text-slate-400">
      <span className={`h-2 w-2 rounded-full ${health === 'online' ? 'bg-emerald-400 pulse-dot' : health === 'offline' ? 'bg-rose-400' : 'bg-yellow-400 animate-pulse'}`} />
      {health === 'online' ? 'judge online' : health === 'offline' ? 'judge offline' : 'checking…'}
    </div>
  );
}

interface PickedImage {
  file: File;
  previewUrl: string;
}

const BEETLE_SAMPLE = `Problem Description
A solid cube of 10 cm x 10cm x 10 cm rests on the ground. It has a beetle on it, and some sweet honey spots at various locations on the surface of the cube...

Input
The first line gives an integer N, the total number of points (including the starting point) the beetle visits
The second line is a set of 3N comma separated non-negative numbers...

Output
One line with a number giving the total distance travelled by the beetle accurate to two decimal places.

Constraints
None of the points the beetle visits is on the bottom face (z=0) or on any of the edges of the cube
2<=N<=10

Examples
Example 1

Input

3

1,1,10,2,1,10,0,1,9

Output

4.05
`;

export default function LandingClient() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>('text');
  const [text, setText] = useState('');
  const [images, setImages] = useState<PickedImage[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // ---- per-user Groq key ----
  const [groqKey, setKeyState] = useState('');
  const [keyDraft, setKeyDraft] = useState('');
  const [keyPanelOpen, setKeyPanelOpen] = useState(false);
  const [keyNotice, setKeyNotice] = useState<string | null>(null);
  const skipKeyOnce = useRef(false);
  const pendingGenerate = useRef(false);

  useEffect(() => {
    setKeyState(getGroqKey());
    // arriving from a workspace "use my Groq key" retry — open the panel right away
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('addkey') === '1') {
      setKeyNotice('Add your free Groq API key to unlock AI parsing, screenshots and solve() mode.');
      setKeyPanelOpen(true);
    }
  }, []);

  const saveKey = () => {
    const k = keyDraft.trim();
    if (k.length < 8) return;
    setGroqKey(k); // localStorage — the api client reads the fresh key from here
    setKeyState(k);
    setKeyPanelOpen(false);
    setKeyNotice(null);
    if (pendingGenerate.current) {
      pendingGenerate.current = false;
      void generate(k);
    }
  };

  const clearKey = () => {
    setGroqKey('');
    setKeyState('');
  };

  const addFiles = useCallback((files: FileList | File[]) => {
    const picked = Array.from(files).filter((f) => f.type.startsWith('image/'));
    setImages((prev) => [...prev, ...picked.map((file) => ({ file, previewUrl: URL.createObjectURL(file) }))].slice(0, 10));
  }, []);

  const removeImage = (idx: number) =>
    setImages((prev) => {
      const next = [...prev];
      URL.revokeObjectURL(next[idx].previewUrl);
      next.splice(idx, 1);
      return next;
    });

  const generate = async (keyOverride?: string) => {
    setError(null);
    // ask for the Groq key the first time the user hits generate (once per session)
    if (!keyOverride && !groqKey && !skipKeyOnce.current) {
      pendingGenerate.current = true;
      setKeyDraft('');
      setKeyNotice('A Groq API key powers AI parsing, screenshot reading and solve()-mode drivers. It is free to create.');
      setKeyPanelOpen(true);
      return;
    }
    setLoading(true);
    try {
      // NOTE: the API also accepts an optional referenceSolution as a test oracle,
      // but the UI deliberately never asks for one — users come here to SOLVE,
      // not to author. Hidden tests come from the deterministic strategy engine
      // + validated AI solvers.
      const res =
        mode === 'text' ? await generateFromText(text) : await generateFromImages(images.map((i) => i.file));
      router.push(`/problems/${res.problemId}`);
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === 'API_KEY_REQUIRED' || apiErr.code === 'INVALID_API_KEY' || apiErr.code === 'PARSE_FAILED_NEEDS_KEY') {
        pendingGenerate.current = false;
        setKeyDraft(groqKey);
        setKeyNotice(apiErr.message);
        setKeyPanelOpen(true);
        if (groqKey) clearKey();
        setLoading(false);
      } else {
        toast.error(apiErr.message || 'Failed to generate workspace');
        setError(apiErr.message);
        setLoading(false);
      }
    }
  };

  const canGenerate = mode === 'text' ? text.trim().length >= 50 : images.length > 0;

  return (
    <main className="relative min-h-screen overflow-hidden">
      {/* animated backdrop */}
      <div className="absolute inset-0 grid-bg" />
      <div className="absolute -top-32 -left-24 h-96 w-96 rounded-full bg-fuchsia-600/25 blur-3xl animate-blob" />
      <div className="absolute top-40 right-0 h-[28rem] w-[28rem] rounded-full bg-cyan-500/20 blur-3xl animate-blob-slow" />
      <div className="absolute bottom-0 left-1/3 h-80 w-80 rounded-full bg-violet-600/20 blur-3xl animate-float" />

      <div className="relative mx-auto max-w-6xl px-6 pb-24 pt-10">
        {/* nav */}
        <nav className="flex flex-wrap items-center justify-between gap-y-2">
          <div className="flex shrink-0 items-center gap-2 text-lg font-bold">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-fuchsia-500 to-cyan-400 text-black shadow-lg shadow-fuchsia-500/30">
 
            </span>
            Code<span className="gradient-text">Prep</span>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
            <FeedbackSupport />
            <HealthBadge />
          </div>
        </nav>

        {/* hero */}
        <div className="mt-16 text-center">
          <motion.h1
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
            className="text-5xl font-bold leading-[1.05] tracking-tight sm:text-7xl"
          >
            paste it. <span className="gradient-text animate-gradient-x">solve it.</span>
            <br />
            ship it.
          </motion.h1>
          <motion.p
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.15 }}
            className="mx-auto mt-6 max-w-xl text-lg text-slate-400"
          >
            Drop any coding problem — as text <em>or screenshots</em> — and get a clean LeetCode-style
            workspace with a real judge. No setup, no <code className="font-mono text-cyan-300">main()</code> drama.
          </motion.p>

          <VisitorStats />
        </div>

        {/* input card */}
        <motion.div
          initial={{ opacity: 0, y: 40, rotateX: 8 }}
          animate={{ opacity: 1, y: 0, rotateX: 0 }}
          transition={{ duration: 0.7, delay: 0.25 }}
          className="glass mx-auto mt-14 max-w-3xl p-6 shadow-2xl shadow-fuchsia-950/40"
        >
          {/* groq key status */}
          <div className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-3.5 py-2 text-xs">
            {groqKey ? (
              <span className="flex items-center gap-2 text-emerald-300">
                🔑 Groq key active · ••••{groqKey.slice(-4)}
                <button onClick={clearKey} className="text-slate-500 underline underline-offset-2 hover:text-rose-300">remove</button>
              </span>
            ) : (
              <span className="text-slate-400">🔑 No Groq key — AI parsing, screenshots &amp; solve() drivers disabled</span>
            )}
            <button
              onClick={() => { setKeyDraft(groqKey); setKeyNotice(null); setKeyPanelOpen(true); }}
              className="shrink-0 text-cyan-300 underline underline-offset-2 hover:text-cyan-200"
            >
              {groqKey ? 'change key' : 'add key'}
            </button>
          </div>

          {/* groq key panel */}
          <AnimatePresence>
            {keyPanelOpen && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="mt-3 rounded-xl border border-cyan-400/30 bg-cyan-500/5 p-4">
                  {keyNotice && <p className="text-xs leading-relaxed text-cyan-200/90">{keyNotice}</p>}
                  <div className="mt-2.5 flex gap-2">
                    <input
                      value={keyDraft}
                      onChange={(e) => setKeyDraft(e.target.value)}
                      type="password"
                      placeholder="gsk_... paste your Groq API key"
                      className="flex-1 rounded-lg border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none transition focus:border-cyan-400/50"
                    />
                    <button
                      onClick={saveKey}
                      disabled={keyDraft.trim().length < 8}
                      className="rounded-lg bg-gradient-to-r from-cyan-500 to-emerald-500 px-4 py-2 text-sm font-bold text-black transition hover:-translate-y-px disabled:opacity-40"
                    >
                      Save &amp; continue
                    </button>
                  </div>
                  <div className="mt-2.5 flex items-center justify-between gap-3 text-xs">
                    <a
                      href={GROQ_KEYS_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-cyan-300 underline-offset-2 hover:underline"
                    >
                      🔗 Don&apos;t have one? Create a free key at console.groq.com →
                    </a>
                    <button
                      onClick={() => {
                        pendingGenerate.current = false;
                        setKeyPanelOpen(false);
                        if (mode === 'text' && text.trim().length >= 20) {
                          skipKeyOnce.current = true;
                          void generate();
                        }
                      }}
                      className="shrink-0 text-slate-500 hover:text-slate-300"
                    >
                      {mode === 'text' ? 'continue without key (basic parsing) →' : 'close'}
                    </button>
                  </div>
                  <p className="mt-2 text-[10px] text-slate-500">
                    stays in your browser only · sent with your request · never stored on our server logs
                  </p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* tabs */}
          <div className="flex gap-2">
            <button
              onClick={() => setMode('text')}
              className={`flex-1 rounded-xl border px-4 py-3 text-sm font-semibold transition-all ${
                mode === 'text' ? 'tab-active' : 'border-white/10 text-slate-400 hover:bg-white/5'
              }`}
            >
              📋 Paste the problem
            </button>
            <button
              onClick={() => setMode('images')}
              className={`flex-1 rounded-xl border px-4 py-3 text-sm font-semibold transition-all ${
                mode === 'images' ? 'tab-active' : 'border-white/10 text-slate-400 hover:bg-white/5'
              }`}
            >
              🖼️ Upload screenshots
            </button>
          </div>

          <AnimatePresence mode="wait">
            {mode === 'text' ? (
              <motion.div
                key="text"
                initial={{ opacity: 0, x: -16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 16 }}
                className="mt-4"
              >
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={'Paste your problem statement here...\n\nInclude at least: Description, Input format, Output format, and one Example (50+ chars).'}
                  rows={10}
                  className="w-full resize-y rounded-xl border border-white/10 bg-black/40 p-4 font-mono text-sm leading-relaxed outline-none transition focus:border-fuchsia-400/50 focus:ring-2 focus:ring-fuchsia-500/20"
                />
                <button
                  onClick={() => setText(BEETLE_SAMPLE)}
                  className="mt-2 text-xs text-slate-500 underline-offset-2 hover:text-cyan-300 hover:underline"
                >
                  try the &quot;Beetle and Honey&quot; sample →
                </button>
              </motion.div>
            ) : (
              <motion.div
                key="images"
                initial={{ opacity: 0, x: 16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -16 }}
                className="mt-4"
              >
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
                  onClick={() => fileInput.current?.click()}
                  className={`grid cursor-pointer place-items-center rounded-xl border-2 border-dashed p-10 text-center transition-all ${
                    dragOver
                      ? 'border-cyan-400 bg-cyan-500/10 scale-[1.01]'
                      : 'border-white/15 bg-black/30 hover:border-fuchsia-400/50'
                  }`}
                >
                  <div className="text-4xl">📸</div>
                  <p className="mt-3 font-semibold">Drop screenshots of the problem here</p>
                  <p className="mt-1 text-sm text-slate-500">
                    up to 10 images — we read them in order and rebuild the full statement
                  </p>
                  <input
                    ref={fileInput}
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={(e) => e.target.files && addFiles(e.target.files)}
                  />
                </div>

                {images.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-3">
                    {images.map((img, i) => (
                      <motion.div
                        key={img.previewUrl}
                        initial={{ scale: 0.7, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        className="group relative h-24 w-32 overflow-hidden rounded-lg border border-white/10"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={img.previewUrl} alt={`screenshot ${i + 1}`} className="h-full w-full object-cover" />
                        <span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 text-[10px] font-bold">{i + 1}</span>
                        <button
                          onClick={(e) => { e.stopPropagation(); removeImage(i); }}
                          className="absolute inset-0 grid place-items-center bg-black/60 opacity-0 transition group-hover:opacity-100"
                        >
                          ✕ remove
                        </button>
                      </motion.div>
                    ))}
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {error && (
            <motion.p
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300"
            >
              {error}
            </motion.p>
          )}

          <div className="mt-6 flex items-center justify-between">
            <p className="text-xs text-slate-500">
              {mode === 'text'
                ? 'with a Groq key: AI parsing · without: rule-based CodeVita parser'
                : 'needs your Groq API key (vision) — free to create at console.groq.com'}
            </p>
            <button onClick={() => void generate()} disabled={!canGenerate || loading} className="btn-hero">
              {loading ? (
                <span className="flex items-center gap-2">
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                  building workspace…
                </span>
              ) : (
                <>✨ Generate Workspace</>
              )}
            </button>
          </div>
        </motion.div>

        {/* marquee */}
        <div className="relative mt-20 overflow-hidden [mask-image:linear-gradient(90deg,transparent,black_20%,black_80%,transparent)]">
          <div className="flex w-max animate-marquee gap-4 text-sm font-semibold text-slate-500">
            {[...Array(2)].map((_, dup) => (
              <div key={dup} className="flex gap-4">
                {['C++ 17', 'Python 3', 'Java', 'Monaco Editor', 'Judge0 sandbox', 'float-epsilon judging', 'result caching', 'CodeVita mode', 'zero boilerplate'].map((t) => (
                  <span key={t + dup} className="whitespace-nowrap rounded-full border border-white/10 bg-white/5 px-4 py-1.5">
                    {t}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>

        {/* footer */}
        <footer className="mt-24 border-t border-white/5 pt-8 text-center text-xs text-slate-500">
          <p>Built with love · No ads · No tracking · Your Groq key stays in your browser</p>
          <p className="mt-1">CodePrep — paste any problem, get a real judge.</p>
        </footer>
      </div>
    </main>
  );
}
