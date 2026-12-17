export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json({
    passwordRequired: Boolean(process.env.SITE_PASSWORD),
    discordRequired: Boolean(process.env.DISCORD_BOT_TOKEN),
  });
}
