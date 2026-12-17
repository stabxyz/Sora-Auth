import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { createHash, timingSafeEqual } from 'node:crypto';
import { checkLock, clientIp, recordFailure, recordSuccess } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_PASSWORD_LEN = 512;
const PASSWORD_RATE_KEY = (ip: string) => `pw:${ip}`;

function sha256(buf: Buffer): Buffer {
  return createHash('sha256').update(buf).digest();
}

export async function POST(req: NextRequest): Promise<Response> {
  const expected = process.env.SITE_PASSWORD;
  if (!expected) {
    return Response.json({ error: 'password gate not configured' }, { status: 500 });
  }

  const ip = clientIp(req);
  const now = Date.now();
  const lockedForMs = checkLock(PASSWORD_RATE_KEY(ip), now);
  if (lockedForMs > 0) {
    return Response.json(
      { error: `too many attempts — try again in ${Math.ceil(lockedForMs / 1000)}s` },
      {
        status: 429,
        headers: { 'retry-after': String(Math.ceil(lockedForMs / 1000)) },
      },
    );
  }

  const body = (await req.json().catch(() => ({}))) as { password?: unknown };
  if (typeof body.password !== 'string') {
    return Response.json({ error: 'password must be a string' }, { status: 400 });
  }
  if (body.password.length === 0 || body.password.length > MAX_PASSWORD_LEN) {
    return Response.json({ error: 'password missing or too long' }, { status: 400 });
  }

  const suppliedHash = sha256(Buffer.from(body.password, 'utf8'));
  const expectedHash = sha256(Buffer.from(expected, 'utf8'));
  const ok = timingSafeEqual(suppliedHash, expectedHash);
  if (!ok) {
    recordFailure(PASSWORD_RATE_KEY(ip), now);
    await new Promise((r) => setTimeout(r, 400));
    return Response.json({ error: 'wrong password' }, { status: 401 });
  }
  recordSuccess(PASSWORD_RATE_KEY(ip));

  const jar = await cookies();
  const needDiscord = Boolean(process.env.DISCORD_BOT_TOKEN);
  if (needDiscord) {
    jar.set('sa_gate_step1', 'ok', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 15,
    });
    return Response.json({ ok: true, next: 'discord' });
  }
  jar.set('sa_gate', 'ok', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  return Response.json({ ok: true, next: 'done' });
}
