'use client';

import { useEffect, useState } from 'react';
import { pingStats, type StatsResponse } from '@/lib/api';

/**
 * Drives the homepage visitor counters. Pings the API on mount and every
 * intervalMs (heartbeat = "I'm live"), reading back both numbers from each
 * response. Pauses while the tab is hidden to save requests, and refreshes
 * immediately when it becomes visible again. Fails silently — a dead API just
 * leaves the last-known (or zero) numbers, never an error state on the landing.
 */
export function useVisitorStats(intervalMs = 30_000): StatsResponse {
  const [stats, setStats] = useState<StatsResponse>({ live: 0, total: 0 });

  useEffect(() => {
    let aborted = false;
    const beat = async () => {
      try {
        const res = await pingStats();
        if (!aborted) setStats(res);
      } catch {
        /* offline / rate-limited — keep last-known numbers */
      }
    };
    beat();
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') beat();
    }, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') beat();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      aborted = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [intervalMs]);

  return stats;
}
