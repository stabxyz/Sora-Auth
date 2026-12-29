import { cookies } from 'next/headers';
import { randomBytes } from 'node:crypto';
import { prisma } from './db';
import { redact } from './log-redact';

const COOKIE = 'sid';
const TTL_HOURS = 12;

export async function createSession(userId: string): Promise<string> {
  const id = randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + TTL_HOURS * 3600_000);
  await prisma.session.create({ data: { id, userId, expiresAt } });
  const jar = await cookies();
  jar.set(COOKIE, id, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
  return id;
}

export async function getSessionUser(): Promise<{
  id: string;
  email: string;
  encSaltB64: string;
} | null> {
  const jar = await cookies();
  const sid = jar.get(COOKIE)?.value;
  if (!sid) return null;
  const session = await prisma.session.findUnique({
    where: { id: sid },
    include: { user: true },
  });
  if (!session) return null;
  if (session.expiresAt.getTime() < Date.now()) {
    await prisma.session.delete({ where: { id: sid } }).catch(() => {});
    return null;
  }
  return {
    id: session.user.id,
    email: session.user.email,
    encSaltB64: session.user.encSaltB64,
  };
}

export async function clearSession(): Promise<void> {
  const jar = await cookies();
  const sid = jar.get(COOKIE)?.value;
  if (sid) await prisma.session.delete({ where: { id: sid } }).catch(() => {});
  jar.delete(COOKIE);
}

export async function requireUser(): Promise<{
  id: string;
  email: string;
  encSaltB64: string;
}> {
  const u = await getSessionUser();
  if (!u) throw new HttpError(401, 'unauthorized');
  return u;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function jsonError(err: unknown): Response {
  if (err instanceof HttpError)
    return new Response(JSON.stringify({ error: err.message }), {
      status: err.status,
      headers: { 'content-type': 'application/json' },
    });
  console.error(redact(err));
  return new Response(JSON.stringify({ error: 'internal' }), {
    status: 500,
    headers: { 'content-type': 'application/json' },
  });
}
