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
} from '@/lib/rate-limit';
import { CookieJar, submitMfaCode, openBytes } from '@/lib/riot';
import { finalizeReady, type SigninStateBlob } from '@/lib/riot/signin-flow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function failOnce(signinToken: string, now: number): Promise<number> {
  const count = recordMfaFailure(signinToken, now);
  if (count >= MAX_MFA_ATTEMPTS) {
    await prisma.signinSession.delete({ where: { id: signinToken } }).catch(() => {});
    clearMfaFailures(signinToken);
  }
  return count;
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
      const count = await failOnce(signinToken, now);
      if (count >= MAX_MFA_ATTEMPTS) {
        throw new HttpError(429, 'too many failed mfa attempts, start over');
      }
      throw new HttpError(401, result.message || 'bad mfa code');
    }
    if (result.stage === 'rate_limited') {
      const count = await failOnce(signinToken, now);
      if (count >= MAX_MFA_ATTEMPTS) {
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
