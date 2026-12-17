import { cookies } from 'next/headers';
import { prisma } from '@/lib/db';
import { createSession } from '@/lib/session';
import { verifyDiscordId } from '@/lib/signed-id';
import { isAllowedUser } from '@/lib/allowlist';
import { deriveSharedVaultKeyB64 } from '@/lib/vault-key';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SHARED_USER_ID = 'shared';
const SHARED_USER_EMAIL = 'shared@vault';

export async function POST(): Promise<Response> {
  const jar = await cookies();
  const discordId = verifyDiscordId(jar.get('sa_discord_id')?.value);
  if (!discordId) {
    return Response.json({ error: 'not signed in' }, { status: 401 });
  }
  if (!(await isAllowedUser(discordId))) {
    return Response.json({ error: 'not on the allow list' }, { status: 403 });
  }

  // Lazy-create the shared vault owner on first unlock.
  // The password-field columns are leftover from the upstream project's
  // zero-knowledge flow and are not used in Discord-only mode; store empties.
  const user = await prisma.user.upsert({
    where: { id: SHARED_USER_ID },
    create: {
      id: SHARED_USER_ID,
      email: SHARED_USER_EMAIL,
      authHashB64: '',
      authSaltB64: '',
      encSaltB64: '',
    },
    update: {},
  });

  await createSession(user.id);

  return Response.json({
    email: user.email,
    keyB64: deriveSharedVaultKeyB64(),
  });
}
