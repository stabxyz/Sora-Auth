// POST /api/riot/mfa — submit the 6-digit email MFA code.
// Body: { signinToken, code }.
// On success: advances the SigninSession to stage='ready' and returns
// { signinToken, stage:'ready', riotId, puuid }. The UI then calls
// POST /api/riot/accounts to enroll + register push.

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { CookieJar, submitMfaCode, openBytes } from '@/lib/riot';
import { finalizeReady, type SigninStateBlob } from '@/lib/riot/signin-flow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  try {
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
    const nextState: SigninStateBlob = {
      username: state.username,
      password: state.password,
      jar: jar.toJSON(),
    };

    if (result.stage === 'auth_failure') {
      throw new HttpError(401, result.message || 'bad mfa code');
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
    if (result.stage === 'need_captcha' || result.stage === 'need_mfa') {
      throw new HttpError(409, `unexpected stage from mfa submit: ${result.stage}`);
    }

    // ok → finalize into a fresh ready session row, then drop this one.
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
  } catch (e) {
    return jsonError(e);
  }
}
