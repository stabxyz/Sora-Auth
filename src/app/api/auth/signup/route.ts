import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { hashAuth, newSalt } from '@/lib/crypto-server';
import { createSession, jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      email?: string;
      authHashB64?: string;
      authSaltB64?: string;
      encSaltB64?: string;
    };
    const email = body.email?.trim().toLowerCase();
    if (!email || !/^.+@.+\..+$/.test(email)) throw new HttpError(400, 'email invalid');
    if (!body.authHashB64 || !body.authSaltB64 || !body.encSaltB64)
      throw new HttpError(400, 'auth fields required');

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) throw new HttpError(409, 'account exists');

    const pepperSalt = newSalt(16);
    const stored = await hashAuth(body.authHashB64, pepperSalt);

    const user = await prisma.user.create({
      data: {
        email,
        authHashB64: `${pepperSalt}:${stored}`,
        authSaltB64: body.authSaltB64,
        encSaltB64: body.encSaltB64,
      },
    });
    await createSession(user.id);
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
