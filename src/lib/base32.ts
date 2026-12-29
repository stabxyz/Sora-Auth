const ALPH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const VALID_LEN_MOD8: ReadonlySet<number> = new Set<number>([0, 2, 4, 5, 7]);

export function isValidBase32Length(len: number): boolean {
  if (!Number.isInteger(len) || len < 0) return false;
  return VALID_LEN_MOD8.has(len % 8);
}

export function base32Decode(input: string): Uint8Array {
  const clean = input.replace(/=+$/g, '').toUpperCase().replace(/\s+/g, '');
  if (!isValidBase32Length(clean.length)) {
    throw new Error(
      `invalid base32 length: ${clean.length} (expected length % 8 in {0,2,4,5,7} per RFC 4648)`,
    );
  }
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = ALPH.indexOf(ch);
    if (idx < 0) throw new Error(`invalid base32 char: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  if (bits >= 5) {
    out.push((value << (8 - bits)) & 0xff);
  }
  return new Uint8Array(out);
}

export function base32Encode(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPH[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPH[(value << (5 - bits)) & 31];
  while (out.length % 8) out += '=';
  return out;
}
