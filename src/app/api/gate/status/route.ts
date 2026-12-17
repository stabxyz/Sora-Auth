import { NextRequest } from 'next/server';
import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { getClientId } from '@/lib/discord';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function publicOrigin(req: NextRequest): string {
  const envUrl = process.env.PUBLIC_URL;
  if (envUrl) {
    try {
      const u = new URL(envUrl);
      return `${u.protocol}//${u.host}`;
    } catch {
      /* fall through to other sources */
    }
  }
  const rwDomain = process.env.RAILWAY_PUBLIC_DOMAIN;
  if (rwDomain) return `https://${rwDomain}`;
  const forwardedHost = req.headers.get('x-forwarded-host');
  const forwardedProto = req.headers.get('x-forwarded-proto') ?? 'https';
  const host = forwardedHost ?? req.headers.get('host');
  if (host) return `${forwardedProto}://${host}`;
  return req.nextUrl.origin;
}

export async function GET(req: NextRequest): Promise<Response> {
  const passwordRequired = Boolean(process.env.SITE_PASSWORD);
  const discordRequired = Boolean(process.env.DISCORD_BOT_TOKEN);
  const jar = await cookies();
  const step1Done = jar.get('sa_gate_step1')?.value === 'ok';
  let authorizeUrl: string | null = null;
  if (discordRequired) {
    const clientId = getClientId();
    if (clientId) {
      const existing = jar.get('sa_oauth_state')?.value;
      const valid = typeof existing === 'string' && /^[0-9a-f]{32}$/i.test(existing);
      const state = valid ? existing : randomBytes(16).toString('hex');
      jar.set('sa_oauth_state', state, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 10,
      });
      const origin = publicOrigin(req);
      const params = new URLSearchParams({
        response_type: 'token',
        client_id: clientId,
        redirect_uri: `${origin}/gate`,
        scope: 'identify guilds',
        state,
      });
      authorizeUrl = `https://discord.com/oauth2/authorize?${params.toString()}`;
    }
  }
  return Response.json({
    passwordRequired,
    discordRequired,
    step1Done,
    authorizeUrl,
  });
}
