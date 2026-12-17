import { hkdfSync, randomBytes } from 'node:crypto';

const INFO = 'sora-auth:shared-vault-aes-gcm:v1';

const g = globalThis as unknown as { __saVaultKey?: Buffer };

/**
 * Derive the raw 32-byte AES-GCM key for the shared vault.
 *
 * All allowed Discord users share one vault: everyone sees the same TOTP seeds.
 * The key is HKDF-SHA256-derived from SESSION_SECRET with a fixed info label,
 * so the same key is produced on every replica and on every restart — as long
 * as SESSION_SECRET is set (which is required for a stable multi-pod deploy).
 *
 * Returned as a raw Buffer so the server can send it (base64-encoded) to a
 * client that just passed the Discord gate. The client imports it as an
 * AES-GCM CryptoKey and encrypts/decrypts in the browser. The server never
 * stores the key — only the ciphertext in `Account.cipherB64`.
 */
export function deriveSharedVaultKey(): Buffer {
  const envSecret = process.env.SESSION_SECRET;
  let ikm: Buffer;
  if (envSecret && envSecret.length >= 32) {
    ikm = Buffer.from(envSecret, 'utf8');
  } else {
    // Mirror signed-id's per-process fallback so the vault stays reachable
    // without SESSION_SECRET set. Admins get a warning there.
    if (!g.__saVaultKey) g.__saVaultKey = randomBytes(32);
    ikm = g.__saVaultKey;
  }
  const out = hkdfSync('sha256', ikm, Buffer.alloc(0), INFO, 32);
  return Buffer.from(out);
}

export function deriveSharedVaultKeyB64(): string {
  return deriveSharedVaultKey().toString('base64');
}
