import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { botGuilds, userGuilds, userMe, DiscordError } from '@/lib/discord';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  const botToken = process.env.DISCORD_BOT_TOKEN;
  if (!botToken) {
    return Response.json({ error: 'discord gate not configured' }, { status: 500 });
  }
  const jar = await cookies();
  const passwordRequired = Boolean(process.env.SITE_PASSWORD);
  if (passwordRequired) {
    if (jar.get('sa_gate_step1')?.value !== 'ok') {
      return Response.json({ error: 'password step required' }, { status: 403 });
    }
  }

  const body = (await req.json().catch(() => ({}))) as {
    access_token?: string;
    state?: string;
  };
  const accessToken = String(body.access_token ?? '');
  const providedState = String(body.state ?? '');
  const expectedState = jar.get('sa_oauth_state')?.value ?? '';
  if (!expectedState || !providedState || providedState !== expectedState) {
    return Response.json({ error: 'oauth state mismatch — refresh the page' }, { status: 403 });
  }
  if (!accessToken || accessToken.length > 256) {
    return Response.json({ error: 'missing access token' }, { status: 400 });
  }

  let user;
  let uGuilds;
  try {
    [user, uGuilds] = await Promise.all([userMe(accessToken), userGuilds(accessToken)]);
  } catch (e) {
    if (e instanceof DiscordError && (e.status === 401 || e.status === 403)) {
      return Response.json({ error: 'discord rejected the token' }, { status: 401 });
    }
    return Response.json({ error: 'discord unreachable' }, { status: 502 });
  }

  const allowList = (process.env.DISCORD_ALLOWED_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let allowed = false;
  let reason = '';
  if (allowList.length > 0) {
    allowed = allowList.includes(user.id);
    if (!allowed) reason = 'user id not in allow list';
  } else {
    try {
      const bg = await botGuilds(botToken);
      const bots = new Set(bg.map((g) => g.id));
      allowed = uGuilds.some((g) => bots.has(g.id));
      if (!allowed) reason = 'no shared server with the bot';
    } catch {
      return Response.json({ error: 'bot guild check failed' }, { status: 502 });
    }
  }

  if (!allowed) {
    jar.delete('sa_oauth_state');
    return Response.json({ error: reason || 'access denied' }, { status: 403 });
  }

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
