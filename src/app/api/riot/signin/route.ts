// POST /api/riot/signin — start a Riot sign-in. Body: { username, password }.
// Response:
//   stage:"ready"        → signin finished with no challenges; call accounts to enroll
//   stage:"need_captcha" → return { signinToken, sitekey }; UI loads hCaptcha widget
//   stage:"need_mfa"     → return { signinToken, emailHint }
//   stage:"auth_failure" → 401
// All intermediate state is encrypted into SigninSession.cookieJar.
//
// Per-user rate-limit: 5 attempts / 10 min window; backs off through the
// shared rate-limit tiers once over the threshold.

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
import { checkLock, recordFailureBounded, recordSuccess } from '@/lib/rate-limit';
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

    const state: SigninStateBlob = { username, password, jar: jar.toJSON() };
    const expiresAt = new Date(now + SIGNIN_TTL_MS);

    if (result.stage === 'ok') {
      const { session, riotId, puuid } = await finalizeReady(
        user.id,
        state,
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
      // captcha retry needs another /authentication PUT with the same
      // credentials, so password rides along for this stage.
      const session = await prisma.signinSession.create({
        data: {
          userId: user.id,
          stage: 'captcha',
          cookieJar: sealBytes(state),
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

    // need_mfa — the next step is a type:'multifactor' PUT that uses
    // the cookie jar's session, not the password. Drop it from the blob.
    const mfaState: SigninStateBlob = {
      username,
      jar: jar.toJSON(),
    };
    const session = await prisma.signinSession.create({
      data: {
        userId: user.id,
        stage: 'mfa',
        cookieJar: sealBytes(mfaState),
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
