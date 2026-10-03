'use client';

import { useEffect } from 'react';
import Link from 'next/link';

export default function WorkspaceError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[Workspace Error]', error);
  }, [error]);

  return (
    <div className="grid min-h-screen place-items-center px-6">
      <div className="glass max-w-md p-8 text-center">
        <div className="text-4xl">💥</div>
        <h2 className="mt-4 text-xl font-bold text-slate-100">Workspace crashed</h2>
        <p className="mt-2 text-sm text-slate-400">
          {error.message || 'Something went wrong loading this problem.'}
        </p>
        <p className="mt-1 text-xs text-slate-500">
          If the server restarted, in-memory workspaces are wiped — create a new one.
        </p>
        <div className="mt-6 flex items-center justify-center gap-3">
          <button
            onClick={reset}
            className="rounded-xl bg-gradient-to-r from-fuchsia-600 to-cyan-500 px-5 py-2 text-sm font-bold text-white transition hover:-translate-y-px"
          >
            Retry
          </button>
          <Link
            href="/"
            className="rounded-xl border border-white/10 px-5 py-2 text-sm text-slate-300 transition hover:bg-white/5"
          >
            New workspace
          </Link>
        </div>
      </div>
    </div>
  );
}
