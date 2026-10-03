'use client';

import { useEffect, useState } from 'react';
import { API_URL } from '@/lib/api';

export type HealthStatus = 'online' | 'offline' | 'checking';

export function useApiHealth(intervalMs = 30_000): HealthStatus {
  const [status, setStatus] = useState<HealthStatus>('checking');

  useEffect(() => {
    let aborted = false;
    const check = async () => {
      try {
        const res = await fetch(`${API_URL}/api/health`, { signal: AbortSignal.timeout(5000) });
        if (!aborted) setStatus(res.ok ? 'online' : 'offline');
      } catch {
        if (!aborted) setStatus('offline');
      }
    };
    void check();
    const t = setInterval(check, intervalMs);
    return () => { aborted = true; clearInterval(t); };
  }, [intervalMs]);

  return status;
}
