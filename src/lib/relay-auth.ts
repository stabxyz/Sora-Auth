import { NextRequest } from 'next/server';
import { prisma } from './db';
import { HttpError } from './session';

const TOKEN_HEADER = 'x-relay-token';

export async function requireRelay(req: NextRequest): Promise<{
  id: string;
  email: string;
  encSaltB64: string;
}> {
  const token = req.headers.get(TOKEN_HEADER)?.trim();
  if (!token) throw new HttpError(401, 'missing relay token');
  const user = await prisma.user.findUnique({ where: { relayToken: token } });
  if (!user) throw new HttpError(401, 'invalid relay token');
  return { id: user.id, email: user.email, encSaltB64: user.encSaltB64 };
}
