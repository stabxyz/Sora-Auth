// POST /api/riot/signin — start a Riot sign-in. Body: { username, password }.
// Response:
//   stage:"ready"        → signin finished with no challenges; call accounts to enroll
//   stage:"need_captcha" → return { signinToken, sitekey }; UI loads hCaptcha widget
//   stage:"need_mfa"     → return { signinToken, emailHint }
//   stage:"auth_failure" → 401
// All intermediate state is encrypted into SigninSession.cookieJar.
//
// Password handling: the password POSTed here is consumed exactly once
// for the initial /authentication PUT, then dropped. The sealed
// SigninSession blob holds username + cookie jar only. If Riot replies
// with a captcha challenge the UI re-POSTs the password alongside the
// captcha token on /api/riot/captcha, which uses it once and discards
// it again — a user who walks away mid-captcha never leaves a
// decryptable password in the database for the TTL window.
//
// Per-user rate-limit: 5 attempts / 10 min window; backs off through the
// shared rate-limit tiers once over the threshold.

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
import {
  checkLock,
  recordFailureBounded,
  recordSuccess,
  recordSigninAttempt,
  getUserMfaFailureCount,
  MAX_USER_MFA_ATTEMPTS,
} from '@/lib/rate-limit';
import { CookieJar, sealBytes, signIn } from '@/lib/riot';
import { finalizeReady, type SigninStateBlob } from '@/lib/riot/signin-flow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SIGNIN_TTL_MS = 15 * 60 * 1000;

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const bad = checkOrigin(req);
    if (bad) return bad;
    const user = await requireUser();
    const body = (await req.json().catch(() => ({}))) as {
      username?: string;
      password?: string;
    };
    const username = (body.username || '').toString().trim();
    const password = (body.password || '').toString();
    if (!username || !password)
      throw new HttpError(400, 'username and password required');

    // Per-user signin attempt cap: 10 posts / 15 min, independent of
    // result. Stops an attacker from cycling signinTokens to reset the
    // per-session MFA counter — the per-user MFA counter below is the
    // second layer, this one keeps them from spinning the loop at all.
    const attempts = recordSigninAttempt(user.id);
    if (attempts.limited)
      throw new HttpError(
        429,
        'too many signin attempts, try again later',
      );

    // Cross-session MFA brute-force guard: a hijacked password cycling
    // the signin flow still accumulates MFA failures on this counter,
    // which survives SigninSession destruction.
    if (getUserMfaFailureCount(user.id, username) >= MAX_USER_MFA_ATTEMPTS)
      throw new HttpError(
        429,
        'too many mfa attempts for this account, try again later',
      );

    const key = `riot-signin:${user.id}`;
    const now = Date.now();
    const lockedFor = checkLock(key, now);
    if (lockedFor > 0)
      throw new HttpError(429, `too many attempts, wait ${Math.ceil(lockedFor / 1000)}s`);

    const jar = new CookieJar();
    const result = await signIn(jar, username, password);

    if (result.stage === 'auth_failure') {
      recordFailureBounded(key, now);
      throw new HttpError(401, result.message || 'invalid credentials');
    }
    if (result.stage === 'rate_limited') {
      throw new HttpError(
        429,
        `riot rate-limited us, retry in ${Math.ceil(result.retryAfterMs / 1000)}s`,
      );
    }
    if (result.stage === 'error') {
      recordFailureBounded(key, now);
      throw new HttpError(502, `riot auth error (HTTP ${result.status})`);
    }

    // The password has already been POSTed to Riot: drop it from the
    // in-memory blob here so no branch below can accidentally seal it.
    const baseState: SigninStateBlob = { username, jar: jar.toJSON() };
    const expiresAt = new Date(now + SIGNIN_TTL_MS);

    if (result.stage === 'ok') {
      const { session, riotId, puuid } = await finalizeReady(
        user.id,
        baseState,
        result.accessToken,
        result.idToken,
        expiresAt,
      );
      recordSuccess(key);
      return Response.json({
        signinToken: session.id,
        stage: 'ready',
        riotId,
        puuid,
      });
    }

    if (result.stage === 'need_captcha') {
      // Password-less blob: captcha retry re-POSTs the password from
      // the client, so nothing decryptable sits in the row's TTL window.
      const session = await prisma.signinSession.create({
        data: {
          userId: user.id,
          stage: 'captcha',
          cookieJar: sealBytes(baseState),
          captchaSitekey: result.sitekey,
          expiresAt,
        },
      });
      return Response.json({
        signinToken: session.id,
        stage: 'need_captcha',
        sitekey: result.sitekey,
      });
    }

    // need_mfa — next PUT uses type:'multifactor' off the cookie jar,
    // not the password. Same password-less blob applies.
    const session = await prisma.signinSession.create({
      data: {
        userId: user.id,
        stage: 'mfa',
        cookieJar: sealBytes(baseState),
        emailHint: result.emailHint || null,
        expiresAt,
      },
    });
    return Response.json({
      signinToken: session.id,
      stage: 'need_mfa',
      emailHint: result.emailHint,
      codeLength: result.codeLength,
    });
  } catch (e) {
    return jsonError(e);
  }
}
