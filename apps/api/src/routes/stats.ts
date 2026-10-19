import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { store } from '../db/store.js';
import { touch, liveCount } from '../modules/analytics.js';

/**
 * Homepage live/total visitor counters.
 *
 * The client sends a lightweight heartbeat (its persistent device UUID) on load
 * and every ~30s. Each ping:
 *   1. refreshes presence (drives the "live now" count), and
 *   2. registers the device once (drives the persisted "total visitors" count).
 *
 * The response carries both numbers so the UI never needs a second request.
 * Deduped by device UUID, so one person = one visitor no matter how many tabs.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const pingSchema = z.object({
  visitorId: z.string().regex(UUID_RE, 'invalid visitor id'),
});

export async function statsRoutes(app: FastifyInstance) {
  // Heartbeat + fetch both numbers. Rate limit is 30/min/IP globally; a 30s
  // heartbeat is 2/min, so a whole NAT behind one IP still fits comfortably.
  app.post('/api/stats/ping', async (req, reply) => {
    const parsed = pingSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid payload' });
    }
    touch(parsed.data.visitorId);
    store.recordVisitor(parsed.data.visitorId);
    return { live: liveCount(), total: store.totalVisitors() };
  });

  // Read-only snapshot (no heartbeat) — handy for widgets that only poll.
  app.get('/api/stats', async () => ({ live: liveCount(), total: store.totalVisitors() }));
}
