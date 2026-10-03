import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="grid min-h-screen place-items-center px-6">
      <div className="glass max-w-md p-8 text-center">
        <div className="text-5xl font-bold gradient-text">404</div>
        <h2 className="mt-4 text-xl font-bold text-slate-100">Page not found</h2>
        <p className="mt-2 text-sm text-slate-400">
          This workspace may have been cleared (the server was restarted) or the URL is incorrect.
        </p>
        <Link
          href="/"
          className="mt-6 inline-block rounded-xl bg-gradient-to-r from-fuchsia-600 to-cyan-500 px-6 py-2.5 text-sm font-bold text-white transition hover:-translate-y-px"
        >
          Create a new workspace
        </Link>
      </div>
    </div>
  );
}
