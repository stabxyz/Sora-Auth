// Healthcheck. Reports whether the deploy's shared FCM token is live.
// The receiver itself lives in the worker service; this route only
// reads the FcmDevice row.

import { fcmConfigured, getSharedFcmToken } from '@/lib/riot/fcm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const configured = fcmConfigured();
  const token = configured ? await getSharedFcmToken() : null;
  return Response.json({
    ok: true,
    ts: Date.now(),
    fcm: {
      configured,
      token: token ? 'ready' : 'cold',
    },
  });
}
