import { NextRequest } from 'next/server';
import { getClientId } from '@/lib/discord';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(req: NextRequest): Response {
  const passwordRequired = Boolean(process.env.SITE_PASSWORD);
  const discordRequired = Boolean(process.env.DISCORD_BOT_TOKEN);
  let authorizeUrl: string | null = null;
  if (discordRequired) {
    const clientId = getClientId();
    if (clientId) {
      const origin = req.nextUrl.origin;
      const params = new URLSearchParams({
        response_type: 'token',
        client_id: clientId,
        redirect_uri: `${origin}/gate`,
        scope: 'identify guilds',
        prompt: 'none',
      });
      authorizeUrl = `https://discord.com/oauth2/authorize?${params.toString()}`;
    }
  }
  return Response.json({
    passwordRequired,
    discordRequired,
    authorizeUrl,
  });
}
