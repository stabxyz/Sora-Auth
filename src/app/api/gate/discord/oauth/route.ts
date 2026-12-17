import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import {
  botGuilds,
  DiscordError,
  getClientId,
  oauthMe,
  userGuilds,
  userMe,
} from '@/lib/discord';
import { checkLock, clientIp, recordFailure, recordSuccess } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const RATE_KEY = (ip: string) => `oauth:${ip}`;
const MAX_TOKEN_LEN = 256;

function parseAllowList(raw: string | undefined): {
  configured: boolean;
  ids: string[];
} {
  if (!raw) return { configured: false, ids: [] };
  const ids = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return { configured: raw.trim().length > 0, ids };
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

  const expectedState = jar.get('sa_oauth_state')?.value ?? '';
  if (!expectedState || providedState.length !== expectedState.length) {
    recordFailure(RATE_KEY(ip), now);
    return Response.json({ error: 'oauth state mismatch — refresh the page' }, { status: 403 });
  }
  const providedBuf = Buffer.from(providedState, 'utf8');
  const expectedBuf = Buffer.from(expectedState, 'utf8');
  const { timingSafeEqual } = await import('node:crypto');
  if (!timingSafeEqual(providedBuf, expectedBuf)) {
    recordFailure(RATE_KEY(ip), now);
    return Response.json({ error: 'oauth state mismatch — refresh the page' }, { status: 403 });
  }

  const allowList = parseAllowList(process.env.DISCORD_ALLOWED_IDS);
  const needGuilds = allowList.ids.length === 0;

  let user;
  let appInfo;
  let uGuilds: Awaited<ReturnType<typeof userGuilds>> = [];
  try {
    const [u, am, ug] = await Promise.all([
      userMe(accessToken),
      oauthMe(accessToken),
      needGuilds ? userGuilds(accessToken) : Promise.resolve([] as Awaited<ReturnType<typeof userGuilds>>),
    ]);
    user = u;
    appInfo = am;
    uGuilds = ug;
  } catch (e) {
    if (e instanceof DiscordError) {
      if (e.status === 401 || e.status === 403) {
        recordFailure(RATE_KEY(ip), now);
        return Response.json({ error: 'discord rejected the token' }, { status: 401 });
      }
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

  if (appInfo.application.id !== clientId) {
    recordFailure(RATE_KEY(ip), now);
    return Response.json(
      { error: 'token was not issued to this app' },
      { status: 401 },
    );
  }

  let allowed = false;
  let reason = '';
  if (allowList.ids.length > 0) {
    allowed = allowList.ids.includes(user.id);
    if (!allowed) reason = 'user id not in allow list';
  } else if (allowList.configured && allowList.ids.length === 0) {
    reason = 'allow list misconfigured (empty after parse)';
  } else {
    try {
      const bg = await botGuilds(botToken);
      const bots = new Set(bg.map((g) => g.id));
      allowed = uGuilds.some((g) => bots.has(g.id));
      if (!allowed) reason = 'no shared server with the bot';
    } catch {
      return Response.json(
        { error: 'bot guild check failed', retryable: true },
        { status: 502 },
      );
    }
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
  jar.delete('sa_gate_step1');
  jar.delete('sa_oauth_state');
  return Response.json({
    ok: true,
    user: { id: user.id, username: user.global_name ?? user.username },
  });
}
