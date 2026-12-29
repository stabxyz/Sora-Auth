import { NextRequest, NextResponse } from 'next/server';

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

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PASS_PATHS.has(pathname)) return NextResponse.next();
  if (pathname.startsWith('/favicon')) return NextResponse.next();
  if (PASS_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'))) {
    return NextResponse.next();
  }
  const gateActive = Boolean(process.env.DISCORD_BOT_TOKEN);
  if (!gateActive) return NextResponse.next();
  if (req.cookies.get('sa_gate')?.value === 'ok') return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = '/gate';
  if (pathname !== '/') url.searchParams.set('next', pathname);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
