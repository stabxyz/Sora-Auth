import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, jsonError, HttpError } from '@/lib/session';
import { checkOrigin } from '@/lib/origin';
import { openBytes, respondToMfa } from '@/lib/riot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const bad = checkOrigin(req);
    if (bad) return bad;
    const user = await requireUser();
    const { id } = await params;
    const body = (await req.json().catch(() => ({}))) as { action?: string };
    const action = body.action;
    if (action !== 'allow' && action !== 'refuse')
      throw new HttpError(400, 'action must be allow or refuse');

    const found = await prisma.loginAttempt.findUnique({
      where: { id },
      include: { riotAccount: true },
    });
    if (!found || found.userId !== user.id) throw new HttpError(404, 'not found');
    if (found.status !== 'pending') throw new HttpError(409, `already ${found.status}`);

    const now = new Date();

    // Legacy / relay-only attempt — no linked Riot account or missing push
    // fields. Just flip DB state; there is no Riot server to call.
    if (!found.riotAccount || !found.suuid || !found.cluster || !found.puuid) {
      const updated = await prisma.loginAttempt.update({
        where: { id },
        data: {
          status: action === 'allow' ? 'allowed' : 'refused',
          respondedAt: now,
        },
      });
      return Response.json({ status: updated.status });
    }

    // Live Riot verification — decrypt the per-account TOTP seed and call the
    // authenticate endpoint. Riot's 400/404/409/410 means the attempt already
    // expired on their side; map that to our `expired` status.
    let seed: string;
    try {
      seed = openBytes<string>(found.riotAccount.totpSecret as unknown as Buffer);
      if (typeof seed !== 'string' || !seed) throw new Error('empty seed');
    } catch {
      await prisma.loginAttempt.update({
        where: { id },
        data: { status: 'error', respondedAt: now, respondError: 'seed unreadable' },
      });
      throw new HttpError(500, 'seed unreadable');
    }

    const res = await respondToMfa({
      suuid: found.suuid,
      cluster: found.cluster,
      puuid: found.puuid,
      totpSecret: seed,
      action: action === 'allow' ? 'approve' : 'deny',
    });

    if (res.ok) {
      const updated = await prisma.loginAttempt.update({
        where: { id },
        data: {
          status: action === 'allow' ? 'allowed' : 'refused',
          respondedAt: now,
          respondError: null,
        },
      });
      return Response.json({ status: updated.status });
    }

    if ([400, 404, 409, 410].includes(res.status)) {
      const updated = await prisma.loginAttempt.update({
        where: { id },
        data: {
          status: 'expired',
          respondedAt: now,
          respondError: `riot ${res.status}: attempt expired or already handled`,
        },
      });
      return Response.json({ status: updated.status, respondError: updated.respondError });
    }

    const errMsg = `riot ${res.status}: ${res.text.slice(0, 200)}`;
    await prisma.loginAttempt.update({
      where: { id },
      data: { respondError: errMsg },
    });
    throw new HttpError(502, errMsg);
  } catch (e) {
    return jsonError(e);
  }
}
