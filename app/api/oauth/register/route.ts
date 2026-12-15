import { NextResponse } from 'next/server';
import { makeClientId } from '@/lib/mcp/oauth';
import { validRedirect } from '@/lib/mcp/redirect';
export const dynamic = 'force-dynamic';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
export const OPTIONS = () => new NextResponse(null, { status: 204, headers: cors });
export async function POST(req: Request) {
  const body = await req.json().catch(() => null) as { redirect_uris?: unknown; client_name?: unknown } | null;
  const uris = Array.isArray(body?.redirect_uris) ? body!.redirect_uris.filter((u): u is string => typeof u === 'string') : [];
  if (!uris.length || uris.length > 5 || !uris.every(validRedirect)) return NextResponse.json({ error: 'invalid_redirect_uri' }, { status: 400, headers: cors });
  const name = typeof body?.client_name === 'string' ? body.client_name.slice(0, 80) : 'KI-Chat';
  const client_id = makeClientId({ r: uris, n: name });
  return NextResponse.json({ client_id, client_name: name, redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, { status: 201, headers: cors });
}
