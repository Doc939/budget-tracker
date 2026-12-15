'use client';
import { useEffect, useState } from 'react';
import { COIN_PARTS, ICON_GREEN } from './PwaIconArtwork';

const SHORTEST = 1400, LONGEST = 4000; // Millisekunden seit dem Öffnen der Seite

/** Startanimation: Die Münzteile gleiten zusammen und bleiben stehen, bis die App geladen ist. */
export function Splash({ ready }: { ready: boolean }) {
  const [out, setOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setOut(true), Math.max(0, (ready ? SHORTEST : LONGEST) - performance.now()));
    return () => clearTimeout(timer);
  }, [ready]);
  return (
    <div className={out ? 'splash out' : 'splash'} aria-hidden="true">
      <svg viewBox="0 0 100 100" style={{ background: ICON_GREEN }}>
        {COIN_PARTS.map(part => <path key={part.d} d={part.d} fill="#fff" fillOpacity={part.opacity} />)}
      </svg>
    </div>
  );
}
