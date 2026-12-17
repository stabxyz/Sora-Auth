import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { DiscordError, getClientId, oauthMe, userMe } from '@/lib/discord';
import { checkLock, clientIp, recordFailure, recordSuccess } from '@/lib/rate-limit';
import { isAllowedUser } from '@/lib/allowlist';
import { signDiscordId } from '@/lib/signed-id';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const RATE_KEY = (ip: string) => `oauth:${ip}`;
const MAX_TOKEN_LEN = 256;
const MAX_STATE_LEN = 64;

function discordErrorResponse(e: unknown): Response {
  if (e instanceof DiscordError) {
    if (e.status === 429) {
      const retry = Math.max(1, Math.ceil(e.retryAfterSec ?? 5));
      return Response.json(
        { error: 'discord is rate limiting — try again shortly', retryable: true },
        { status: 429, headers: { 'retry-after': String(retry) } },
      );
    }
    return Response.json(
      { error: 'discord upstream error', retryable: true },
      { status: 502 },
    );
  }
  return Response.json(
    { error: 'discord unreachable', retryable: true },
    { status: 502 },
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const botToken = process.env.DISCORD_BOT_TOKEN;
  if (!botToken) {
    return Response.json({ error: 'discord gate not configured' }, { status: 500 });
  }
  const clientId = getClientId();
  if (!clientId) {
    return Response.json({ error: 'discord client id not resolvable' }, { status: 500 });
  }
  const jar = await cookies();
  const now = Date.now();
  const ip = clientIp(req);
  const lockedForMs = checkLock(RATE_KEY(ip), now);
  if (lockedForMs > 0) {
    return Response.json(
      { error: `too many attempts — try again in ${Math.ceil(lockedForMs / 1000)}s` },
      {
        status: 429,
        headers: { 'retry-after': String(Math.ceil(lockedForMs / 1000)) },
      },
    );
  }

  const passwordRequired = Boolean(process.env.SITE_PASSWORD);
  if (passwordRequired) {
    if (jar.get('sa_gate_step1')?.value !== 'ok') {
      return Response.json(
        { error: 'password step required', retryable: true },
        { status: 403 },
      );
    }
  }

  const body = (await req.json().catch(() => ({}))) as {
    access_token?: unknown;
    state?: unknown;
  };
  if (typeof body.access_token !== 'string' || typeof body.state !== 'string') {
    recordFailure(RATE_KEY(ip), now);
    return Response.json({ error: 'bad request shape' }, { status: 400 });
  }
  const accessToken = body.access_token;
  const providedState = body.state;
  if (!accessToken || accessToken.length > MAX_TOKEN_LEN) {
    recordFailure(RATE_KEY(ip), now);
    return Response.json({ error: 'missing or oversized access token' }, { status: 400 });
  }
  if (!providedState || providedState.length > MAX_STATE_LEN) {
    recordFailure(RATE_KEY(ip), now);
    return Response.json({ error: 'oauth state missing or oversized' }, { status: 400 });
  }

  const expectedState = jar.get('sa_oauth_state')?.value ?? '';
  const providedBuf = Buffer.from(providedState, 'utf8');
  const expectedBuf = Buffer.from(expectedState, 'utf8');
  if (!expectedState || providedBuf.length !== expectedBuf.length) {
    recordFailure(RATE_KEY(ip), now);
    return Response.json({ error: 'oauth state mismatch — refresh the page' }, { status: 403 });
  }
  const { timingSafeEqual } = await import('node:crypto');
  if (!timingSafeEqual(providedBuf, expectedBuf)) {
    recordFailure(RATE_KEY(ip), now);
    return Response.json({ error: 'oauth state mismatch — refresh the page' }, { status: 403 });
  }

  // Sequence: verify audience BEFORE paying the cost of the paginated userGuilds call
  // (prevents attackers from draining the bot's Discord quota with mismatched-audience tokens).
  let user;
  let appInfo;
  try {
    const [u, am] = await Promise.all([userMe(accessToken), oauthMe(accessToken)]);
    user = u;
    appInfo = am;
  } catch (e) {
    if (e instanceof DiscordError && (e.status === 401 || e.status === 403)) {
      recordFailure(RATE_KEY(ip), now);
      return Response.json({ error: 'discord rejected the token' }, { status: 401 });
    }
    return discordErrorResponse(e);
  }

  if (!appInfo || typeof appInfo !== 'object' || !appInfo.application || appInfo.application.id !== clientId) {
    recordFailure(RATE_KEY(ip), now);
    return Response.json(
      { error: 'token was not issued to this app' },
      { status: 401 },
    );
  }
  if (!user || typeof user !== 'object' || typeof user.id !== 'string') {
    recordFailure(RATE_KEY(ip), now);
    return Response.json({ error: 'discord returned malformed user' }, { status: 502 });
  }

  let allowed = false;
  let reason = '';
  try {
    allowed = await isAllowedUser(user.id);
    if (!allowed) reason = 'your discord account is not on the allow list';
  } catch {
    return Response.json(
      { error: 'allow list check failed', retryable: true },
      { status: 503 },
    );
  }

  if (!allowed) {
    jar.delete('sa_oauth_state');
    recordFailure(RATE_KEY(ip), now);
    return Response.json({ error: reason || 'access denied' }, { status: 403 });
  }

  recordSuccess(RATE_KEY(ip));
  jar.set('sa_gate', 'ok', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  jar.set('sa_discord_id', signDiscordId(user.id), {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  jar.delete('sa_gate_step1');
  jar.delete('sa_oauth_state');
  return Response.json({
    ok: true,
    user: { id: user.id, username: user.global_name ?? user.username },
  });
}
