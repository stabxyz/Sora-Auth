import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import type { AccountDto } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function serialize(a: {
  id: string;
  label: string;
  issuer: string;
  cipherB64: string;
  ivB64: string;
  pinned: boolean;
  position: number;
  deletedAt: Date | null;
  updatedAt: Date;
}): AccountDto {
  return {
    id: a.id,
    label: a.label,
    issuer: a.issuer,
    cipherB64: a.cipherB64,
    ivB64: a.ivB64,
    pinned: a.pinned,
    position: a.position,
    deletedAt: a.deletedAt ? a.deletedAt.toISOString() : null,
    updatedAt: a.updatedAt.toISOString(),
  };
}

export async function GET(): Promise<Response> {
  try {
    const user = await requireUser();
    const rows = await prisma.account.findMany({
      where: { userId: user.id, deletedAt: null },
      orderBy: [{ pinned: 'desc' }, { position: 'asc' }, { createdAt: 'asc' }],
    });
    return Response.json({ accounts: rows.map(serialize) });
  } catch (e) {
    return jsonError(e);
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const user = await requireUser();
    const body = (await req.json().catch(() => ({}))) as {
      label?: string;
      issuer?: string;
      cipherB64?: string;
      ivB64?: string;
    };
    if (!body.label || !body.cipherB64 || !body.ivB64)
      throw new HttpError(400, 'label, cipherB64, ivB64 required');

    const last = await prisma.account.findFirst({
      where: { userId: user.id, deletedAt: null },
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    const nextPos = (last?.position ?? -1) + 1;

    const row = await prisma.account.create({
      data: {
        userId: user.id,
        label: body.label.slice(0, 120),
        issuer: (body.issuer ?? 'Riot').slice(0, 60),
        cipherB64: body.cipherB64,
        ivB64: body.ivB64,
        position: nextPos,
      },
    });
    return Response.json({ account: serialize(row) });
  } catch (e) {
    return jsonError(e);
  }
}
