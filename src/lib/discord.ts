const API = 'https://discord.com/api/v10';

export class DiscordError extends Error {
  constructor(public status: number, public body: string) {
    super(`discord ${status}: ${body.slice(0, 200)}`);
  }
}

async function botFetch(
  token: string,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const r = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      ...(init?.headers ?? {}),
      authorization: `Bot ${token}`,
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

export async function openDm(token: string, userId: string): Promise<string> {
  const r = await botFetch(token, '/users/@me/channels', {
    method: 'POST',
    body: JSON.stringify({ recipient_id: userId }),
  });
  const j = (await r.json()) as { id: string };
  return j.id;
}

export async function sendMessage(
  token: string,
  channelId: string,
  content: string,
): Promise<void> {
  await botFetch(token, `/channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });
}

export async function dmUser(
  token: string,
  userId: string,
  content: string,
): Promise<void> {
  const channelId = await openDm(token, userId);
  await sendMessage(token, channelId, content);
}

export function isSnowflake(s: string): boolean {
  return /^\d{17,20}$/.test(s);
}
