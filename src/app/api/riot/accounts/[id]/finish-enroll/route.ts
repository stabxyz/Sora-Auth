// POST /api/riot/accounts/[id]/finish-enroll — resume a stalled enrollment.
//
// When POST /api/riot/accounts hits a failure at step 3 (verify) or step 5
// (MPS register) it leaves a RiotAccount row with pushState in 'verifying'
// (verify never attempted or never succeeded) or 'failed' (verify or MPS
// rejected us). This endpoint picks up from there using the already-stored
// seed, bearer and — if present — SSO cookies, so we never rotate the
// seed again and the user's mobile authenticator stays in step with the
// stored TOTP secret.
//
// Resume rules:
//   - pushState must be 'verifying' or 'failed'. Any other state → 409.
//   - If pushLastError starts with "MPS " or "fcm ", verify is skipped
//     (it already succeeded last time); we go straight to the MPS retry.
//   - Otherwise verify runs first off the stored seed + bearer. A fresh
//     bearer is minted from the stored SSO cookies when available.
//   - On any failure the row keeps pushState='failed' with pushLastError
//     updated, and the response carries { account, requiresFinish: true }.
//   - On success pushState flips to 'registered' (or 'disabled' when the
//     deploy has no push identity configured).

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
import {
  CookieJar,
  type CookieRecord,
  openBytes,
  openBytesOrNull,
  sealBytes,
  verifyRiotMobile,
  registerMpsDevice,
  mintAccessTokenFromCookies,
  waitForSharedFcmToken,
  notifyAccountAdded,
  fcmConfigured,
  type SsoCookies,
} from '@/lib/riot';
import type { RiotAccount } from '@prisma/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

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

function splitRiotId(id: string): [string, string] {
  const i = id.lastIndexOf('#');
  if (i < 0) return [id, ''];
  return [id.slice(0, i), id.slice(i + 1)];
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

// Verify is the only call that ever needs a jar; MPS is pure bearer.
// Riot's /verify host is api.account.riotgames.com and the SSO cookies
// are set on .riotgames.com, so they attach via host-suffix match.
function jarFromSso(sso: SsoCookies): CookieJar {
  const records: CookieRecord[] = [];
  for (const [name, value] of Object.entries(sso)) {
    if (!value) continue;
    records.push({
      name,
      value,
      domain: 'riotgames.com',
      path: '/',
      secure: true,
    });
  }
  return CookieJar.fromJSON(records);
}

// pushLastError prefixes we set on the enroll path. If the prior failure
// was MPS or fcm, the factor is already verified — don't re-verify.
function priorFailureSkipsVerify(err: string | null): boolean {
  if (!err) return false;
  return err.startsWith('MPS ') || err.startsWith('fcm ');
}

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

    if (acct.pushState !== 'verifying' && acct.pushState !== 'failed') {
      throw new HttpError(409, `nothing to finish: pushState is ${acct.pushState}`);
    }

    // Stored seed, bearer and (maybe-empty) SSO cookies.
    const seed = openBytes<string>(acct.totpSecret as Buffer);
    const storedBearer = openBytes<string>(acct.accessToken as Buffer);
    const sso = openBytesOrNull<SsoCookies>(acct.ssoCookies as Buffer) ?? {};

    // Try to refresh the bearer from SSO before verify. Non-fatal — if
    // the mint fails or we have no cookies, we fall back to the stored
    // one (which may itself have aged out, in which case verify will
    // 401 and we surface a clean 'session expired' message).
    const refreshed =
      Object.keys(sso).length > 0 ? await mintAccessTokenFromCookies(sso) : null;
    const bearer = refreshed || storedBearer;

    const skipVerify = priorFailureSkipsVerify(acct.pushLastError);

    // ── 1) verify, unless prior failure was already past this step ──
    if (!skipVerify) {
      const jar = jarFromSso(sso);
      const vr = await verifyRiotMobile(jar, bearer, seed, acct.device);
      if (!vr.ok) {
        // 401 almost always means the bearer aged out. Say so.
        const expired = vr.status === 401 || vr.status === 403;
        const errMsg = expired
          ? `verify HTTP ${vr.status}: stored session expired, sign in again`
          : `verify HTTP ${vr.status}${vr.text ? `: ${vr.text.slice(0, 160)}` : ''}`;
        const updated = await prisma.riotAccount.update({
          where: { id },
          data: {
            pushState: expired ? 'expired' : 'failed',
            pushLastError: errMsg,
            ...(refreshed ? { accessToken: sealBytes(refreshed) } : {}),
          },
        });
        return Response.json(
          {
            error: errMsg,
            account: serialize(updated),
            requiresFinish: !expired,
            requiresResign: expired,
          },
          { status: 502 },
        );
      }
    }

    // ── 2) register push with MPS ─────────────────────────────────────
    if (!fcmConfigured()) {
      const updated = await prisma.riotAccount.update({
        where: { id },
        data: {
          pushState: 'disabled',
          pushLastError: 'push identity not configured on this deploy',
          ...(refreshed ? { accessToken: sealBytes(refreshed) } : {}),
        },
      });
      return Response.json({ account: serialize(updated), finished: true });
    }

    const fcmToken = await waitForSharedFcmToken(15_000);
    if (!fcmToken) {
      const errMsg = 'fcm service not ready (worker boot timeout)';
      const updated = await prisma.riotAccount.update({
        where: { id },
        data: {
          pushState: 'failed',
          pushLastError: errMsg,
          ...(refreshed ? { accessToken: sealBytes(refreshed) } : {}),
        },
      });
      return Response.json(
        {
          error: errMsg,
          account: serialize(updated),
          requiresFinish: true,
        },
        { status: 503 },
      );
    }

    const reg = await registerMpsDevice(bearer, fcmToken);
    if (!reg.ok && reg.status !== 204) {
      const errMsg = `MPS HTTP ${reg.status}${reg.text ? `: ${reg.text.slice(0, 160)}` : ''}`;
      const updated = await prisma.riotAccount.update({
        where: { id },
        data: {
          pushState: 'failed',
          pushLastError: errMsg,
          ...(refreshed ? { accessToken: sealBytes(refreshed) } : {}),
        },
      });
      return Response.json(
        {
          error: errMsg,
          account: serialize(updated),
          requiresFinish: true,
        },
        { status: 502 },
      );
    }

    const updated = await prisma.riotAccount.update({
      where: { id },
      data: {
        accessToken: sealBytes(bearer),
        pushState: 'registered',
        pushLastSyncAt: new Date(),
        pushLastError: null,
      },
    });

    // Wake the worker so it logs the (now-complete) enrollment immediately.
    void notifyAccountAdded(updated.id);

    return Response.json({ account: serialize(updated), finished: true });
  } catch (e) {
    return jsonError(e);
  }
}
