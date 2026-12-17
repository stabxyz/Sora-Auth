import { cookies } from 'next/headers';
import { clearSession, jsonError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(): Promise<Response> {
  try {
    await clearSession();
    const jar = await cookies();
    // Clear the gate cookies too so logout actually logs out back to /gate.
    for (const name of ['sa_gate', 'sa_discord_id', 'sa_gate_state']) {
      jar.set(name, '', { path: '/', maxAge: 0 });
    }
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
