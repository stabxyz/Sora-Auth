import { NextRequest, NextResponse } from 'next/server';

// Public paths — always pass the Discord gate check:
const PASS_PATHS = new Set([
  '/robots.txt',
  '/sitemap.xml',
  '/manifest.webmanifest',
  '/apple-touch-icon.png',
  '/apple-touch-icon-precomposed.png',
]);
const PASS_PREFIXES = [
  '/gate',
  '/api/gate',
  '/api/health',
  '/api/relay/ingest',
  '/api/relay/pending',
  '/api/relay/ack',
  '/_next',
];

// Session-authenticated API prefixes. These are NEVER public — the route
// handlers themselves call requireUser() — but when the Discord gate is
// unpassed we answer with a 401 JSON instead of a 307 to the gate HTML,
// so API callers (fetch from the SPA) see a structured error.
const SESSION_AUTH_API_PREFIXES = [
  '/api/riot',
  '/api/accounts',
  '/api/vault',
  '/api/me',
  '/api/backup',
  '/api/login-attempts',
  '/api/admin',
  '/api/auth',
  '/api/valorant',
];

function isPrefixMatch(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PASS_PATHS.has(pathname)) return NextResponse.next();
  if (pathname.startsWith('/favicon')) return NextResponse.next();
  if (PASS_PREFIXES.some((p) => isPrefixMatch(pathname, p))) {
    return NextResponse.next();
  }
  const gateActive = Boolean(process.env.DISCORD_BOT_TOKEN);
  if (!gateActive) return NextResponse.next();
  if (req.cookies.get('sa_gate')?.value === 'ok') return NextResponse.next();

  // API clients get a JSON 401 rather than a redirect to the gate HTML.
  if (SESSION_AUTH_API_PREFIXES.some((p) => isPrefixMatch(pathname, p))) {
    return new NextResponse(JSON.stringify({ error: 'gate required' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }

  const url = req.nextUrl.clone();
  url.pathname = '/gate';
  if (pathname !== '/') url.searchParams.set('next', pathname);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
