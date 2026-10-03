'use client';

import { Toaster } from 'react-hot-toast';

export default function ToastProvider() {
  return (
    <Toaster
      position="top-right"
      toastOptions={{
        duration: 4000,
        style: {
          background: 'rgba(15, 15, 30, 0.95)',
          color: '#e2e8f0',
          border: '1px solid rgba(255,255,255,0.1)',
          borderRadius: '12px',
          fontSize: '14px',
        },
        success: { iconTheme: { primary: '#34d399', secondary: '#0f0f1e' } },
        error: { duration: 6000, iconTheme: { primary: '#fb7185', secondary: '#0f0f1e' } },
      }}
    />
  );
}
