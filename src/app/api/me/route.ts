import { getSessionUser, jsonError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  try {
    const u = await getSessionUser();
    if (!u) return Response.json({ user: null });
    return Response.json({ user: { email: u.email, encSaltB64: u.encSaltB64 } });
  } catch (e) {
    return jsonError(e);
  }
}
