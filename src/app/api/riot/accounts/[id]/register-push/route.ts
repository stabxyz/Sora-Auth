// POST /api/riot/accounts/[id]/register-push — re-register the account's
// push device with Riot's MPS. Uses the stored SSO cookies to mint a fresh
// ritoplus access token (no new sign-in), the current FCM token, and PUTs
// /mps/v1/app/riotmobile-mfa/device. Updates pushState / pushLastError on
// the row so the UI can surface a "re-sign in" CTA when the stored cookies
// no longer mint a token.

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
import {
  openBytes,
  sealBytes,
  mintAccessTokenFromCookies,
  registerMpsDevice,
  waitForSharedFcmToken,
  fcmConfigured,
  type SsoCookies,
} from '@/lib/riot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const bad = checkOrigin(req);
    if (bad) return bad;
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

    // Shared-receiver model: one FCM token per deploy, owned by the
    // worker. We just hand Riot the current token; no per-account
    // credentials to write.
    const fcmToken = await waitForSharedFcmToken(15_000);
    if (!fcmToken) {
      await prisma.riotAccount.update({
        where: { id },
        data: {
          pushState: 'failed',
          pushLastError: 'fcm service not ready (worker boot timeout)',
        },
      });
      return Response.json({
        pushState: 'failed',
        pushLastError: 'fcm service not ready',
      });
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
      await prisma.riotAccount.update({
        where: { id },
        data: {
          accessToken: sealBytes(accessToken),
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
