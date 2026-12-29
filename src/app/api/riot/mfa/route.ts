// POST /api/riot/mfa — submit the 6-digit email MFA code.
// Body: { signinToken, code }.
// On success: advances the SigninSession to stage='ready' and returns
// { signinToken, stage:'ready', riotId, puuid }. The UI then calls
// POST /api/riot/accounts to enroll + register push.
//
// Fail cap: a FailureCounter keyed on signinToken counts every Riot 4xx
// (auth_failure + rate_limited) across /captcha and /mfa. After
// MAX_MFA_ATTEMPTS the SigninSession is deleted and 429 is returned,
// forcing the attacker to restart the whole signin flow (which is already
// per-user rate-limited by /api/riot/signin).

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
import {
  recordMfaFailure,
  clearMfaFailures,
  MAX_MFA_ATTEMPTS,
  recordUserMfaFailure,
  clearUserMfaFailures,
  getUserMfaFailureCount,
  MAX_USER_MFA_ATTEMPTS,
} from '@/lib/rate-limit';
import { CookieJar, submitMfaCode, openBytes } from '@/lib/riot';
import { finalizeReady, type SigninStateBlob } from '@/lib/riot/signin-flow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function failOnce(
  signinToken: string,
  userId: string,
  username: string,
  now: number,
): Promise<{ sessionCount: number; userLimited: boolean }> {
  // Per-session counter: hard cap keyed on the signinToken itself.
  const sessionCount = recordMfaFailure(signinToken, now);
  // Per-user counter: survives SigninSession destruction so a cycling
  // attacker can't reset their guess budget by starting a fresh signin.
  const userResult = recordUserMfaFailure(userId, username);
  // Either counter tripping drops the SigninSession row — the signin
  // flow has to restart, and the per-user counter above keeps the
  // restart from resetting the guess budget.
  if (sessionCount >= MAX_MFA_ATTEMPTS || userResult.limited) {
    await prisma.signinSession
      .delete({ where: { id: signinToken } })
      .catch(() => {});
    clearMfaFailures(signinToken);
  }
  return { sessionCount, userLimited: userResult.limited };
}

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const bad = checkOrigin(req);
    if (bad) return bad;
    const user = await requireUser();
    const body = (await req.json().catch(() => ({}))) as {
      signinToken?: string;
      code?: string;
    };
    const signinToken = (body.signinToken || '').toString();
    const code = (body.code || '').toString().trim();
    if (!signinToken || !code)
      throw new HttpError(400, 'signinToken and code required');
    if (!/^\d{4,10}$/.test(code)) throw new HttpError(400, 'code must be digits');

    const session = await prisma.signinSession.findUnique({ where: { id: signinToken } });
    if (!session || session.userId !== user.id) throw new HttpError(404, 'signin session not found');
    if (session.expiresAt.getTime() < Date.now())
      throw new HttpError(410, 'signin session expired');
    if (session.stage !== 'mfa')
      throw new HttpError(409, `signin session is at stage ${session.stage}`);

    const state = openBytes<SigninStateBlob>(session.cookieJar as Buffer);
    const jar = CookieJar.fromJSON(state.jar);

    // Per-user MFA cap — independent of signinToken so cycling signins
    // can't reset it. Checked here before we spend a Riot call.
    if (
      getUserMfaFailureCount(user.id, state.username) >= MAX_USER_MFA_ATTEMPTS
    ) {
      await prisma.signinSession
        .delete({ where: { id: session.id } })
        .catch(() => {});
      clearMfaFailures(signinToken);
      throw new HttpError(
        429,
        'too many mfa attempts for this account, try again later',
      );
    }

    const result = await submitMfaCode(jar, code);

    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const now = Date.now();
    // mfa stage has no password on the blob (dropped by /signin when the
     // flow moved to 'mfa'). Keep it out here too — finalizeReady will
     // persist its own password-less blob.
    const nextState: SigninStateBlob = {
      username: state.username,
      jar: jar.toJSON(),
    };

    if (result.stage === 'auth_failure') {
      const { sessionCount, userLimited } = await failOnce(
        signinToken,
        user.id,
        state.username,
        now,
      );
      if (userLimited) {
        throw new HttpError(
          429,
          'too many mfa attempts for this account, try again later',
        );
      }
      if (sessionCount >= MAX_MFA_ATTEMPTS) {
        throw new HttpError(429, 'too many failed mfa attempts, start over');
      }
      throw new HttpError(401, result.message || 'bad mfa code');
    }
    if (result.stage === 'rate_limited') {
      const { sessionCount, userLimited } = await failOnce(
        signinToken,
        user.id,
        state.username,
        now,
      );
      if (userLimited) {
        throw new HttpError(
          429,
          'too many mfa attempts for this account, try again later',
        );
      }
      if (sessionCount >= MAX_MFA_ATTEMPTS) {
        throw new HttpError(429, 'too many failed mfa attempts, start over');
      }
      throw new HttpError(
        429,
        `riot rate-limited us, retry in ${Math.ceil(result.retryAfterMs / 1000)}s`,
      );
    }
    if (result.stage === 'error') {
      throw new HttpError(502, `riot auth error (HTTP ${result.status})`);
    }
    if (result.stage === 'need_captcha' || result.stage === 'need_mfa') {
      throw new HttpError(409, `unexpected stage from mfa submit: ${result.stage}`);
    }

    // ok → finalize into a fresh ready session row, then drop this one.
    await prisma.signinSession.delete({ where: { id: session.id } }).catch(() => {});
    clearMfaFailures(signinToken);
    // Successful MFA clears the cross-session guess budget for this
    // (localUser, riotUsername) — the attacker couldn't have guessed it,
    // so the counter is doing its job and the real owner gets a fresh slate.
    clearUserMfaFailures(user.id, state.username);
    const { session: next, riotId, puuid } = await finalizeReady(
      user.id,
      nextState,
      result.accessToken,
      result.idToken,
      expiresAt,
    );
    return Response.json({
      signinToken: next.id,
      stage: 'ready',
      riotId,
      puuid,
    });
  } catch (e) {
    return jsonError(e);
  }
}
