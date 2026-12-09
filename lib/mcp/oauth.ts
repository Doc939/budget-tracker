// Zustandslose OAuth-Hilfen für die MCP-Anbindung.
// Schlüssel kommt ausschließlich aus der Prozess-/Provider-Umgebung (MCP_OAUTH_SECRET, mind. 32 Zeichen).
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

function secret(): Buffer {
  const value = process.env.MCP_OAUTH_SECRET;
  if (!value || value.length < 32) throw new Error('MCP_OAUTH_SECRET fehlt oder ist zu kurz.');
  return createHash('sha256').update(value).digest();
}
const b64 = (buf: Buffer) => buf.toString('base64url');

export function sign(payload: string): string { return b64(createHmac('sha256', secret()).update(payload).digest()); }
export function seal(data: object): string {
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', secret(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return b64(Buffer.concat([iv, cipher.getAuthTag(), body]));
}
export function unseal<T>(token: string): T | null {
  try {
    const raw = Buffer.from(token, 'base64url'); const decipher = createDecipheriv('aes-256-gcm', secret(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')) as T;
  } catch { return null; }
}

// Client-Registrierung ohne Datenbank: client_id = Daten + HMAC.
export interface ClientInfo { r: string[]; n: string }
export function validRedirect(uri: string): boolean {
  try { const u = new URL(uri); return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)); } catch { return false; }
}
export function makeClientId(info: ClientInfo): string { const payload = b64(Buffer.from(JSON.stringify(info))); return `${payload}.${sign(payload)}`; }
export function readClientId(clientId: string): ClientInfo | null {
  const [payload, mac] = (clientId || '').split('.');
  if (!payload || !mac) return null;
  const expected = Buffer.from(sign(payload)); const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as ClientInfo; } catch { return null; }
}
export const pkceS256 = (verifier: string) => b64(createHash('sha256').update(verifier).digest());

export function supabaseConfig() {
  const url = process.env.SUPABASE_URL; const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error('Supabase-Konfiguration fehlt.');
  return { url, key };
}
export function anonClient() { const { url, key } = supabaseConfig(); return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }); }
export function userClient(accessToken: string) {
  const { url, key } = supabaseConfig();
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${accessToken}` } } });
}
export const baseUrl = (req: Request) => { const u = new URL(req.url); const host = req.headers.get('x-forwarded-host') || u.host; const proto = req.headers.get('x-forwarded-proto') || u.protocol.replace(':', ''); return `${proto}://${host}`; };
