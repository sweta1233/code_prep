import { ImageResponse } from 'next/og';

export const runtime = 'edge';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OGImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'linear-gradient(135deg, #0f0a1e 0%, #1a1035 50%, #0d1f2d 100%)',
          padding: '60px',
        }}
      >
        {/* Top badge */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            background: 'rgba(255,255,255,0.06)',
            border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: '16px',
            padding: '12px 28px',
            marginBottom: '40px',
          }}
        >
          <div
            style={{
              width: '36px',
              height: '36px',
              borderRadius: '10px',
              background: 'linear-gradient(135deg, #a855f7, #06b6d4)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <span style={{ fontSize: '20px', color: 'white' }}>{'</>'}</span>
          </div>
          <span style={{ fontSize: '24px', color: '#e2e8f0', fontWeight: 600 }}>CodePrep</span>
        </div>

        {/* Main heading */}
        <div
          style={{
            fontSize: '72px',
            fontWeight: 700,
            color: 'white',
            textAlign: 'center',
            lineHeight: 1.1,
            marginBottom: '24px',
          }}
        >
          paste it. solve it.
        </div>
        <div
          style={{
            fontSize: '72px',
            fontWeight: 700,
            background: 'linear-gradient(90deg, #a855f7, #06b6d4)',
            backgroundClip: 'text',
            WebkitBackgroundClip: 'text',
            color: 'transparent',
            textAlign: 'center',
            lineHeight: 1.1,
            marginBottom: '32px',
          }}
        >
          ship it.
        </div>

        {/* Subtitle */}
        <div
          style={{
            fontSize: '28px',
            color: '#94a3b8',
            textAlign: 'center',
            maxWidth: '800px',
            lineHeight: 1.4,
          }}
        >
          Turn any coding problem into a LeetCode-style workspace with a real judge.
        </div>

        {/* Bottom tags */}
        <div style={{ display: 'flex', gap: '16px', marginTop: '48px' }}>
          {['C++ / Python / Java', 'Monaco Editor', 'Hidden Tests', 'Free & Open'].map((tag) => (
            <div
              key={tag}
              style={{
                padding: '8px 20px',
                borderRadius: '999px',
                border: '1px solid rgba(255,255,255,0.12)',
                background: 'rgba(255,255,255,0.04)',
                fontSize: '18px',
                color: '#cbd5e1',
              }}
            >
              {tag}
            </div>
          ))}
        </div>
      </div>
    ),
    { ...size },
  );
}
