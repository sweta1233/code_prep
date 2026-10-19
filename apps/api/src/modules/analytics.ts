/**
 * Live-presence tracker for the homepage "X people online" counter.
 *
 * Purely in-memory and ephemeral on purpose: presence is a rolling window, not
 * something worth persisting. Each client pings with its persistent device UUID
 * on load and every ~30s; we record the last-seen timestamp per UUID. A visitor
 * counts as "live" while their last ping is within PRESENCE_WINDOW_MS, so
 * closing a tab drops them off within a minute.
 *
 * Deduped by device UUID (same id the total-visitor counter uses), so one
 * person with several tabs open still counts as one live user.
 */

const PRESENCE_WINDOW_MS = 75_000; // a hair over the 30s heartbeat x2, tolerates one missed beat

const lastSeen = new Map<string, number>();

/** Record a heartbeat for a device. */
export function touch(id: string): void {
  lastSeen.set(id, Date.now());
}

/** Number of distinct devices seen within the presence window. */
export function liveCount(): number {
  const cutoff = Date.now() - PRESENCE_WINDOW_MS;
  let n = 0;
  for (const t of lastSeen.values()) if (t >= cutoff) n++;
  return n;
}

// Sweep stale entries so the Map can't grow unbounded over a long uptime.
// Unref'd so this timer never keeps the process alive in tests/shutdown.
const sweeper = setInterval(() => {
  const cutoff = Date.now() - PRESENCE_WINDOW_MS;
  for (const [id, t] of lastSeen) if (t < cutoff) lastSeen.delete(id);
}, 30_000);
sweeper.unref?.();
