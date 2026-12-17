import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { hashAuth, constantEq } from '@/lib/crypto-server';
import { createSession, jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      email?: string;
      authHashB64?: string;
    };
    const email = body.email?.trim().toLowerCase();
    if (!email || !body.authHashB64) throw new HttpError(400, 'fields required');

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      // burn a scrypt to equalize timing roughly
      await hashAuth(body.authHashB64, 'AAAAAAAAAAAAAAAAAAAAAA==');
      throw new HttpError(401, 'invalid credentials');
    }
    const [pepperSalt, storedKey] = user.authHashB64.split(':', 2);
    if (!pepperSalt || !storedKey) throw new HttpError(500, 'corrupt record');
    const candidate = await hashAuth(body.authHashB64, pepperSalt);
    if (!constantEq(candidate, storedKey)) throw new HttpError(401, 'invalid credentials');

    await createSession(user.id);
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
