// Wird nur von der eigenen Freigabeseite (/oauth/authorize) aufgerufen, nachdem sich
// die Person dort im Browser angemeldet und den Zugriff bestätigt hat.
import { NextResponse } from 'next/server';
import { validRedirect } from '@/lib/mcp/redirect';
import { anonClient, baseUrl, readClientId, seal } from '@/lib/mcp/oauth';
export const dynamic = 'force-dynamic';
export async function POST(req: Request) {
  if (req.headers.get('origin') !== baseUrl(req)) return NextResponse.json({ error: 'Ungültige Herkunft.' }, { status: 403 });
  const b = await req.json().catch(() => null) as Record<string, string> | null;
  if (!b) return NextResponse.json({ error: 'Ungültige Anfrage.' }, { status: 400 });
  const client = readClientId(b.client_id);
  if (!client || !client.r.includes(b.redirect_uri) || !validRedirect(b.redirect_uri)) return NextResponse.json({ error: 'Unbekannte Anwendung oder Weiterleitung.' }, { status: 400 });
  if (!b.code_challenge || b.code_challenge_method !== 'S256') return NextResponse.json({ error: 'PKCE (S256) erforderlich.' }, { status: 400 });
  if (!b.access_token || !b.refresh_token) return NextResponse.json({ error: 'Bitte anmelden.' }, { status: 401 });
  const { data, error } = await anonClient().auth.getUser(b.access_token);
  if (error || !data.user) return NextResponse.json({ error: 'Anmeldung ungültig.' }, { status: 401 });
  const code = seal({ t: 'code', at: b.access_token, rt: b.refresh_token, cid: b.client_id, ru: b.redirect_uri, cc: b.code_challenge, exp: Date.now() + 5 * 60_000 });
  const target = new URL(b.redirect_uri); target.searchParams.set('code', code); if (b.state) target.searchParams.set('state', b.state);
  return NextResponse.json({ redirect: target.toString() });
}
