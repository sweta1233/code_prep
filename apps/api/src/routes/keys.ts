import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createKey, listKeys, revokeKey } from '../modules/apiKeys.js';

/**
 * Key management for the public /api/v1 surface.
 *
 * Protected by a single operator secret (ADMIN_TOKEN env) rather than user
 * accounts — this is a personal cloud service, not a multi-tenant platform.
 * Without ADMIN_TOKEN the endpoints honestly answer 503 instead of being open.
 */

const createSchema = z.object({
  label: z.string().trim().max(60).default('default'),
});

function adminGate(req: FastifyRequest, reply: FastifyReply): FastifyReply | null {
  const token = process.env.ADMIN_TOKEN ?? '';
  if (!token) {
    return reply.code(503).send({ error: 'API key management is disabled — set ADMIN_TOKEN on the server.' });
  }
  if (String(req.headers['x-admin-token'] ?? '') !== token) {
    return reply.code(401).send({ error: 'Invalid admin token' });
  }
  return null;
}

export async function keyRoutes(app: FastifyInstance) {
  // Mint a new key. The secret is shown exactly once.
  app.post('/api/keys', async (req, reply) => {
    const denied = adminGate(req, reply);
    if (denied) return denied;
    const parsed = createSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid payload' });
    }
    const { id, secret } = await createKey(parsed.data.label);
    return {
      ok: true,
      id,
      apiKey: secret,
      note: 'Store it now — it is shown only once. Use as: Authorization: Bearer <apiKey> on /api/v1/*',
    };
  });

  // List keys (metadata only — hashes/secrets never leave the server).
  app.get('/api/keys', async (req, reply) => {
    const denied = adminGate(req, reply);
    if (denied) return denied;
    return { ok: true, keys: listKeys() };
  });

  // Revoke by id.
  app.delete('/api/keys/:id', async (req, reply) => {
    const denied = adminGate(req, reply);
    if (denied) return denied;
    const { id } = req.params as { id: string };
    const gone = await revokeKey(id);
    if (!gone) return reply.code(404).send({ error: 'Key not found' });
    return { ok: true, revoked: id };
  });
}
