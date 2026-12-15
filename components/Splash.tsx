import { COIN_PARTS, ICON_GREEN } from './PwaIconArtwork';

/** Startanimation: Die Münzteile gleiten zusammen, dann erscheint die App. Nur CSS, hält das Laden nicht auf. */
export function Splash() {
  return (
    <div className="splash" aria-hidden="true">
      <svg viewBox="0 0 100 100" style={{ background: ICON_GREEN }}>
        {COIN_PARTS.map(part => <path key={part.d} d={part.d} fill="#fff" fillOpacity={part.opacity} />)}
      </svg>
    </div>
  );
}
