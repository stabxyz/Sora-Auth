import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { isSnowflake } from '@/lib/discord';
import { ipFailure, verify } from '@/lib/gate-codes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function clientIp(req: NextRequest): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return req.headers.get('x-real-ip') ?? 'unknown';
}

export async function POST(req: NextRequest): Promise<Response> {
  if (!process.env.DISCORD_BOT_TOKEN) {
    return Response.json({ error: 'discord gate not configured' }, { status: 500 });
  }
  const passwordRequired = Boolean(process.env.SITE_PASSWORD);
  if (passwordRequired) {
    const jar = await cookies();
    if (jar.get('sa_gate_step1')?.value !== 'ok') {
      return Response.json({ error: 'password step required' }, { status: 403 });
    }
  }

  const body = (await req.json().catch(() => ({}))) as { userId?: string; code?: string };
  const userId = String(body.userId ?? '').trim();
  const code = String(body.code ?? '').replace(/\s+/g, '');
  if (!isSnowflake(userId)) return Response.json({ error: 'bad user id' }, { status: 400 });
  if (!/^\d{6}$/.test(code)) return Response.json({ error: 'code must be 6 digits' }, { status: 400 });

  const ip = clientIp(req);
  const now = Date.now();
  const result = verify(userId, code, now);
  if (result !== 'ok') {
    const locked = ipFailure(ip, now);
    await new Promise((r) => setTimeout(r, 400));
    if (locked)
      return Response.json(
        { error: 'too many attempts — try again in 10 minutes' },
        { status: 429 },
      );
    const msg =
      result === 'expired'
        ? 'code expired — request another one'
        : result === 'locked'
        ? 'too many attempts on that code — request another one'
        : 'wrong code';
    return Response.json({ error: msg }, { status: 401 });
  }
  const jar = await cookies();
  jar.set('sa_gate', 'ok', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  jar.delete('sa_gate_step1');
  return Response.json({ ok: true });
}
