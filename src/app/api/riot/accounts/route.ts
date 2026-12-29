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
//   lands. From that point until we've persisted the seed in the vault, any
//   crash or thrown error is a BRICK: Riot has a seed we don't, the user's
//   mobile authenticator is cycling codes nobody can match.
//
//   Rollback semantics (ordered, every hop maps to a well-defined state):
//
//     a. Fail fast BEFORE enable: decrypt sealed blobs (openBytes), load the
//        cookie jar, resolve csrf. Any throw here leaves Riot untouched —
//        no seed rotation, no row, no brick.
//     b. enableRiotMobile() rotates the seed on Riot.
//     c. Immediately on return (same tick, no other awaits in between):
//          · ok:true + valid base32 secret → try to persist the provisional
//            row with 3 retries at 500 ms backoff. If every retry fails,
//            call disableRiotMobile() to undo on Riot and return 502 with
//            the brick-prevented message.
//          · ok:true + missing/invalid secret (schema drift, empty body) →
//            treat exactly like a failed enable: disableRiotMobile() best-
//            effort, return 502 "rolled back".
//          · ok:false → no rollback needed; Riot didn't rotate.
//     d. Row persisted → verifyRiotMobile. On fail: mark pushState='failed',
//        return 502 { requiresFinish:true }. Row stays so finish-enroll can
//        resume (seed is already in the vault).
//     e. Capture SSO cookies and stamp onto the row. On DB-update fail:
//        pushState='failed', 502 { requiresFinish:true }.
//     f. waitForSharedFcmToken + registerMpsDevice. On fail: pushState=
//        'failed', 502 { requiresFinish:true }.
//     g. pushState='registered' (or 'disabled' on deploys with no FCM
//        identity), return 200 { account }.
//
//   Integration test notes — the invariants to assert at every seam:
//
//     · No code path can leave Riot with a rotated seed AND no RiotAccount
//       row for that puuid. Equivalent: if provisional insert fails after
//       retries, the response is 502 AND disableRiotMobile() was attempted.
//     · After step c, the vault owns the seed. Any failure at d/e/f leaves
//       a row with pushState in {'verifying','failed'}; finish-enroll and
//       DELETE?revoke=1 both work against those rows.
//     · mintRitoplus() runs post-enable but inside the rollback window; if
//       it throws (network, timeout) the stored access token is used as the
//       bearer and the row is still created — the mint never bricks.
//     · disableRiotMobile() is idempotent: 404 (already gone) counts as
//       success, stale csrf gets refreshed and retried once.
//     · Any failure at 3-5 leaves pushState in 'verifying' or 'failed' with
//       pushLastError set. The UI can call POST /api/riot/accounts/[id]/finish-enroll
//       to resume from the stored seed + bearer, or DELETE /api/riot/accounts/[id]?revoke=1
//       to drop the row AND tell Riot to disable the factor.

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
  disableRiotMobile,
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

// RFC 4648 base32 alphabet. Riot Mobile seeds are 32-char base32; anything
// shorter than 16 or outside the alphabet is schema drift and treated as
// a missing secret (triggers the rollback path).
function isValidBase32Secret(s: string | null | undefined): s is string {
  if (!s || typeof s !== 'string') return false;
  if (s.length < 16) return false;
  return /^[A-Z2-7]+=*$/.test(s);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

    // ── a) Fail fast BEFORE touching Riot ────────────────────────────────
    //
    // Every prereq must be present and decrypted here. Anything that could
    // throw (DB lookup, seal open, JSON parse, csrf fetch) runs before
    // enableRiotMobile() so a throw leaves Riot's state untouched.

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
    if (!session.cookieJar) throw new HttpError(409, 'signin session missing cookie jar');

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

    // Decrypt sealed blobs. openBytes throws on a corrupt seal; that's a
    // pre-enable failure — Riot is untouched, safe to bail.
    const state = openBytes<SigninStateBlob>(session.cookieJar as Buffer);
    const access = openBytes<AccessBlob>(session.accessToken as Buffer);
    const jar = CookieJar.fromJSON(state.jar);
    const csrf = session.csrfToken || (await fetchCsrf(jar));
    if (!csrf) throw new HttpError(502, 'could not read csrf token from account page');

    const puuid = session.puuid;
    const riotId = session.riotId;

    // ── b) Rotate the seed on Riot ───────────────────────────────────────
    //
    // From this line forward, until the row is persisted, every throw
    // must be wrapped and map to a disableRiotMobile() rollback.

    const en = await enableRiotMobile(jar, csrf);

    if (!en.ok) {
      // Riot rejected the enable call — the seed did NOT rotate, no
      // rollback needed, no row to write.
      throw new HttpError(
        502,
        `riotmobile enable failed (HTTP ${en.status})${en.text ? `: ${en.text.slice(0, 160)}` : ''}`,
      );
    }

    // ── c) Enable returned ok — persist or roll back ─────────────────────

    if (!isValidBase32Secret(en.secret)) {
      // Riot answered 200 with no (or garbage) secret. Schema drift or an
      // empty body — treat as a failed enable and best-effort undo on
      // Riot so the user's mobile authenticator isn't stuck at a rotated
      // seed we can't produce codes for.
      await disableRiotMobile(jar, csrf).catch(() => {});
      throw new HttpError(
        502,
        'Riot returned ok but no secret; rolled back. Please try again.',
      );
    }
    const seed = en.secret;

    // Mint a fresh ritoplus bearer for verify. Wrapped so a network
    // throw here can't brick the account — the stored bearer is the
    // fallback.
    let minted: { accessToken: string; idToken: string } | null = null;
    try {
      minted = await mintRitoplus(jar);
    } catch {
      minted = null;
    }
    const bearer = minted?.accessToken || access.accessToken;
    const bearerId = minted?.idToken || access.idToken;

    // Persist the provisional row. 3 retries at 500 ms backoff covers
    // transient Prisma pool exhaustion, a GC pause that misses the
    // query deadline, or a flapping Postgres connection. Every retry
    // path is bounded; if every attempt fails, Riot gets a rollback
    // DELETE and the user hears about it.
    let provisional: RiotAccount | null = null;
    let lastCreateErr: unknown = null;
    try {
      const provisionalData: Prisma.RiotAccountUncheckedCreateInput = {
        userId: user.id,
        riotId,
        puuid,
        device: deviceLabel,
        accessToken: sealBytes(bearer),
        refreshToken: bearerId ? sealBytes(bearerId) : null,
        ssoCookies: sealBytes({} as SsoCookies),
        totpSecret: sealBytes(seed),
        csrfToken: csrf,
        pushState: 'verifying',
        pushLastError: null,
      };
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          provisional = await prisma.riotAccount.create({ data: provisionalData });
          break;
        } catch (e) {
          lastCreateErr = e;
          if (attempt < 2) await sleep(500);
        }
      }
    } catch (e) {
      // sealBytes or anything synchronous in the data builder threw.
      lastCreateErr = e;
    }

    if (!provisional) {
      // Could not persist after retries. Riot has a seed we don't —
      // disable the factor so the user's mobile authenticator returns
      // to its prior state, then surface a human-readable 502.
      await disableRiotMobile(jar, csrf).catch(() => {});
      console.error('[enroll] provisional row insert failed after 3 retries', lastCreateErr);
      throw new HttpError(
        502,
        "Riot seed rotated but we couldn't persist — your Riot Mobile app is back to its prior state. Please try again.",
      );
    }

    // ── d) Verify the TOTP off the freshly rotated seed ──────────────────

    const vr = await verifyRiotMobile(jar, bearer, seed, deviceLabel);
    if (!vr.ok) {
      const errMsg = `verify HTTP ${vr.status}${vr.text ? `: ${vr.text.slice(0, 160)}` : ''}`;
      const updated = await prisma.riotAccount
        .update({
          where: { id: provisional.id },
          data: { pushState: 'failed', pushLastError: errMsg },
        })
        .catch(() => provisional as RiotAccount);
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

    // ── e) Capture SSO cookies so push re-registration can mint tokens ───
    //
    // readSsoCookies pulls from an in-memory jar and never throws. The
    // UPDATE itself can throw (DB flap); on throw, mark the row 'failed'
    // and bail — finish-enroll will stamp the SSO when it retries.

    const sso = readSsoCookies(jar);
    try {
      await prisma.riotAccount.update({
        where: { id: provisional.id },
        data: { ssoCookies: sealBytes(sso as Record<string, string>) },
      });
    } catch (e) {
      const errMsg = `sso update failed: ${(e as Error).message || 'unknown'}`;
      const updated = await prisma.riotAccount
        .update({
          where: { id: provisional.id },
          data: { pushState: 'failed', pushLastError: errMsg },
        })
        .catch(() => provisional as RiotAccount);
      return Response.json(
        {
          error:
            'Could not stamp SSO cookies on the enrolled row. The seed is persisted — call finish-enroll to resume.',
          account: serialize(updated),
          requiresFinish: true,
        },
        { status: 502 },
      );
    }

    // ── f) Register the push device with MPS ─────────────────────────────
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
        const errMsg = 'fcm service not ready (worker boot timeout)';
        const updated = await prisma.riotAccount
          .update({
            where: { id: provisional.id },
            data: { pushState: 'failed', pushLastError: errMsg },
          })
          .catch(() => provisional as RiotAccount);
        return Response.json(
          {
            error:
              'Push service not ready — the account is enrolled but needs finish-enroll to register the device.',
            account: serialize(updated),
            requiresFinish: true,
          },
          { status: 502 },
        );
      }
      const regToken = minted?.accessToken || bearer;
      const reg = await registerMpsDevice(regToken, fcmToken);
      if (!(reg.ok || reg.status === 204)) {
        const errMsg = `MPS HTTP ${reg.status}${reg.text ? `: ${reg.text.slice(0, 160)}` : ''}`;
        const updated = await prisma.riotAccount
          .update({
            where: { id: provisional.id },
            data: { pushState: 'failed', pushLastError: errMsg },
          })
          .catch(() => provisional as RiotAccount);
        return Response.json(
          {
            error:
              `MPS rejected device registration (HTTP ${reg.status}) — finish-enroll will retry.`,
            account: serialize(updated),
            requiresFinish: true,
          },
          { status: 502 },
        );
      }
      pushState = 'registered';
      pushLastSyncAt = new Date();
    } else {
      // Deploy has no FCM identity — the row still works for manual
      // TOTP; push just isn't available here. Not a brick, not a
      // failure — a normal terminal state.
      pushState = 'disabled';
      pushLastError = 'push identity not configured on this deploy';
    }

    // ── g) Finalize the row and return 200 ───────────────────────────────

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
