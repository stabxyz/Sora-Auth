// FCM helpers for the web service.
//
// Architecture: ONE Firebase device per deploy. The standalone worker
// (worker/index.ts) owns the single PushReceiver, maintains its MCS
// socket, and persists its credentials + token into the FcmDevice
// singleton row (id:"singleton"). The web service only READS that row.
//
// This module used to spin an in-process receiver — that's gone. Two
// receivers for the same credentials produce two different Google
// device registrations and Riot's real pushes land on only one of
// them, so the duplicate always lost the race. Keep one. Keep it in
// the worker.
//
// Public surface:
//   - fcmConfigured()           env check — all RIOT_PUSH_* present
//   - getSharedFcmToken()       the current token, or null
//   - waitForSharedFcmToken()   poll up to maxMs for first-boot
//   - notifyAccountAdded(id)    pg_notify wake-up for the worker

import { prisma } from '@/lib/db';

interface FcmConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  messagingSenderId: string;
  bundleId: string;
  androidCert: string;
}

function loadConfig(): FcmConfig | null {
  const e = process.env;
  const cfg: FcmConfig = {
    projectId: e.RIOT_PUSH_PROJECT_ID || '',
    appId: e.RIOT_PUSH_APP_ID || '',
    apiKey: e.RIOT_PUSH_API_KEY || '',
    messagingSenderId: e.RIOT_PUSH_SENDER_ID || '',
    bundleId: e.RIOT_PUSH_BUNDLE_ID || '',
    androidCert: e.RIOT_PUSH_ANDROID_CERT || '',
  };
  for (const v of Object.values(cfg)) if (!v) return null;
  return cfg;
}

export function fcmConfigured(): boolean {
  return !!loadConfig();
}

/** Read the shared FCM token the worker has produced, or null if the
 *  worker hasn't registered a Google device yet. */
export async function getSharedFcmToken(): Promise<string | null> {
  try {
    const row = await prisma.fcmDevice.findUnique({
      where: { id: 'singleton' },
      select: { token: true },
    });
    const t = row?.token ?? null;
    return t && t.length > 0 ? t : null;
  } catch {
    return null;
  }
}

/** Wait up to maxMs for the shared FCM token to exist. First boot of
 *  the worker service can take 5–12s against Google, and enroll needs
 *  the token to call Riot's MPS PUT. Polls every 500 ms. */
export async function waitForSharedFcmToken(
  maxMs: number = 15_000,
): Promise<string | null> {
  const deadline = Date.now() + maxMs;
  const first = await getSharedFcmToken();
  if (first) return first;
  while (Date.now() < deadline) {
    await new Promise<void>((r) => setTimeout(r, 500));
    const t = await getSharedFcmToken();
    if (t) return t;
  }
  return null;
}

/** Fire pg_notify('riot_account_added', <riotAccountId>) so the worker
 *  logs the enrollment event without waiting for its 15 s poll. The
 *  channel is a literal (pg_notify's identifier arg can't be
 *  parameterized), the payload is parameterized. Non-fatal — enroll
 *  already succeeded by the time we call this. */
export async function notifyAccountAdded(riotAccountId: string): Promise<void> {
  try {
    await prisma.$executeRaw`SELECT pg_notify('riot_account_added', ${riotAccountId})`;
  } catch (e) {
    console.error('[riot-fcm] notifyAccountAdded failed', e);
  }
}
