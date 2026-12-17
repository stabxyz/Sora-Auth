import { base32Decode } from './base32';

export type TotpAlgo = 'SHA-1' | 'SHA-256' | 'SHA-512';
export type TotpParams = { secret: string; digits?: number; period?: number; algo?: TotpAlgo };

export async function totp(
  { secret, digits = 6, period = 30, algo = 'SHA-256' }: TotpParams,
  atMs: number = Date.now(),
): Promise<string> {
  const key = base32Decode(secret);
  const counter = Math.floor(atMs / 1000 / period);
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setUint32(0, Math.floor(counter / 0x100000000));
  dv.setUint32(4, counter >>> 0);
  const ck = await crypto.subtle.importKey(
    'raw',
    key as BufferSource,
    { name: 'HMAC', hash: algo },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', ck, buf));
  const offset = sig[sig.length - 1] & 0x0f;
  const bin =
    ((sig[offset] & 0x7f) << 24) |
    (sig[offset + 1] << 16) |
    (sig[offset + 2] << 8) |
    sig[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export function secondsLeft(period: number, atMs: number = Date.now()): number {
  return period - (Math.floor(atMs / 1000) % period);
}
