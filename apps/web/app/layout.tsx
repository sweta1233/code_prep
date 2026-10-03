import type { Metadata } from 'next';
import ToastProvider from '@/components/ToastProvider';
import './globals.css';

export const metadata: Metadata = {
  title: 'CodePrep — paste it. solve it. ship it.',
  description: 'Turn any coding problem — text or screenshots — into a LeetCode-style workspace with a real judge.',
  openGraph: {
    title: 'CodePrep — paste it. solve it. ship it.',
    description: 'Turn any coding problem into a LeetCode-style workspace with a real judge. C++, Python, Java.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'CodePrep — paste it. solve it. ship it.',
    description: 'Turn any coding problem into a LeetCode-style workspace with a real judge.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="font-display bg-ink text-slate-100 antialiased min-h-screen">
        <ToastProvider />
        {children}
      </body>
    </html>
  );
}
