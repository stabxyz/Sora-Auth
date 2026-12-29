// POST /api/riot/captcha — submit hCaptcha token + password to continue sign-in.
// Body: { signinToken, hcaptchaToken, password }.
// Reads the SigninSession state (jar + username + stored sitekey), takes
// the password from the request body (never from the stored blob — the
// blob holds no password at any stage), re-PUTs /authentication with
// the captcha payload, then follows the same stage-branching as
// POST /api/riot/signin.
//
// Captcha replay cap: hCaptcha tokens are one-shot, so retrying the
// same payload after Riot replies need_captcha is pointless. The UI is
// expected to produce a FRESH token on each replay; this route counts
// how many need_captcha replies we've seen on this signinToken and
// bails out after MAX_CAPTCHA_REPLAYS so a broken challenge chain
// cannot loop forever.
//
// Fail cap: a separate FailureCounter keyed on signinToken counts
// every Riot 4xx (auth_failure + rate_limited) across /captcha and
// /mfa. After MAX_MFA_ATTEMPTS the SigninSession is deleted and 429
// is returned.

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
import {
  recordMfaFailure,
  clearMfaFailures,
  MAX_MFA_ATTEMPTS,
  recordCaptchaReplay,
  clearCaptchaReplays,
  MAX_CAPTCHA_REPLAYS,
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
    clearCaptchaReplays(signinToken);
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
      password?: string;
    };
    const signinToken = (body.signinToken || '').toString();
    const hcaptchaToken = (body.hcaptchaToken || '').toString();
    const password = (body.password || '').toString();
    if (!signinToken || !hcaptchaToken || !password)
      throw new HttpError(400, 'signinToken, hcaptchaToken and password required');

    const session = await prisma.signinSession.findUnique({ where: { id: signinToken } });
    if (!session || session.userId !== user.id) throw new HttpError(404, 'signin session not found');
    if (session.expiresAt.getTime() < Date.now())
      throw new HttpError(410, 'signin session expired');
    if (session.stage !== 'captcha')
      throw new HttpError(409, `signin session is at stage ${session.stage}`);

    const sitekey = session.captchaSitekey;
    if (!sitekey) throw new HttpError(409, 'no captcha sitekey on session');

    const state = openBytes<SigninStateBlob>(session.cookieJar as Buffer);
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
      clearCaptchaReplays(signinToken);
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

    // Password-less blob — the client re-POSTs the password with each
    // captcha submit, we never seal it.
    const nextState: SigninStateBlob = {
      username: state.username,
      jar: jar.toJSON(),
    };

    if (result.stage === 'ok') {
      await prisma.signinSession.delete({ where: { id: session.id } }).catch(() => {});
      clearMfaFailures(signinToken);
      clearCaptchaReplays(signinToken);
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
    }

    if (result.stage === 'need_captcha') {
      // hCaptcha token is one-shot; the one the UI just sent is burned.
      // Count the replay and, if we're still under the cap, ask the UI
      // for a fresh token (`freshTokenRequired`). Over the cap, drop
      // the session and surface a clear error rather than looping.
      const replays = recordCaptchaReplay(signinToken, now);
      if (replays >= MAX_CAPTCHA_REPLAYS) {
        await prisma.signinSession.delete({ where: { id: session.id } }).catch(() => {});
        clearCaptchaReplays(signinToken);
        clearMfaFailures(signinToken);
        throw new HttpError(
          429,
          'captcha challenge kept replaying — start over with a fresh sign-in',
        );
      }
      const updated = await prisma.signinSession.update({
        where: { id: session.id },
        data: {
          cookieJar: sealBytes(nextState),
          captchaSitekey: result.sitekey,
          expiresAt,
        },
      });
      return Response.json({
        signinToken: updated.id,
        stage: 'need_captcha',
        sitekey: result.sitekey,
        freshTokenRequired: true,
        replaysLeft: MAX_CAPTCHA_REPLAYS - replays,
      });
    }

    // need_mfa — captcha chain is done; drop its counter. The next
    // PUT uses type:'multifactor' off the cookie jar, no password.
    clearCaptchaReplays(signinToken);
    const updated = await prisma.signinSession.update({
      where: { id: session.id },
      data: {
        stage: 'mfa',
        cookieJar: sealBytes(nextState),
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
