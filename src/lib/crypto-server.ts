import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
) => Promise<Buffer>;

const N = 1 << 15;
const r = 8;
const p = 1;
const KEYLEN = 32;

export function b64(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString('base64');
}

export function unb64(s: string): Buffer {
  return Buffer.from(s, 'base64');
}

export async function hashAuth(authHashB64: string, saltB64: string): Promise<string> {
  const salt = unb64(saltB64);
  const key = await scryptAsync(unb64(authHashB64), salt, KEYLEN);
  return b64(key);
}

export function newSalt(bytes = 16): string {
  return b64(randomBytes(bytes));
}

export function constantEq(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'base64');
  const bb = Buffer.from(b, 'base64');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export { N, r, p };
