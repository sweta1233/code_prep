'use client';

import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { sendFeedback } from '@/lib/api';

/**
 * Feedback & support intake, mounted in both navbars. Two pills open the same
 * modal with a different framing; entries persist server-side and email the
 * operator — the launch learning loop. Screenshots attach to the email only.
 */

type Kind = 'feedback' | 'support';

const COPY: Record<Kind, { label: string; title: string; hint: string; placeholder: string }> = {
  feedback: {
    label: '💬 Feedback',
    title: 'Send feedback',
    hint: 'What felt broken, slow or confusing? What would make you come back? Brutal honesty welcome.',
    placeholder: 'I wish the judge would… / When I uploaded screenshots…',
  },
  support: {
    label: '🛟 Support',
    title: 'Need help?',
    hint: 'Describe the problem you hit (paste or attach a screenshot) and we\u2019ll get back to you.',
    placeholder: 'I pasted a problem and got an error: …',
  },
};

interface PendingImage {
  dataUrl: string;
  name: string;
  bytes: number;
}

const MAX_IMAGES = 4;
const MAX_BYTES = 3 * 1024 * 1024; // ~3MB per image

export default function FeedbackSupport({ small = false }: { small?: boolean }) {
  const [open, setOpen] = useState<Kind | null>(null);
  const [message, setMessage] = useState('');
  const [email, setEmail] = useState('');
  const [images, setImages] = useState<PendingImage[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const resetForm = () => {
    setMessage('');
    setEmail('');
    setImages([]);
  };

  const addFiles = (files: FileList | File[]) => {
    const incoming = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (!incoming.length) {
      toast.error('Only image files (PNG/JPEG/WebP) are supported');
      return;
    }
    setImages((prev) => {
      const next = [...prev];
      for (const f of incoming) {
        if (next.length >= MAX_IMAGES) {
          toast.error(`Max ${MAX_IMAGES} screenshots`);
          break;
        }
        if (f.size > MAX_BYTES) {
          toast.error(`Image too large: ${f.name} (${Math.round(f.size / 1024 / 1024)}MB, max ~3MB)`);
          continue;
        }
        const reader = new FileReader();
        // FileReader is async; push synchronously via closure update below
        reader.onload = () => {
          const dataUrl = String(reader.result);
          setImages((cur) =>
            cur.some((im) => im.dataUrl === dataUrl) || cur.length >= MAX_IMAGES
              ? cur
              : [...cur, { dataUrl, name: f.name, bytes: f.size }],
          );
        };
        reader.onerror = () => toast.error(`Could not read ${f.name}`);
        reader.readAsDataURL(f);
        // reserve the slot optimistically so the loop's MAX_IMAGES check counts it
        next.push({ dataUrl: `pending:${f.name}:${Date.now()}`, name: f.name, bytes: f.size });
      }
      return next;
    });
  };

  const removeImage = (dataUrl: string) =>
    setImages((cur) => cur.filter((im) => im.dataUrl !== dataUrl));

  const onPaste = (e: React.ClipboardEvent) => {
    const imgs = Array.from(e.clipboardData.items)
      .filter((it) => it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (imgs.length) {
      e.preventDefault();
      addFiles(imgs);
    }
  };

  const submit = async () => {
    if (!open || message.trim().length < 3) {
      toast.error('Tell us a little more (3+ characters)');
      return;
    }
    setBusy(true);
    try {
      // only send real (read) images — drop any optimistic "pending:" placeholders
      const ready = images.filter((im) => !im.dataUrl.startsWith('pending:')).map((im) => im.dataUrl);
      const res = await sendFeedback({
        kind: open,
        message: message.trim(),
        ...(email.trim() ? { email: email.trim() } : {}),
        page: window.location.pathname,
        ...(ready.length ? { images: ready } : {}),
      });
      const mailNote = res.mailed
        ? ready.length
          ? ` — with ${res.images} screenshot(s)`
          : ''
        : ' — saved; email delivery pending';
      toast.success(
        (open === 'support' ? 'Support request sent' : 'Thanks! Feedback received') + mailNote,
      );
      setOpen(null);
      resetForm();
    } catch (e) {
      toast.error((e as Error).message || 'Could not send — please try again');
    } finally {
      setBusy(false);
    }
  };

  const pill = `rounded-full border border-white/10 px-2.5 py-0.5 text-slate-300 transition hover:border-cyan-400/40 hover:text-cyan-200 ${small ? '' : 'text-sm'}`;

  return (
    <>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setOpen('feedback')} className={pill} title="Tell us what to improve">
          {COPY.feedback.label}
        </button>
        <button type="button" onClick={() => setOpen('support')} className={pill} title="Something broken? Ask for help">
          {COPY.support.label}
        </button>
      </div>

      {open && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={(e) => e.target === e.currentTarget && setOpen(null)}
        >
          <div className="glass max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl p-5">
            <div className="flex items-start justify-between">
              <h3 className="text-base font-bold">{COPY[open].title}</h3>
              <button type="button" onClick={() => setOpen(null)} className="text-slate-400 hover:text-white" aria-label="Close">
                ✕
              </button>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">{COPY[open].hint}</p>
            <textarea
              autoFocus
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onPaste={onPaste}
              placeholder={COPY[open].placeholder}
              rows={5}
              maxLength={4000}
              className="mt-3 w-full resize-none rounded-xl border border-white/10 bg-black/40 p-3 text-sm outline-none placeholder:text-slate-600 focus:border-cyan-400/50"
            />
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="your@email.com (optional — to get a reply)"
              type="email"
              maxLength={200}
              className="mt-2 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-sm outline-none placeholder:text-slate-600 focus:border-cyan-400/50"
            />

            {/* screenshot attachments */}
            <div className="mt-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  disabled={images.length >= MAX_IMAGES}
                  className="rounded-lg border border-white/10 bg-black/30 px-2.5 py-1 text-xs text-slate-300 transition hover:border-cyan-400/40 hover:text-cyan-200 disabled:opacity-40"
                >
                  📎 Attach screenshot
                </button>
                <span className="text-[10px] text-slate-500">
                  or paste (Ctrl/Cmd+V) · up to {MAX_IMAGES}, ~3MB each
                </span>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              {images.length > 0 && (
                <div className="mt-2 grid grid-cols-4 gap-2">
                  {images.map((im, idx) => (
                    <div
                      key={`${im.name}-${idx}`}
                      className="group relative aspect-square overflow-hidden rounded-lg border border-white/10 bg-black/40"
                      title={im.name}
                    >
                      {im.dataUrl.startsWith('pending:') ? (
                        <div className="grid h-full w-full place-items-center text-[10px] text-slate-500">loading…</div>
                      ) : (
                        <img src={im.dataUrl} alt={im.name} className="h-full w-full object-cover" />
                      )}
                      <button
                        type="button"
                        onClick={() => removeImage(im.dataUrl)}
                        className="absolute right-0.5 top-0.5 grid h-4 w-4 place-items-center rounded-full bg-black/70 text-[10px] text-white opacity-0 transition group-hover:opacity-100"
                        aria-label={`Remove ${im.name}`}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="mt-3 flex items-center justify-between">
              <span className="text-[10px] text-slate-500">Goes straight to the builder&apos;s inbox + saved server-side.</span>
              <button
                type="button"
                onClick={submit}
                disabled={busy}
                className="rounded-xl bg-gradient-to-r from-fuchsia-500 to-cyan-400 px-4 py-2 text-sm font-bold text-black transition hover:opacity-90 disabled:opacity-50"
              >
                {busy ? 'Sending…' : 'Send'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
