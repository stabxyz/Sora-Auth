// Field-level AES-256-GCM sealing for Riot secrets stored as Bytes columns.
//
// Every secret column (totpSecret, accessToken, ssoCookies, riotDeviceToken,
// fcm*, SigninSession.cookieJar, FcmDevice.credsCipher …) is one Buffer of
// [ iv(12) || ciphertext || tag(16) ]. The key is derived from SESSION_SECRET
// via deriveSharedVaultKey() (HKDF-SHA256), so every replica of the deploy
// opens blobs written by every other, as long as SESSION_SECRET is stable.
//
// The payload is always JSON — even for a bare string like a TOTP seed — so
// callers never have to carry a "did I encrypt a string or an object?" bit.

// Webpack's server bundler handles the bare 'crypto' specifier on both
// Node and edge targets without the UnhandledSchemeError thrown for the
// `node:` prefix. Node 20+ exposes the same symbols at either specifier.
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { deriveSharedVaultKey } from '../vault-key';

const IV_LEN = 12;
const TAG_LEN = 16;

export function sealBytes(value: unknown): Buffer {
  const key = deriveSharedVaultKey();
  const iv = randomBytes(IV_LEN);
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, enc, tag]);
}

export function openBytes<T = unknown>(blob: Buffer | Uint8Array | null | undefined): T {
  if (!blob) throw new Error('openBytes: missing blob');
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (buf.length < IV_LEN + TAG_LEN + 1) throw new Error('openBytes: blob too short');
  const key = deriveSharedVaultKey();
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(buf.length - TAG_LEN);
  const enc = buf.subarray(IV_LEN, buf.length - TAG_LEN);
  const dec = createDecipheriv('aes-256-gcm', key, iv);
  dec.setAuthTag(tag);
  const plaintext = Buffer.concat([dec.update(enc), dec.final()]);
  return JSON.parse(plaintext.toString('utf8')) as T;
}

export function openBytesOrNull<T = unknown>(blob: Buffer | Uint8Array | null | undefined): T | null {
  if (!blob) return null;
  try {
    return openBytes<T>(blob);
  } catch {
    return null;
  }
}
