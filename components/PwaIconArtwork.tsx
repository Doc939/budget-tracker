export function PwaIconArtwork() {
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#1e2a4a',
        borderRadius: '22%',
      }}
    >
      <svg width="70%" height="70%" viewBox="0 0 100 100">
        <circle cx="50" cy="50" r="44" fill="#e0a526" />
        <circle cx="50" cy="50" r="36" fill="#f5c542" stroke="#c88a12" strokeWidth="3" />
        <path
          d="M64 34a20 20 0 1 0 0 32M28 45h26M28 55h26"
          fill="none"
          stroke="#1e2a4a"
          strokeWidth="7"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}
