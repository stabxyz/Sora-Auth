// POST /api/riot/captcha — submit hCaptcha token to continue sign-in.
// Body: { signinToken, hcaptchaToken }.
// Reads the SigninSession state (jar + username/password + stored sitekey),
// re-PUTs /authentication with the captcha blob, then follows the same
// stage-branching as POST /api/riot/signin.
//
// Fail cap: a FailureCounter keyed on signinToken counts every Riot 4xx
// (auth_failure + rate_limited) across /captcha and /mfa. After
// MAX_MFA_ATTEMPTS the SigninSession is deleted and 429 is returned.

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
import {
  recordMfaFailure,
  clearMfaFailures,
  MAX_MFA_ATTEMPTS,
} from '@/lib/rate-limit';
import { CookieJar, submitCaptcha, sealBytes, openBytes } from '@/lib/riot';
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
      hcaptchaToken?: string;
    };
    const signinToken = (body.signinToken || '').toString();
    const hcaptchaToken = (body.hcaptchaToken || '').toString();
    if (!signinToken || !hcaptchaToken)
      throw new HttpError(400, 'signinToken and hcaptchaToken required');

    const session = await prisma.signinSession.findUnique({ where: { id: signinToken } });
    if (!session || session.userId !== user.id) throw new HttpError(404, 'signin session not found');
    if (session.expiresAt.getTime() < Date.now())
      throw new HttpError(410, 'signin session expired');
    if (session.stage !== 'captcha')
      throw new HttpError(409, `signin session is at stage ${session.stage}`);

    const sitekey = session.captchaSitekey;
    if (!sitekey) throw new HttpError(409, 'no captcha sitekey on session');

    const state = openBytes<SigninStateBlob>(session.cookieJar as Buffer);
    if (!state.password) {
      throw new HttpError(409, 'signin session has no credentials on file');
    }
    const password = state.password;
    const jar = CookieJar.fromJSON(state.jar);

    const result = await submitCaptcha(
      jar,
      state.username,
      password,
      sitekey,
      hcaptchaToken,
    );

    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const now = Date.now();

    if (result.stage === 'auth_failure') {
      const count = await failOnce(signinToken, now);
      if (count >= MAX_MFA_ATTEMPTS) {
        throw new HttpError(429, 'too many failed sign-in attempts, start over');
      }
      // Auth failure on captcha generally means credentials got rejected
      // after the challenge. Keep upstream behaviour: drop the session.
      await prisma.signinSession.delete({ where: { id: session.id } }).catch(() => {});
      clearMfaFailures(signinToken);
      throw new HttpError(401, result.message || 'invalid credentials');
    }
    if (result.stage === 'rate_limited') {
      const count = await failOnce(signinToken, now);
      if (count >= MAX_MFA_ATTEMPTS) {
        throw new HttpError(429, 'too many failed sign-in attempts, start over');
      }
      throw new HttpError(
        429,
        `riot rate-limited us, retry in ${Math.ceil(result.retryAfterMs / 1000)}s`,
      );
    }
    if (result.stage === 'error') {
      throw new HttpError(502, `riot auth error (HTTP ${result.status})`);
    }

    // captcha retries need another /authentication PUT with the same
    // credentials, so password stays in the blob while the stage is
    // still 'captcha'. Any transition out of 'captcha' drops it.
    const nextStateWithPassword: SigninStateBlob = {
      username: state.username,
      password,
      jar: jar.toJSON(),
    };
    const nextStateNoPassword: SigninStateBlob = {
      username: state.username,
      jar: jar.toJSON(),
    };

    if (result.stage === 'ok') {
      await prisma.signinSession.delete({ where: { id: session.id } }).catch(() => {});
      clearMfaFailures(signinToken);
      const { session: next, riotId, puuid } = await finalizeReady(
        user.id,
        nextStateNoPassword,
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
    }

    if (result.stage === 'need_captcha') {
      const updated = await prisma.signinSession.update({
        where: { id: session.id },
        data: {
          cookieJar: sealBytes(nextStateWithPassword),
          captchaSitekey: result.sitekey,
          expiresAt,
        },
      });
      return Response.json({
        signinToken: updated.id,
        stage: 'need_captcha',
        sitekey: result.sitekey,
      });
    }

    // need_mfa — password is no longer required: the next PUT uses
    // type:'multifactor' off the cookie jar, so we drop password here.
    const updated = await prisma.signinSession.update({
      where: { id: session.id },
      data: {
        stage: 'mfa',
        cookieJar: sealBytes(nextStateNoPassword),
        captchaSitekey: null,
        emailHint: result.emailHint || null,
        expiresAt,
      },
    });
    return Response.json({
      signinToken: updated.id,
      stage: 'need_mfa',
      emailHint: result.emailHint,
      codeLength: result.codeLength,
    });
  } catch (e) {
    return jsonError(e);
  }
}
