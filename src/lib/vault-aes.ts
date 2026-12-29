import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { deriveSharedVaultKey } from './vault-key';

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface Sealed {
  cipherB64: string;
  ivB64: string;
}

/**
 * Seal a JSON-serialisable value into separate cipher + iv base64 strings.
 * Use when the storage column pair is (cipherB64 String, ivB64 String).
 */
export function sealJson(value: unknown): Sealed {
  const key = deriveSharedVaultKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, key, iv);
  const pt = Buffer.from(JSON.stringify(value), 'utf8');
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    cipherB64: Buffer.concat([ct, tag]).toString('base64'),
    ivB64: iv.toString('base64'),
  };
}

export function openJson<T = unknown>(cipherB64: string, ivB64: string): T {
  const key = deriveSharedVaultKey();
  const iv = Buffer.from(ivB64, 'base64');
  if (iv.length !== IV_BYTES) throw new Error('vault-aes: iv length');
  const all = Buffer.from(cipherB64, 'base64');
  if (all.length < TAG_BYTES + 1) throw new Error('vault-aes: cipher too short');
  const ct = all.subarray(0, all.length - TAG_BYTES);
  const tag = all.subarray(all.length - TAG_BYTES);
  const decipher = createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(pt.toString('utf8')) as T;
}

/**
 * Seal a raw Buffer into a single Bytes blob: [12-byte iv][ciphertext][16-byte tag].
 * Use when the storage column is a single Bytes (Prisma Bytes → Postgres bytea).
 */
export function sealBuffer(plaintext: Buffer): Buffer {
  const key = deriveSharedVaultKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, key, iv);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, ct, tag]);
}

export function openBuffer(sealed: Buffer | Uint8Array): Buffer {
  const buf = Buffer.isBuffer(sealed) ? sealed : Buffer.from(sealed);
  if (buf.length < IV_BYTES + TAG_BYTES + 1) {
    throw new Error('vault-aes: sealed buffer too short');
  }
  const key = deriveSharedVaultKey();
  const iv = buf.subarray(0, IV_BYTES);
  const tag = buf.subarray(buf.length - TAG_BYTES);
  const ct = buf.subarray(IV_BYTES, buf.length - TAG_BYTES);
  const decipher = createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export function sealJsonBuffer(value: unknown): Buffer {
  return sealBuffer(Buffer.from(JSON.stringify(value), 'utf8'));
}

export function openJsonBuffer<T = unknown>(sealed: Buffer | Uint8Array): T {
  return JSON.parse(openBuffer(sealed).toString('utf8')) as T;
}

export function sealString(value: string): Buffer {
  return sealBuffer(Buffer.from(value, 'utf8'));
}

export function openString(sealed: Buffer | Uint8Array): string {
  return openBuffer(sealed).toString('utf8');
}
