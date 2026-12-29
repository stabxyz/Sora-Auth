// Shared finalize helper for the Riot sign-in route handlers. Once the
// /authentication PUT lands on type:'response', mint a fresh ritoplus token
// off the cookie jar so the stored token is the long-lived one the enroll
// step needs, then persist a 'ready' SigninSession row.
//
// Password handling: SigninStateBlob NEVER carries the password. The
// password is POSTed on /api/riot/signin, used once for the initial
// /authentication PUT, and immediately discarded. If Riot answers with
// a captcha challenge the UI re-POSTs the password alongside the
// captcha token on /api/riot/captcha — the route uses it once and
// discards it again, so no plaintext credential is ever sealed into a
// SigninSession row at any stage of the flow.

import { prisma } from '@/lib/db';
import {
  CookieJar,
  type CookieRecord,
  sealBytes,
  mintRitoplus,
  fetchCsrf,
  fetchUserinfo,
  formatRiotId,
} from './index';

export interface SigninStateBlob {
  username: string;
  jar: CookieRecord[];
}

export async function finalizeReady(
  userId: string,
  state: SigninStateBlob,
  accessToken: string,
  idToken: string,
  expiresAt: Date,
): Promise<{
  session: { id: string };
  riotId: string;
  puuid: string;
}> {
  const jar = CookieJar.fromJSON(state.jar);
  const csrf = await fetchCsrf(jar);
  const user = await fetchUserinfo(jar);
  const riotId = formatRiotId(user);

  const minted = await mintRitoplus(jar);
  const finalAccess = minted?.accessToken || accessToken;
  const finalId = minted?.idToken || idToken;

  // At this point the sign-in is done: the enroll step reads the jar and
  // the minted bearer, and never needs the password again. Drop it.
  const nextState: SigninStateBlob = {
    username: state.username,
    jar: jar.toJSON(),
  };

  const session = await prisma.signinSession.create({
    data: {
      userId,
      stage: 'ready',
      cookieJar: sealBytes(nextState),
      accessToken: sealBytes({ accessToken: finalAccess, idToken: finalId }),
      csrfToken: csrf || null,
      riotId,
      puuid: user.puuid,
      expiresAt,
    },
  });
  return { session: { id: session.id }, riotId, puuid: user.puuid };
}
