import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { newSalt } from '@/lib/crypto-server';
import { jsonError, HttpError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const { email } = (await req.json().catch(() => ({}))) as { email?: string };
    if (!email || typeof email !== 'string') throw new HttpError(400, 'email required');
    const normalized = email.trim().toLowerCase();
    const user = await prisma.user.findUnique({
      where: { email: normalized },
      select: { authSaltB64: true, encSaltB64: true },
    });
    if (user) {
      return Response.json({ authSaltB64: user.authSaltB64, encSaltB64: user.encSaltB64 });
    }
    // user doesn't exist: return random salts so enumeration is harder
    return Response.json({ authSaltB64: newSalt(16), encSaltB64: newSalt(16), stub: true });
  } catch (e) {
    return jsonError(e);
  }
}
