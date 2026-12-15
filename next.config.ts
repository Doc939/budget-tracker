import type { NextConfig } from 'next';
const config: NextConfig = {
  poweredByHeader: false,
  turbopack: { root: process.cwd() },
  // Viele KI-Apps fragen die OAuth-Angaben mit angehängtem Pfad ab (RFC 9728/8414).
  async rewrites() {
    return [
      { source: '/.well-known/oauth-protected-resource/api/mcp', destination: '/.well-known/oauth-protected-resource' },
      { source: '/.well-known/oauth-authorization-server/api/mcp', destination: '/.well-known/oauth-authorization-server' },
      { source: '/mcp', destination: '/api/mcp' }
    ];
  },
  async headers() {
    return [{ source: '/(.*)', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      { key: 'Content-Security-Policy', value: `default-src 'self'; script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://*.supabase.co wss://*.supabase.co; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` }
    ] }];
  }
};
export default config;
