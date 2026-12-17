const API = 'https://discord.com/api/v10';

export class DiscordError extends Error {
  constructor(
    public status: number,
    public body: string,
    public retryAfterSec?: number,
  ) {
    super(`discord ${status}: ${body.slice(0, 200)}`);
  }
}

export type DiscordUser = {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
};

export type DiscordGuild = {
  id: string;
  name: string;
};

export type DiscordOAuthMe = {
  application: { id: string; name: string };
  scopes: string[];
  user?: DiscordUser;
  expires: string;
};

async function call(path: string, auth: string, init?: RequestInit): Promise<Response> {
  const r = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      ...(init?.headers ?? {}),
      authorization: auth,
      'content-type': 'application/json',
      'user-agent': 'SoraAuthGate/1.0',
    },
  });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    let retryAfterSec: number | undefined;
    if (r.status === 429) {
      const h = r.headers.get('retry-after');
      if (h) {
        const n = Number(h);
        if (Number.isFinite(n)) retryAfterSec = n;
      }
      if (retryAfterSec === undefined) {
        try {
          const j = JSON.parse(text) as { retry_after?: number };
          if (typeof j.retry_after === 'number') retryAfterSec = j.retry_after;
        } catch {
          /* ignore */
        }
      }
    }
    throw new DiscordError(r.status, text, retryAfterSec);
  }
  return r;
}

export async function userMe(accessToken: string): Promise<DiscordUser> {
  const r = await call('/users/@me', `Bearer ${accessToken}`);
  return (await r.json()) as DiscordUser;
}

export async function oauthMe(accessToken: string): Promise<DiscordOAuthMe> {
  const r = await call('/oauth2/@me', `Bearer ${accessToken}`);
  return (await r.json()) as DiscordOAuthMe;
}

async function paginatedGuilds(auth: string): Promise<DiscordGuild[]> {
  const out: DiscordGuild[] = [];
  let after: string | null = null;
  for (let i = 0; i < 100; i++) {
    const qs = new URLSearchParams({ limit: '200' });
    if (after) qs.set('after', after);
    const r = await call(`/users/@me/guilds?${qs.toString()}`, auth);
    const raw = (await r.json()) as unknown;
    if (!Array.isArray(raw)) {
      throw new DiscordError(r.status, 'guilds endpoint returned non-array body');
    }
    let lastId: string | null = null;
    for (const g of raw) {
      if (
        g !== null &&
        typeof g === 'object' &&
        typeof (g as Record<string, unknown>).id === 'string'
      ) {
        const guild = g as DiscordGuild;
        out.push(guild);
        lastId = guild.id;
      }
    }
    if (raw.length < 200) break;
    if (!lastId) break;
    after = lastId;
    if (out.length > 5000) break;
  }
  return out;
}

export async function userGuilds(accessToken: string): Promise<DiscordGuild[]> {
  return paginatedGuilds(`Bearer ${accessToken}`);
}

type BotGuildsEntry = { at: number; guilds: DiscordGuild[] };
const botGlob = globalThis as unknown as {
  __saBotGuildsCache?: Map<string, BotGuildsEntry>;
  __saBotGuildsFlight?: Map<string, Promise<DiscordGuild[]>>;
};
if (!botGlob.__saBotGuildsCache) botGlob.__saBotGuildsCache = new Map();
if (!botGlob.__saBotGuildsFlight) botGlob.__saBotGuildsFlight = new Map();
const BOT_GUILDS_TTL_MS = 60_000;

export async function botGuilds(botToken: string): Promise<DiscordGuild[]> {
  const cache = botGlob.__saBotGuildsCache!;
  const flight = botGlob.__saBotGuildsFlight!;
  const now = Date.now();
  const cached = cache.get(botToken);
  if (cached && now - cached.at < BOT_GUILDS_TTL_MS) return cached.guilds;
  const inflight = flight.get(botToken);
  if (inflight) return inflight;
  const p = paginatedGuilds(`Bot ${botToken}`)
    .then(
      (guilds) => {
        cache.set(botToken, { at: Date.now(), guilds });
        return guilds;
      },
    )
    .finally(() => {
      flight.delete(botToken);
    });
  flight.set(botToken, p);
  return p;
}

export function deriveClientIdFromBotToken(token: string): string | null {
  const prefix = token.split('.')[0];
  if (!prefix) return null;
  try {
    const padded = prefix + '=='.slice(0, (4 - (prefix.length % 4)) % 4);
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    if (/^\d{17,20}$/.test(decoded)) return decoded;
    return null;
  } catch {
    return null;
  }
}

export function getClientId(): string | null {
  if (process.env.DISCORD_CLIENT_ID) return process.env.DISCORD_CLIENT_ID;
  const t = process.env.DISCORD_BOT_TOKEN;
  if (!t) return null;
  return deriveClientIdFromBotToken(t);
}

export function isSnowflake(s: string): boolean {
  return /^\d{17,20}$/.test(s);
}
