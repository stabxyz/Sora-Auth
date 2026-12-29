import { randomBytes } from 'node:crypto';
import { prisma } from '@/lib/db';
import { requireUser, jsonError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function newToken(): string {
  return 'srly_' + randomBytes(32).toString('base64url');
}

export async function GET(): Promise<Response> {
  try {
    const user = await requireUser();
    const row = await prisma.user.findUnique({
      where: { id: user.id },
      select: { relayToken: true },
    });
    return Response.json({ token: row?.relayToken ?? null });
  } catch (e) {
    return jsonError(e);
  }
}

export async function POST(): Promise<Response> {
  try {
    const user = await requireUser();
    const token = newToken();
    await prisma.user.update({
      where: { id: user.id },
      data: { relayToken: token },
    });
    return Response.json({ token });
  } catch (e) {
    return jsonError(e);
  }
}

export async function DELETE(): Promise<Response> {
  try {
    const user = await requireUser();
    await prisma.user.update({
      where: { id: user.id },
      data: { relayToken: null },
    });
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
