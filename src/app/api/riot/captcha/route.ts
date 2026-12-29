// POST /api/riot/captcha — submit hCaptcha token to continue sign-in.
// Body: { signinToken, hcaptchaToken }.
// Reads the SigninSession state (jar + username/password + stored sitekey),
// re-PUTs /authentication with the captcha blob, then follows the same
// stage-branching as POST /api/riot/signin.

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { CookieJar, submitCaptcha, sealBytes, openBytes } from '@/lib/riot';
import { finalizeReady, type SigninStateBlob } from '@/lib/riot/signin-flow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  try {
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
    const jar = CookieJar.fromJSON(state.jar);

    const result = await submitCaptcha(
      jar,
      state.username,
      state.password,
      sitekey,
      hcaptchaToken,
    );

    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    if (result.stage === 'auth_failure') {
      await prisma.signinSession.delete({ where: { id: session.id } }).catch(() => {});
      throw new HttpError(401, result.message || 'invalid credentials');
    }
    if (result.stage === 'rate_limited') {
      throw new HttpError(
        429,
        `riot rate-limited us, retry in ${Math.ceil(result.retryAfterMs / 1000)}s`,
      );
    }
    if (result.stage === 'error') {
      throw new HttpError(502, `riot auth error (HTTP ${result.status})`);
    }

    const nextState: SigninStateBlob = {
      username: state.username,
      password: state.password,
      jar: jar.toJSON(),
    };

    if (result.stage === 'ok') {
      await prisma.signinSession.delete({ where: { id: session.id } }).catch(() => {});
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
      });
    }

    // need_mfa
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
