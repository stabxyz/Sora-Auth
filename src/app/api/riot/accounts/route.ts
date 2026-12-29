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
// Enroll contract — NEVER brick an account:
//
//   Riot rotates the TOTP seed the moment /mfa/v2/factors/riotmobile/enable
//   lands. If we crash between that call and the vault INSERT, the user has
//   no row to look at AND a mobile authenticator they can't produce codes
//   for — a permanent brick until they factory-reset the factor on Riot's
//   security page. So the row goes in FIRST:
//
//     1. enableRiotMobile()                 → rotate the seed on Riot
//     2. prisma.riotAccount.create()        → provisional row, pushState='verifying'
//     3. verifyRiotMobile()                 → on fail, mark 'failed', return a
//                                              recoverable error and keep the row
//     4. readSsoCookies() + update          → non-fatal, stamp whatever jar gave us
//     5. registerMpsDevice() + update       → on fail, mark 'failed' but return
//                                              the account (register-push retries)
//     6. pushState → 'registered' on success
//
//   Any failure at 3-5 leaves pushState in 'verifying' or 'failed' with
//   pushLastError set. The UI can call POST /api/riot/accounts/[id]/finish-enroll
//   to resume from the stored seed + bearer, or DELETE /api/riot/accounts/[id]?revoke=1
//   to drop the row AND tell Riot to disable the factor.

import { NextRequest } from 'next/server';
import type { RiotAccount, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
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
  waitForSharedFcmToken,
  notifyAccountAdded,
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
    const bad = checkOrigin(req);
    if (bad) return bad;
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

    // Guard: refuse if this puuid is already represented in the vault.
    const already = await prisma.riotAccount.findUnique({ where: { puuid: session.puuid } });
    if (already) {
      if (already.userId !== user.id)
        throw new HttpError(409, 'this Riot account is already enrolled elsewhere');
      // Same user, previous enroll stalled mid-flight. Point them at the
      // recovery endpoint instead of rotating a fresh seed on top of the
      // stored one (which would turn their mobile authenticator to junk).
      if (already.pushState === 'verifying' || already.pushState === 'failed') {
        return Response.json(
          {
            error:
              'this Riot account has a partial enrollment on file — call POST /api/riot/accounts/' +
              already.id +
              '/finish-enroll to resume, or DELETE with ?revoke=1 to roll back on Riot',
            account: serialize(already),
            requiresFinish: true,
          },
          { status: 409 },
        );
      }
      throw new HttpError(409, 'this Riot account is already in your vault');
    }

    const state = openBytes<SigninStateBlob>(session.cookieJar as Buffer);
    const access = openBytes<AccessBlob>(session.accessToken as Buffer);
    const jar = CookieJar.fromJSON(state.jar);
    const csrf = session.csrfToken || (await fetchCsrf(jar));
    if (!csrf) throw new HttpError(502, 'could not read csrf token from account page');

    // ── 1) rotate the seed on Riot ───────────────────────────────────────
    const en = await enableRiotMobile(jar, csrf);
    if (!en.ok || !en.secret) {
      // Never created a row: safe to bail. Riot's state did not change.
      throw new HttpError(502, `riotmobile enable failed (HTTP ${en.status})`);
    }
    const seed = en.secret;

    // Pick a bearer for verify. Prefer a freshly minted ritoplus token (the
    // one captured at auth-time can be rejected because Riot binds it to
    // the embedded flow); fall back to the stored one if the mint fails.
    const minted = await mintRitoplus(jar);
    const bearer = minted?.accessToken || access.accessToken;
    const bearerId = minted?.idToken || access.idToken;

    // ── 2) write the provisional row BEFORE anything else can fail ──────
    //
    // Seeding ssoCookies with an empty object is fine: finish-enroll and
    // the revoke path both tolerate missing SSO (they skip the mint). The
    // bearer gets sealed too, so finish-enroll has something to retry
    // verify with even if the signin session is gone.
    const provisionalData: Prisma.RiotAccountUncheckedCreateInput = {
      userId: user.id,
      riotId: session.riotId,
      puuid: session.puuid,
      device: deviceLabel,
      accessToken: sealBytes(bearer),
      refreshToken: bearerId ? sealBytes(bearerId) : null,
      ssoCookies: sealBytes({} as SsoCookies),
      totpSecret: sealBytes(seed),
      csrfToken: csrf,
      pushState: 'verifying',
      pushLastError: null,
    };
    const provisional = await prisma.riotAccount.create({ data: provisionalData });

    // ── 3) verify the TOTP off the freshly rotated seed ─────────────────
    const vr = await verifyRiotMobile(jar, bearer, seed, deviceLabel);
    if (!vr.ok) {
      const errMsg = `verify HTTP ${vr.status}${vr.text ? `: ${vr.text.slice(0, 160)}` : ''}`;
      const updated = await prisma.riotAccount.update({
        where: { id: provisional.id },
        data: { pushState: 'failed', pushLastError: errMsg },
      });
      return Response.json(
        {
          error:
            'Riot rejected the enrollment verify step. The seed was already rotated: ' +
            'click Retry to finish, or Remove to roll back on Riot.',
          account: serialize(updated),
          requiresFinish: true,
        },
        { status: 502 },
      );
    }

    // ── 4) capture SSO cookies so push re-registration can mint tokens ──
    //
    // Non-fatal: readSsoCookies pulls from an in-memory jar and never
    // throws. If the jar is missing a cookie, the row keeps the empty
    // placeholder and register-push flips to pushState='expired' later.
    const sso = readSsoCookies(jar);
    await prisma.riotAccount.update({
      where: { id: provisional.id },
      data: { ssoCookies: sealBytes(sso as Record<string, string>) },
    });

    // ── 5) register the push device with MPS ────────────────────────────
    //
    // Under the shared-receiver model, every RiotAccount on this deploy
    // hands Riot the SAME FCM token — the one the worker owns in the
    // FcmDevice singleton. The PUT to MPS tells Riot "send this
    // account's pushes to this token". No per-account FCM credentials
    // are minted or stored; the puuid in the push payload is what
    // disambiguates at receive time.
    let pushState = 'pending';
    let pushLastError: string | null = null;
    let pushLastSyncAt: Date | null = null;

    if (fcmConfigured()) {
      // Wait up to 15 s for the worker to produce the shared token on
      // first boot. On a warm deploy the first call returns instantly.
      const fcmToken = await waitForSharedFcmToken(15_000);
      if (!fcmToken) {
        pushState = 'failed';
        pushLastError = 'fcm service not ready (worker boot timeout)';
      } else {
        const regToken = minted?.accessToken || bearer;
        const reg = await registerMpsDevice(regToken, fcmToken);
        if (reg.ok || reg.status === 204) {
          pushState = 'registered';
          pushLastSyncAt = new Date();
        } else {
          pushState = 'failed';
          pushLastError = `MPS HTTP ${reg.status}${reg.text ? `: ${reg.text.slice(0, 160)}` : ''}`;
        }
      }
    } else {
      pushState = 'disabled';
      pushLastError = 'push identity not configured on this deploy';
    }

    const finalAccess = minted?.accessToken || bearer;
    const finalId = minted?.idToken || bearerId;

    // riotDeviceToken / fcmAndroidId / fcmSecurityToken are vestigial
    // under the shared-receiver model — don't write them. The schema
    // keeps the columns for backward compatibility with older rows.
    const updateData: Prisma.RiotAccountUncheckedUpdateInput = {
      accessToken: sealBytes(finalAccess),
      refreshToken: finalId ? sealBytes(finalId) : null,
      pushState,
      pushLastSyncAt,
      pushLastError,
    };
    const updated = await prisma.riotAccount.update({
      where: { id: provisional.id },
      data: updateData,
    });

    await prisma.signinSession.delete({ where: { id: session.id } }).catch(() => {});

    // Wake the worker so it logs the enrollment immediately. Non-
    // blocking — the 15 s fallback poll catches any missed NOTIFY.
    void notifyAccountAdded(updated.id);

    return Response.json({ account: serialize(updated) });
  } catch (e) {
    return jsonError(e);
  }
}
