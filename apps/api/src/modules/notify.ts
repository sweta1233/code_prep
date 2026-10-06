import { config } from '../config.js';

/**
 * Feedback/support email fan-out.
 *
 * Submissions ALWAYS persist in Postgres (feedback table) — email is a
 * notification layer, never the system of record. Without SMTP creds the
 * module degrades to console logging so `npm run dev` on a bare laptop
 * still exercises the full path. Prod uses a Gmail App Password
 * (Google account → 2-Step Verification → App passwords), never the real
 * account password.
 */

export interface FeedbackImage {
  /** original file name, used as the attachment name in the email */
  filename: string;
  /** image MIME type, e.g. image/png */
  contentType: string;
  /** raw bytes as base64 (no data-URL prefix) */
  base64: string;
}

export interface FeedbackEntry {
  kind: 'feedback' | 'support';
  message: string;
  email?: string;
  page?: string;
  createdAt: string;
  /** screenshots the user attached — emailed, never stored in the DB row */
  images?: FeedbackImage[];
}

const smtpConfigured = () =>
  Boolean(config.feedback.smtp.host && config.feedback.smtp.user && config.feedback.smtp.pass);

export async function notifyFeedback(entry: FeedbackEntry): Promise<boolean> {
  const imgCount = entry.images?.length ?? 0;
  if (!smtpConfigured()) {
    console.log(`[feedback] (no SMTP configured — stored only) ${entry.kind}: ${entry.message.slice(0, 120)}${imgCount ? ` [+${imgCount} image(s) dropped]` : ''}`);
    return false;
  }
  try {
    // lazy import so the app boots without the package configured
    const { default: nodemailer } = await import('nodemailer');
    const transport = nodemailer.createTransport({
      host: config.feedback.smtp.host,
      port: config.feedback.smtp.port,
      secure: config.feedback.smtp.port === 465,
      auth: { user: config.feedback.smtp.user, pass: config.feedback.smtp.pass },
    });
    const subject = entry.kind === 'support' ? '🛟 CodePrep support request' : '💬 CodePrep feedback';
    await transport.sendMail({
      from: `"CodePrep" <${config.feedback.smtp.user}>`,
      to: config.feedback.to,
      replyTo: entry.email || undefined,
      subject,
      text: `${entry.message}\n\n— from ${entry.email || '(anonymous)'}\npage: ${entry.page || '(unknown)'}\nat: ${entry.createdAt}${imgCount ? `\nattachments: ${imgCount} screenshot(s)` : ''}`,
      ...(imgCount
        ? {
            attachments: entry.images!.map((img) => ({
              filename: img.filename,
              content: Buffer.from(img.base64, 'base64'),
              contentType: img.contentType,
            })),
          }
        : {}),
    });
    return true;
  } catch (err) {
    // never fail the user's submission because of mail — the row is already saved
    console.warn(`[feedback] email failed (stored anyway): ${(err as Error).message.slice(0, 200)}`);
    return false;
  }
}
