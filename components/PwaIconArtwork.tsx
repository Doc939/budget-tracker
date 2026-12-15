// Symbol der Sakinly-Familie: Akzentfläche und flaches weißes Zeichen in drei Helligkeiten.
// Grün #059669 ist die Sakinly-Farbe für Budget. Das Zeichen liegt im sicheren Bereich für Android-Masken.
const GREEN = '#059669';

/** rounded: für Browser und Anmeldeseite. Ohne Rundung schneiden iOS und Android die Form selbst zu. */
export function PwaIconArtwork({ rounded = false }: { rounded?: boolean }) {
  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', background: GREEN, borderRadius: rounded ? '22.5%' : 0 }}>
      <svg width="100%" height="100%" viewBox="0 0 100 100">
        <path d="M48 23.5V76.5A26.5 26.5 0 0 1 48 23.5Z" fill="#fff" />
        <path d="M53 23.5A26.5 26.5 0 0 1 79 47.5H53Z" fill="#fff" fillOpacity="0.55" />
        <path d="M53 52.5H79A26.5 26.5 0 0 1 53 76.5Z" fill="#fff" fillOpacity="0.8" />
      </svg>
    </div>
  );
}
