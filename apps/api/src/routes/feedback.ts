import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { dbEnabled, getPool } from '../db/client.js';
import { notifyFeedback, type FeedbackEntry, type FeedbackImage } from '../modules/notify.js';

/**
 * Feedback & support intake — the launch learning loop.
 *
 * Every submission persists in the feedback table (system of record) and is
 * additionally emailed to the operator when SMTP is configured. Mail failure
 * never loses an entry; DB failure (in-memory dev mode) still delivers mail.
 *
 * Screenshots ride ONLY in the email (attachments) — they are never written to
 * the DB row, so the system of record stays lean and image bytes are not
 * stored server-side. A data-URL string like "data:image/png;base64,AAAA" is
 * accepted and split into contentType + base64.
 */

// only real image MIME types, and a conservative per-image size ceiling
// (base64 inflates ~33%, so ~4MB of text ≈ ~3MB image).
const imageSchema = z
  .string()
  .max(6_000_000, 'image too large (max ~3MB)')
  .transform((s) => {
    const m = /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(s.trim());
    if (!m) throw new z.ZodError([{ code: 'custom', path: [], message: 'image must be a data URL' }]);
    return { contentType: m[1].toLowerCase(), base64: m[2] } as unknown as string;
  });

const feedbackRequestSchema = z.object({
  kind: z.enum(['feedback', 'support']),
  message: z.string().trim().min(3, 'tell us a little more').max(4000),
  email: z.string().trim().email().max(200).optional().or(z.literal('')),
  page: z.string().trim().max(200).optional(),
  images: z.array(imageSchema).max(4, 'max 4 images').optional(),
});

// in-memory mirror for DB-disabled dev mode (bounded — this is a firehose-proof buffer)
const memory: FeedbackEntry[] = [];

export async function feedbackRoutes(app: FastifyInstance) {
  // Fastify's default JSON body limit is 1MB; base64 screenshots blow past that.
  // 30MB covers up to 4 × ~6MB data URLs with JSON overhead.
  app.post('/api/feedback', { bodyLimit: 30_000_000 }, async (req, reply) => {
    const parsed = feedbackRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid feedback payload' });
    }
    const images: FeedbackImage[] = (parsed.data.images ?? []).map((raw, i) => {
      const { contentType, base64 } = raw as unknown as { contentType: string; base64: string };
      const ext = contentType.split('/')[1]?.split('+')[0] ?? 'png';
      return { filename: `screenshot-${i + 1}.${ext}`, contentType, base64 };
    });
    const entry: FeedbackEntry = {
      kind: parsed.data.kind,
      message: parsed.data.message,
      ...(parsed.data.email ? { email: parsed.data.email } : {}),
      ...(parsed.data.page ? { page: parsed.data.page } : {}),
      createdAt: new Date().toISOString(),
      // images go to the mailer only — kept off `entryForDb` below
      ...(images.length ? { images } : {}),
    };

    if (dbEnabled()) {
      // persist WITHOUT the base64 payloads (lean row; screenshots live in email)
      const { images: _drop, ...entryForDb } = entry;
      await getPool()!.query('INSERT INTO feedback (data) VALUES ($1)', [JSON.stringify(entryForDb)]);
    } else {
      memory.push(entry);
      if (memory.length > 200) memory.shift();
    }

    const mailed = await notifyFeedback(entry);
    return { ok: true, mailed, images: images.length };
  });
}
