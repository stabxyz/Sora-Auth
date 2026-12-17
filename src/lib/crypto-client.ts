const PBKDF2_ITERS = 600_000;
const KEY_BITS = 256;

function enc(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

function dec(b: ArrayBuffer | Uint8Array): string {
  return new TextDecoder().decode(b);
}

export function b64encode(buf: ArrayBuffer | Uint8Array): string {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
}

export function b64decode(b: string): Uint8Array {
  const bin = atob(b);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

async function pbkdf2(password: string, salt: Uint8Array, bits: number): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey('raw', enc(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bitsBuf = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: PBKDF2_ITERS, hash: 'SHA-256' },
    base,
    bits,
  );
  return new Uint8Array(bitsBuf);
}

export async function deriveAuthHash(password: string, saltB64: string): Promise<string> {
  const h = await pbkdf2(password, b64decode(saltB64), KEY_BITS);
  return b64encode(h);
}

export async function deriveEncKey(password: string, saltB64: string): Promise<CryptoKey> {
  const raw = await pbkdf2(password, b64decode(saltB64), KEY_BITS);
  return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}

export function newSaltB64(bytes = 16): string {
  const u = new Uint8Array(bytes);
  crypto.getRandomValues(u);
  return b64encode(u);
}

export async function encryptJSON(
  key: CryptoKey,
  value: unknown,
): Promise<{ cipherB64: string; ivB64: string }> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    enc(JSON.stringify(value)),
  );
  return { cipherB64: b64encode(ct), ivB64: b64encode(iv) };
}

export async function decryptJSON<T = unknown>(
  key: CryptoKey,
  cipherB64: string,
  ivB64: string,
): Promise<T> {
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64decode(ivB64) as BufferSource },
    key,
    b64decode(cipherB64) as BufferSource,
  );
  return JSON.parse(dec(pt)) as T;
}
