// Healthcheck. Also warms the FCM listener singleton so pushes start
// flowing right after the deploy is probed by Railway/upstream.

import { ensureFcm, getFcmToken, fcmConfigured } from '@/lib/riot/fcm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): Response {
  // Fire-and-forget: ensureFcm() is a singleton, so repeated calls after
  // the first are cheap (return the cached token promise). No await so
  // the probe answers immediately.
  if (fcmConfigured()) {
    ensureFcm().catch((e) => {
      console.error('[health] ensureFcm failed', e);
    });
  }
  return Response.json({
    ok: true,
    ts: Date.now(),
    fcm: {
      configured: fcmConfigured(),
      token: getFcmToken() ? 'ready' : 'cold',
    },
  });
}
