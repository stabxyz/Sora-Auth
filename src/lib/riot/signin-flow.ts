// Shared finalize helper for the Riot sign-in route handlers. Once the
// /authentication PUT lands on type:'response', mint a fresh ritoplus token
// off the cookie jar so the stored token is the long-lived one the enroll
// step needs, then persist a 'ready' SigninSession row.
//
// Password handling: SigninStateBlob.password is kept only while the
// sign-in sits at stage:'auth' or stage:'captcha' (captcha retries need
// another /authentication PUT with the same credentials). As soon as the
// state transitions to 'mfa' or 'ready' the password is dropped from the
// sealed blob — MFA submit uses the cookie jar's session and the final
// enroll step reaches Riot entirely with the minted bearer, so there is
// no reason to keep plaintext credentials alive for the full TTL.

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
  // password is present while the flow still needs it (auth, captcha);
  // dropped once we advance to mfa or ready.
  password?: string;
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
