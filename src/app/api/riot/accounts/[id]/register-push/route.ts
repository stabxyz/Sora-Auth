// POST /api/riot/accounts/[id]/register-push — re-register the account's
// push device with Riot's MPS. Uses the stored SSO cookies to mint a fresh
// ritoplus access token (no new sign-in), the current FCM token, and PUTs
// /mps/v1/app/riotmobile-mfa/device. Updates pushState / pushLastError on
// the row so the UI can surface a "re-sign in" CTA when the stored cookies
// no longer mint a token.

import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import {
  openBytes,
  sealBytes,
  mintAccessTokenFromCookies,
  registerMpsDevice,
  waitForFcm,
  registerFcmDevice,
  fcmConfigured,
  type SsoCookies,
} from '@/lib/riot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;
    const acct = await prisma.riotAccount.findUnique({ where: { id } });
    if (!acct || acct.userId !== user.id) throw new HttpError(404, 'not found');

    if (!fcmConfigured()) {
      await prisma.riotAccount.update({
        where: { id },
        data: { pushState: 'disabled', pushLastError: 'push identity not configured' },
      });
      return Response.json({ pushState: 'disabled', pushLastError: 'push identity not configured' });
    }

    const fcmToken = await waitForFcm();
    if (!fcmToken) {
      await prisma.riotAccount.update({
        where: { id },
        data: { pushState: 'failed', pushLastError: 'fcm service not ready' },
      });
      return Response.json({ pushState: 'failed', pushLastError: 'fcm service not ready' });
    }

    const sso = openBytes<SsoCookies>(acct.ssoCookies as Buffer);
    const accessToken = await mintAccessTokenFromCookies(sso);
    if (!accessToken) {
      await prisma.riotAccount.update({
        where: { id },
        data: { pushState: 'expired', pushLastError: 'stored session expired, sign in again' },
      });
      return Response.json({ pushState: 'expired', pushLastError: 'stored session expired' });
    }

    const reg = await registerMpsDevice(accessToken, fcmToken);
    if (reg.ok || reg.status === 204) {
      const trinity = await registerFcmDevice();
      await prisma.riotAccount.update({
        where: { id },
        data: {
          accessToken: sealBytes(accessToken),
          riotDeviceToken: sealBytes(fcmToken),
          fcmAndroidId: trinity.androidId ? sealBytes(trinity.androidId) : null,
          fcmSecurityToken: trinity.securityToken ? sealBytes(trinity.securityToken) : null,
          pushState: 'registered',
          pushLastSyncAt: new Date(),
          pushLastError: null,
        },
      });
      return Response.json({ pushState: 'registered' });
    }

    const errorMsg = `MPS HTTP ${reg.status}${reg.text ? `: ${reg.text.slice(0, 160)}` : ''}`;
    await prisma.riotAccount.update({
      where: { id },
      data: { pushState: 'failed', pushLastError: errorMsg },
    });
    return Response.json({ pushState: 'failed', pushLastError: errorMsg });
  } catch (e) {
    return jsonError(e);
  }
}
