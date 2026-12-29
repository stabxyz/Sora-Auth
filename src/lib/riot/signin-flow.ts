// Shared finalize helper for the Riot sign-in route handlers. Once the
// /authentication PUT lands on type:'response', mint a fresh ritoplus token
// off the cookie jar so the stored token is the long-lived one the enroll
// step needs, then persist a 'ready' SigninSession row.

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
  password: string;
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

  const nextState: SigninStateBlob = {
    username: state.username,
    password: state.password,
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
