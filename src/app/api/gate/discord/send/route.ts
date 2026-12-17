import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { dmUser, isSnowflake, DiscordError } from '@/lib/discord';
import { canSend, generateCode, recordSend } from '@/lib/gate-codes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest): Promise<Response> {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) return Response.json({ error: 'discord gate not configured' }, { status: 500 });

  const passwordRequired = Boolean(process.env.SITE_PASSWORD);
  if (passwordRequired) {
    const jar = await cookies();
    if (jar.get('sa_gate_step1')?.value !== 'ok') {
      return Response.json({ error: 'password step required' }, { status: 403 });
    }
  }

  const body = (await req.json().catch(() => ({}))) as { userId?: string };
  const userId = String(body.userId ?? '').trim();
  if (!isSnowflake(userId)) {
    return Response.json({ error: 'not a valid discord user id' }, { status: 400 });
  }

  const now = Date.now();
  const gate = canSend(userId, now);
  if (!gate.ok) {
    return Response.json(
      { error: `wait ${Math.ceil(gate.waitMs / 1000)}s before requesting another code` },
      { status: 429 },
    );
  }

  const code = generateCode();
  try {
    await dmUser(
      token,
      userId,
      [
        '**Sora Auth — one-time code**',
        `\`${code}\``,
        'Paste this in the browser within 10 minutes. If you did not request it, ignore this message.',
      ].join('\n'),
    );
  } catch (e) {
    if (e instanceof DiscordError) {
      if (e.status === 403 || e.status === 404) {
        return Response.json(
          {
            error:
              "couldn't DM that user — either DMs are closed, the ID is wrong, or the bot doesn't share a server with that account",
          },
          { status: 400 },
        );
      }
      return Response.json({ error: 'discord rejected the request' }, { status: 502 });
    }
    return Response.json({ error: 'discord unreachable' }, { status: 502 });
  }
  recordSend(userId, code, now);
  return Response.json({ ok: true });
}
