// DELETE /api/riot/accounts/[id] — remove a RiotAccount from this user's
// vault.
//
// Default: drop the row only. Riot still considers the device enrolled
// until the user removes it from account.riotgames.com/security, but push
// approvals stop reaching us as soon as the row is gone because /respond
// needs the stored seed. Related LoginAttempt rows keep working — they
// are nulled via ON DELETE SET NULL.
//
// ?revoke=1: ALSO tell Riot to disable the riotmobile factor server-side
// before deleting the row. Useful when an enrollment landed half-finished
// (pushState 'verifying' / 'failed') — removing the row alone would leave
// Riot thinking a phone it can't actually push to is still a factor.
//   1. Mint a fresh ritoplus access token from the stored SSO cookies.
//   2. GET /account.riotgames.com/ to pick up a csrf-token.
//   3. DELETE /api/mfa/v2/factors/riotmobile.
//   4. Delete the row regardless of whether the revoke call succeeded.
//      If Riot refused, the response says so — the user can also disable
//      the factor from account.riotgames.com/security.

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
import {
  CookieJar,
  type CookieRecord,
  openBytes,
  openBytesOrNull,
  disableRiotMobile,
  mintAccessTokenFromCookies,
  fetchCsrf,
  type SsoCookies,
} from '@/lib/riot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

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

interface RevokeOutcome {
  attempted: boolean;
  ok: boolean;
  reason: string | null;
}

async function tryRevokeOnRiot(
  ssoBlob: Buffer | null,
  storedBearer: string | null,
  storedCsrf: string | null,
): Promise<RevokeOutcome> {
  const sso = ssoBlob ? openBytesOrNull<SsoCookies>(ssoBlob) ?? {} : {};
  const hasCookies = Object.keys(sso).length > 0;

  // Need a jar + bearer + csrf. If the account was a provisional row that
  // never captured SSO cookies, there is no cookie to send, so skip.
  if (!hasCookies && !storedBearer) {
    return { attempted: true, ok: false, reason: 'no stored credentials to revoke with' };
  }

  const jar = jarFromSso(sso);

  // Prefer a freshly minted bearer off SSO (long-lived path); fall back
  // to the stored one when SSO is missing.
  const minted = hasCookies ? await mintAccessTokenFromCookies(sso) : null;
  const effectiveBearer = minted ?? storedBearer;
  if (!effectiveBearer) {
    return { attempted: true, ok: false, reason: 'could not mint a bearer from stored session' };
  }

  // csrf: trust the stored one first (last-good from enroll), fall back
  // to a fresh fetch of /account.riotgames.com/ via the jar.
  let csrf: string | null = storedCsrf;
  if (!csrf && hasCookies) {
    csrf = await fetchCsrf(jar);
  }
  if (!csrf) {
    return { attempted: true, ok: false, reason: 'could not read csrf token' };
  }

  const r = await disableRiotMobile(jar, csrf);
  if (r.ok) {
    return { attempted: true, ok: true, reason: null };
  }
  return {
    attempted: true,
    ok: false,
    reason: `DELETE factor HTTP ${r.status}${r.text ? `: ${r.text.slice(0, 160)}` : ''}`,
  };
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const bad = checkOrigin(req);
    if (bad) return bad;
    const user = await requireUser();
    const { id } = await params;
    const url = new URL(req.url);
    const revoke = url.searchParams.get('revoke') === '1';

    const existing = await prisma.riotAccount.findUnique({ where: { id } });
    if (!existing || existing.userId !== user.id)
      throw new HttpError(404, 'not found');

    let revokeOutcome: RevokeOutcome = { attempted: false, ok: false, reason: null };
    if (revoke) {
      // Open the stored bearer defensively — a mid-enroll row might have
      // a bearer that no longer decrypts (seal key rotated, truncated blob).
      let storedBearer: string | null = null;
      try {
        storedBearer = openBytes<string>(existing.accessToken as Buffer);
      } catch {
        storedBearer = null;
      }
      revokeOutcome = await tryRevokeOnRiot(
        existing.ssoCookies as Buffer,
        storedBearer,
        existing.csrfToken,
      );
    }

    await prisma.riotAccount.delete({ where: { id } });

    if (revoke) {
      return Response.json({
        ok: true,
        revoke: {
          attempted: revokeOutcome.attempted,
          ok: revokeOutcome.ok,
          reason: revokeOutcome.reason,
        },
      });
    }
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
