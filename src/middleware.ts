import { NextRequest, NextResponse } from 'next/server';

const PASS_PREFIXES = ['/gate', '/api/gate', '/api/health', '/_next', '/favicon'];

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PASS_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'))) {
    return NextResponse.next();
  }
  if (!process.env.SITE_PASSWORD) return NextResponse.next();
  const gate = req.cookies.get('sa_gate')?.value;
  if (gate === 'ok') return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = '/gate';
  if (pathname !== '/') url.searchParams.set('next', pathname);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
