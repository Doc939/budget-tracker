import { NextResponse } from 'next/server';
import { anonClient, pkceS256, readClientId, seal, unseal } from '@/lib/mcp/oauth';
export const dynamic = 'force-dynamic';
const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, authorization', 'Cache-Control': 'no-store' };
export const OPTIONS = () => new NextResponse(null, { status: 204, headers });
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status, headers });
interface CodeData { t: 'code'; at: string; rt: string; cid: string; ru: string; cc: string; exp: number }
interface RefreshData { t: 'refresh'; rt: string; cid: string }

async function params(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get('content-type') || '';
  if (type.includes('application/json')) return await req.json().catch(() => ({}));
  return Object.fromEntries(new URLSearchParams(await req.text()));
}
function issue(accessToken: string, expiresIn: number, refreshToken: string, cid: string) {
  return NextResponse.json({ access_token: accessToken, token_type: 'Bearer', expires_in: expiresIn, refresh_token: seal({ t: 'refresh', rt: refreshToken, cid } satisfies RefreshData), scope: 'budget' }, { headers });
}
export async function POST(req: Request) {
  const p = await params(req);
  if (!p.client_id || !readClientId(p.client_id)) return fail('invalid_client', 401);
  if (p.grant_type === 'authorization_code') {
    const code = unseal<CodeData>(p.code || '');
    if (!code || code.t !== 'code' || code.exp < Date.now() || code.cid !== p.client_id || code.ru !== p.redirect_uri) return fail('invalid_grant');
    if (!p.code_verifier || pkceS256(p.code_verifier) !== code.cc) return fail('invalid_grant');
    // Eigene, vom Browser unabhängige Sitzung: sofort erneuern, damit der Code-Inhalt verbraucht ist.
    const { data, error } = await anonClient().auth.refreshSession({ refresh_token: code.rt });
    if (error || !data.session) return fail('invalid_grant');
    return issue(data.session.access_token, data.session.expires_in, data.session.refresh_token, code.cid);
  }
  if (p.grant_type === 'refresh_token') {
    const r = unseal<RefreshData>(p.refresh_token || '');
    if (!r || r.t !== 'refresh' || r.cid !== p.client_id) return fail('invalid_grant');
    const { data, error } = await anonClient().auth.refreshSession({ refresh_token: r.rt });
    if (error || !data.session) return fail('invalid_grant');
    return issue(data.session.access_token, data.session.expires_in, data.session.refresh_token, r.cid);
  }
  return fail('unsupported_grant_type');
}
