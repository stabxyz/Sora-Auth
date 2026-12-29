// Shared Origin check for mutating API routes.
//
// Browser-issued mutating requests reliably carry an Origin header. Missing
// or cross-host Origin on a POST/DELETE is refused with 403. Same-site
// browser CSRF is already blocked by sameSite=lax cookies; this closes the
// non-browser cookie-replay surface (a stolen cookie replayed from a tool
// that forges a different Origin or omits it).

import type { NextRequest } from 'next/server';

export function checkOrigin(req: NextRequest): Response | null {
  const host = req.headers.get('host');
  const origin = req.headers.get('origin');
  if (!origin || !host) {
    return Response.json({ error: 'bad origin' }, { status: 403 });
  }
  try {
    const o = new URL(origin).host;
    if (o !== host) {
      return Response.json({ error: 'bad origin' }, { status: 403 });
    }
  } catch {
    return Response.json({ error: 'bad origin' }, { status: 403 });
  }
  return null;
}
