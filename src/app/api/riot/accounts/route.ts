// GET  /api/riot/accounts        → list the caller's RiotAccounts (display fields only)
// POST /api/riot/accounts        → finalize an in-progress sign-in by enrolling
//                                  riotmobile MFA, encrypting the seed + SSO
//                                  cookies, and registering the push device.
//
// POST body: { signinToken, device? }
// The signinToken must be at stage:'ready' (produced by /api/riot/signin,
// /api/riot/captcha or /api/riot/mfa after a successful auth). `device` is
// the phone label shown on Riot's security page; a random pool entry is
// chosen if none is supplied.
//
// The write is one Prisma create with every secret field sealed as an
// AES-GCM Bytes blob via sealBytes(). FCM/MPS registration is best-effort:
// if the push identity isn't configured, or Google refuses, the RiotAccount
// still lands and pushState records the reason.

import { NextRequest } from 'next/server';
import type { RiotAccount, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import {
  CookieJar,
  openBytes,
  sealBytes,
  enableRiotMobile,
  verifyRiotMobile,
  mintRitoplus,
  fetchCsrf,
  readSsoCookies,
  registerMpsDevice,
  randomDeviceName,
  waitForFcm,
  registerFcmDevice,
  fcmConfigured,
  type SsoCookies,
} from '@/lib/riot';
import type { SigninStateBlob } from '@/lib/riot/signin-flow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AccessBlob {
  accessToken: string;
  idToken: string;
}

interface RiotAccountDto {
  id: string;
  riotId: string;
  puuid: string;
  gameName: string;
  tagLine: string;
  device: string;
  pushState: string;
  pushLastSyncAt: string | null;
  pushLastError: string | null;
  createdAt: string;
  updatedAt: string;
}

function serialize(a: RiotAccount): RiotAccountDto {
  const [gameName, tagLine] = splitRiotId(a.riotId);
  return {
    id: a.id,
    riotId: a.riotId,
    puuid: a.puuid,
    gameName,
    tagLine,
    device: a.device,
    pushState: a.pushState,
    pushLastSyncAt: a.pushLastSyncAt ? a.pushLastSyncAt.toISOString() : null,
    pushLastError: a.pushLastError,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

function splitRiotId(id: string): [string, string] {
  const i = id.lastIndexOf('#');
  if (i < 0) return [id, ''];
  return [id.slice(0, i), id.slice(i + 1)];
}

export async function GET(): Promise<Response> {
  try {
    const user = await requireUser();
    const rows = await prisma.riotAccount.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'asc' },
    });
    return Response.json({
      accounts: rows.map(serialize),
      pushAvailable: fcmConfigured(),
    });
  } catch (e) {
    return jsonError(e);
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const user = await requireUser();
    const body = (await req.json().catch(() => ({}))) as {
      signinToken?: string;
      device?: string;
    };
    const signinToken = (body.signinToken || '').toString();
    if (!signinToken) throw new HttpError(400, 'signinToken required');
    const deviceLabel = ((body.device || '').toString().trim() || randomDeviceName()).slice(0, 80);

    const session = await prisma.signinSession.findUnique({ where: { id: signinToken } });
    if (!session || session.userId !== user.id)
      throw new HttpError(404, 'signin session not found');
    if (session.expiresAt.getTime() < Date.now())
      throw new HttpError(410, 'signin session expired');
    if (session.stage !== 'ready')
      throw new HttpError(409, `signin session is at stage ${session.stage}`);
    if (!session.accessToken) throw new HttpError(409, 'signin session missing access token');
    if (!session.puuid || !session.riotId)
      throw new HttpError(409, 'signin session missing identity');

    // Guard: refuse if this puuid is already enrolled (by anyone).
    const already = await prisma.riotAccount.findUnique({ where: { puuid: session.puuid } });
    if (already) {
      if (already.userId !== user.id)
        throw new HttpError(409, 'this Riot account is already enrolled elsewhere');
      throw new HttpError(409, 'this Riot account is already in your vault');
    }

    const state = openBytes<SigninStateBlob>(session.cookieJar as Buffer);
    const access = openBytes<AccessBlob>(session.accessToken as Buffer);
    const jar = CookieJar.fromJSON(state.jar);
    const csrf = session.csrfToken || (await fetchCsrf(jar));
    if (!csrf) throw new HttpError(502, 'could not read csrf token from account page');

    // 1) enable riotmobile → provisional TOTP seed
    const en = await enableRiotMobile(jar, csrf);
    if (!en.ok || !en.secret) {
      throw new HttpError(502, `riotmobile enable failed (HTTP ${en.status})`);
    }
    const seed = en.secret;

    // 2) verify with a live SHA-256 OTP. verify needs the ritoplus Bearer.
    //    Prefer a freshly minted token (the one captured at auth-time can be
    //    rejected here because Riot binds it to the embedded flow); fall back
    //    to the stored one if the mint fails.
    const minted = await mintRitoplus(jar);
    const verifyToken = minted?.accessToken || access.accessToken;
    const vr = await verifyRiotMobile(jar, verifyToken, seed, deviceLabel);
    if (!vr.ok) {
      throw new HttpError(502, `riot rejected the enrollment (HTTP ${vr.status})`);
    }

    // 3) capture long-lived SSO cookies so we can re-mint access tokens
    //    later without another sign-in.
    const sso = readSsoCookies(jar);

    // 4) attempt push registration. Non-fatal — account still lands if FCM is
    //    unavailable or MPS refuses.
    let pushState = 'pending';
    let pushLastError: string | null = null;
    let pushLastSyncAt: Date | null = null;
    let riotDeviceToken: Buffer | null = null;
    let fcmAndroidId: Buffer | null = null;
    let fcmSecurityToken: Buffer | null = null;

    if (fcmConfigured()) {
      const fcmToken = await waitForFcm();
      if (!fcmToken) {
        pushState = 'failed';
        pushLastError = 'fcm service not ready';
      } else {
        const trinity = await registerFcmDevice();
        const regToken = minted?.accessToken || verifyToken;
        const reg = await registerMpsDevice(regToken, fcmToken);
        if (reg.ok || reg.status === 204) {
          pushState = 'registered';
          pushLastSyncAt = new Date();
          riotDeviceToken = sealBytes(fcmToken);
          if (trinity.androidId) fcmAndroidId = sealBytes(trinity.androidId);
          if (trinity.securityToken) fcmSecurityToken = sealBytes(trinity.securityToken);
        } else {
          pushState = 'failed';
          pushLastError = `MPS HTTP ${reg.status}${reg.text ? `: ${reg.text.slice(0, 160)}` : ''}`;
        }
      }
    } else {
      pushState = 'disabled';
      pushLastError = 'push identity not configured on this deploy';
    }

    const finalAccess = minted?.accessToken || access.accessToken;
    const finalId = minted?.idToken || access.idToken;

    const data: Prisma.RiotAccountUncheckedCreateInput = {
      userId: user.id,
      riotId: session.riotId,
      puuid: session.puuid,
      device: deviceLabel,
      accessToken: sealBytes(finalAccess),
      refreshToken: finalId ? sealBytes(finalId) : null,
      ssoCookies: sealBytes(sso as Record<string, string>),
      totpSecret: sealBytes(seed),
      fcmAndroidId,
      fcmSecurityToken,
      riotDeviceToken,
      csrfToken: csrf,
      pushState,
      pushLastSyncAt,
      pushLastError,
    };
    const created = await prisma.riotAccount.create({ data });

    await prisma.signinSession.delete({ where: { id: session.id } }).catch(() => {});

    return Response.json({ account: serialize(created) });
  } catch (e) {
    return jsonError(e);
  }
}
