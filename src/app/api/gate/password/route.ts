import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { timingSafeEqual } from 'node:crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  const expected = process.env.SITE_PASSWORD;
  if (!expected) {
    return Response.json({ error: 'password gate not configured' }, { status: 500 });
  }
  const body = (await req.json().catch(() => ({}))) as { password?: string };
  const supplied = String(body.password ?? '');
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  const ok = a.length === b.length && timingSafeEqual(a, b);
  if (!ok) {
    await new Promise((r) => setTimeout(r, 400));
    return Response.json({ error: 'wrong password' }, { status: 401 });
  }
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
