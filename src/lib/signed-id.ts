import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const g = globalThis as unknown as {
  __saSessionSecret?: Buffer;
  __saSessionSecretWarned?: boolean;
};

function getSecret(): Buffer {
  const envSecret = process.env.SESSION_SECRET;
  if (envSecret) {
    if (envSecret.length < 32) {
      throw new Error('SESSION_SECRET must be at least 32 chars');
    }
    return Buffer.from(envSecret, 'utf8');
  }
  // No secret set: derive a per-process random one so the deployment still
  // works without configuration. Caveat: with >1 replica, each pod signs
  // with a different secret and cookies bounce between pods. Log it once.
  if (!g.__saSessionSecret) {
    g.__saSessionSecret = randomBytes(32);
    if (!g.__saSessionSecretWarned) {
      // eslint-disable-next-line no-console
      console.warn(
        '[signed-id] SESSION_SECRET is not set — using a per-process ephemeral secret. ' +
          'Set SESSION_SECRET (>=32 chars) on the deployment to make signed cookies ' +
          'survive restarts and work across replicas.',
      );
      g.__saSessionSecretWarned = true;
    }
  }
  return g.__saSessionSecret;
}

function sign(payload: string): string {
  return createHmac('sha256', getSecret()).update(payload).digest('hex');
}

const ID_RE = /^\d{17,20}$/;
const SIG_RE = /^[0-9a-f]{64}$/;

export function signDiscordId(id: string): string {
  if (!ID_RE.test(id)) throw new Error('invalid discord id');
  return `${id}.${sign(id)}`;
}

export function verifyDiscordId(signed: string | undefined | null): string | null {
  if (typeof signed !== 'string') return null;
  if (signed.length > 128) return null;
  const idx = signed.indexOf('.');
  if (idx < 1) return null;
  const id = signed.slice(0, idx);
  const provided = signed.slice(idx + 1);
  if (!ID_RE.test(id) || !SIG_RE.test(provided)) return null;
  const expectedBuf = Buffer.from(sign(id), 'hex');
  const providedBuf = Buffer.from(provided, 'hex');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!timingSafeEqual(providedBuf, expectedBuf)) return null;
  return id;
}
