// Prüfung der Rücksprungadresse einer KI-App. Ohne Node-Abhängigkeit, weil auch die Freigabeseite im Browser sie braucht.
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];
const BLOCKED = ['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'filesystem:', 'about:', 'view-source:', 'ftp:', 'ws:', 'wss:', 'intent:'];

/** https, http nur auf dem eigenen Gerät, sonst eigene App-Adressen wie `cursor://` (RFC 8252). */
export function validRedirect(uri: string): boolean {
  if (typeof uri !== 'string' || uri.length > 500) return false;
  try {
    const u = new URL(uri);
    if (u.username || u.password || u.hash) return false;
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:') return LOCAL.includes(u.hostname);
    return !BLOCKED.includes(u.protocol) && /^[a-z][a-z0-9+.-]+:\/\//i.test(uri);
  } catch { return false; }
}
/** Lesbares Ziel für die Freigabeseite. */
export const redirectTarget = (uri: string) => { const u = new URL(uri); return u.protocol === 'https:' ? u.host : u.protocol === 'http:' ? 'ein Programm auf diesem Gerät' : `die App „${u.protocol.slice(0, -1)}“`; };
