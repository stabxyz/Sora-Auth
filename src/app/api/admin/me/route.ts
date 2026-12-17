import { cookies } from 'next/headers';
import { getAllowedUser } from '@/lib/allowlist';
import { verifyDiscordId } from '@/lib/signed-id';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const jar = await cookies();
  const id = verifyDiscordId(jar.get('sa_discord_id')?.value);
  if (!id) return Response.json({ discordId: null, allowed: false, admin: false });
  const row = await getAllowedUser(id);
  return Response.json({
    discordId: id,
    allowed: Boolean(row),
    admin: row?.role === 'admin',
  });
}
