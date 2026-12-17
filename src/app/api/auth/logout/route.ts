import { clearSession, jsonError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(): Promise<Response> {
  try {
    await clearSession();
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
