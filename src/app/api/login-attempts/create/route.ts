// POST /api/login-attempts/create — fabricate a test LoginAttempt that
// pops in the vault UI like a real push. ADMIN ONLY: any member could
// otherwise inject arbitrary "login from Melbourne" cards into their own
// (or someone else's) vault feed and use that to groom users into
// approving a real push by a look-alike. The route stays behind the
// Discord-allowlist admin role check.
//
// Every attempt created here is stamped source='test' (overriding any
// caller-supplied value) so downstream code can tell real pushes from
// fabricated ones.

import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
import { isAdmin } from '@/lib/allowlist';
import { verifyDiscordId } from '@/lib/signed-id';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TTL_SECONDS = 120;

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const bad = checkOrigin(req);
    if (bad) return bad;
    const user = await requireUser();

    // Admin gate. Non-admins (and anonymous vault sessions with no
    // Discord cookie) get 403. The outer requireUser already enforced
    // that the session cookie is valid; this is a strict role bump.
    const jar = await cookies();
    const discordId = verifyDiscordId(jar.get('sa_discord_id')?.value);
    if (!discordId || !(await isAdmin(discordId))) {
      throw new HttpError(403, 'admin only');
    }

    const body = (await req.json().catch(() => ({}))) as {
      accountLabel?: string;
      location?: string;
      source?: string;
    };
    const label = (body.accountLabel ?? '').toString().trim().slice(0, 120);
    if (!label) throw new HttpError(400, 'accountLabel required');

    const location = body.location
      ? body.location.toString().trim().slice(0, 120)
      : null;
    // Immutable stamp: the test-attempt endpoint is the only path that
    // calls prisma.loginAttempt.create with source='test'. Whatever the
    // client sent is discarded.
    void body.source;
    const source = 'test';

    const expiresAt = new Date(Date.now() + TTL_SECONDS * 1000);
    const attempt = await prisma.loginAttempt.create({
      data: {
        userId: user.id,
        accountLabel: label,
        location,
        source,
        status: 'pending',
        expiresAt,
      },
    });

    return Response.json({
      attempt: {
        id: attempt.id,
        accountLabel: attempt.accountLabel,
        location: attempt.location,
        source: attempt.source,
        createdAt: attempt.createdAt.toISOString(),
        expiresAt: attempt.expiresAt.toISOString(),
      },
    });
  } catch (e) {
    return jsonError(e);
  }
}
