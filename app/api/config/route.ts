import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
export async function GET() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return NextResponse.json({ error: 'Die Verbindung zur Datenbank ist noch nicht eingerichtet.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  if (!key.startsWith('sb_publishable_')) return NextResponse.json({ error: 'Ungültige öffentliche Datenbank-Konfiguration.' }, { status: 503 });
  return NextResponse.json({ url, key }, { headers: { 'Cache-Control': 'no-store' } });
}
