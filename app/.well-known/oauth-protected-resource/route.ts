import { NextResponse } from 'next/server';
import { baseUrl } from '@/lib/mcp/oauth';
export const dynamic = 'force-dynamic';
export function GET(req: Request) {
  const base = baseUrl(req);
  return NextResponse.json({ resource: `${base}/api/mcp`, authorization_servers: [base], bearer_methods_supported: ['header'], scopes_supported: ['budget'] }, { headers: { 'Access-Control-Allow-Origin': '*' } });
}
