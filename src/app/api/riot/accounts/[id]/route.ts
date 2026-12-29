// DELETE /api/riot/accounts/[id] — remove a RiotAccount from this user's
// vault. Does NOT disable the riotmobile factor on Riot's side: Riot still
// considers the device enrolled until the user removes it from
// account.riotgames.com/security, but push approvals stop reaching us as
// soon as the row is gone because /respond needs the stored seed. Related
// LoginAttempt rows keep working — they're nulled via ON DELETE SET NULL.

import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;
    const existing = await prisma.riotAccount.findUnique({ where: { id } });
    if (!existing || existing.userId !== user.id)
      throw new HttpError(404, 'not found');
    await prisma.riotAccount.delete({ where: { id } });
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
