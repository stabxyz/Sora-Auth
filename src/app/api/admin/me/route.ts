import { cookies } from 'next/headers';
import { isAdmin, isAllowedUser } from '@/lib/allowlist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const jar = await cookies();
  const id = jar.get('sa_discord_id')?.value ?? null;
  if (!id) return Response.json({ discordId: null, allowed: false, admin: false });
  const [allowed, admin] = await Promise.all([isAllowedUser(id), isAdmin(id)]);
  return Response.json({ discordId: id, allowed, admin });
}
