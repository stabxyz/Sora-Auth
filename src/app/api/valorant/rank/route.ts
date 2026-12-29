import { NextRequest } from 'next/server';
import { requireUser, jsonError } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type CacheEntry = { at: number; body: unknown; status: number };
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 500;
const cache = new Map<string, CacheEntry>();

const REGIONS = new Set(['na', 'eu', 'ap', 'kr', 'latam', 'br']);

export async function GET(req: NextRequest): Promise<Response> {
  try {
    await requireUser();
    const sp = req.nextUrl.searchParams;
    const name = (sp.get('name') ?? '').trim();
    const tag = (sp.get('tag') ?? '').trim();
    const region = (sp.get('region') ?? 'na').trim().toLowerCase();
    if (!name || !tag) return Response.json({ error: 'name and tag required' }, { status: 400 });
    if (!REGIONS.has(region)) return Response.json({ error: 'bad region' }, { status: 400 });
    if (name.length > 32 || tag.length > 8) {
      return Response.json({ error: 'name or tag too long' }, { status: 400 });
    }
    const key = `${region}|${name.toLowerCase()}|${tag.toLowerCase()}`;
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < CACHE_TTL_MS) {
      return Response.json(hit.body, { status: hit.status });
    }
    const apiKey = process.env.HENRIKDEV_API_KEY;
    if (!apiKey) {
      return Response.json(
        { error: 'rank lookup not configured' },
        { status: 503 },
      );
    }
    const url = `https://api.henrikdev.xyz/valorant/v3/mmr/${encodeURIComponent(region)}/pc/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`;
    let upstream: Response;
    try {
      upstream = await fetch(url, {
        headers: {
          'accept': 'application/json',
          'user-agent': 'sora-auth-vault/1.0',
          'Authorization': apiKey,
        },
      });
    } catch {
      return Response.json({ error: 'henrikdev unreachable' }, { status: 502 });
    }
    const upstreamJson = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    let body: unknown = { error: 'no rank data' };
    let status = upstream.status;
    if (upstream.ok && upstreamJson && typeof upstreamJson === 'object') {
      const data = (upstreamJson as { data?: Record<string, unknown> }).data;
      if (data && typeof data === 'object') {
        const current = (data as { current?: Record<string, unknown> }).current;
        const tier =
          current && typeof current === 'object'
            ? (current as { tier?: { name?: string } }).tier?.name ?? null
            : null;
        const rr =
          current && typeof current === 'object'
            ? (current as { rr?: number }).rr ?? null
            : null;
        body = { rank: tier, rr };
        status = 200;
      }
    } else if (upstream.status === 429) {
      body = { error: 'rate limited' };
    } else if (upstream.status === 404) {
      body = { error: 'not found' };
    }
    if (status === 200) {
      if (cache.size > CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, { at: now, body, status });
    }
    return Response.json(body, { status });
  } catch (e) {
    return jsonError(e);
  }
}
