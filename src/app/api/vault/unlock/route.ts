import { cookies } from 'next/headers';
import { prisma } from '@/lib/db';
import { createSession } from '@/lib/session';
import { verifyDiscordId } from '@/lib/signed-id';
import { isAllowedUser } from '@/lib/allowlist';
import { deriveSharedVaultKeyB64 } from '@/lib/vault-key';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Per-discord identity: userId = `discord:<snowflake>`. The upstream
// zero-knowledge password columns (authHashB64 / authSaltB64 / encSaltB64)
// are not used in Discord-only mode and store empty strings; the vault key
// is derived from the deployment-wide shared secret via vault-key.ts.
//
// User.discordId is also set on the row (unique in schema.prisma). This
// lets other code look a user up by discord id directly if it needs to —
// right now the id-based lookup is enough and is the one the session
// subsystem uses.

export async function POST(): Promise<Response> {
  const jar = await cookies();
  const discordId = verifyDiscordId(jar.get('sa_discord_id')?.value);
  if (!discordId) {
    return Response.json({ error: 'not signed in' }, { status: 401 });
  }
  if (!(await isAllowedUser(discordId))) {
    return Response.json({ error: 'not on the allow list' }, { status: 403 });
  }

  const userId = `discord:${discordId}`;
  const userEmail = `discord:${discordId}@vault`;
  const user = await prisma.user.upsert({
    where: { id: userId },
    create: {
      id: userId,
      email: userEmail,
      discordId,
      authHashB64: '',
      authSaltB64: '',
      encSaltB64: '',
    },
    update: { discordId },
  });

  await createSession(user.id);

  return Response.json({
    email: user.email,
    keyB64: deriveSharedVaultKeyB64(),
  });
}
