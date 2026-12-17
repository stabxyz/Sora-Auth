const API = 'https://discord.com/api/v10';

export class DiscordError extends Error {
  constructor(public status: number, public body: string) {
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

async function call(
  path: string,
  auth: string,
  init?: RequestInit,
): Promise<Response> {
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
    throw new DiscordError(r.status, text);
  }
  return r;
}

export async function userMe(accessToken: string): Promise<DiscordUser> {
  const r = await call('/users/@me', `Bearer ${accessToken}`);
  return (await r.json()) as DiscordUser;
}

export async function userGuilds(accessToken: string): Promise<DiscordGuild[]> {
  const r = await call('/users/@me/guilds', `Bearer ${accessToken}`);
  return (await r.json()) as DiscordGuild[];
}

export async function botGuilds(botToken: string): Promise<DiscordGuild[]> {
  const r = await call('/users/@me/guilds', `Bot ${botToken}`);
  return (await r.json()) as DiscordGuild[];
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
