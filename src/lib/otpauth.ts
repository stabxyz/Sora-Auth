export type OtpAuth = {
  type: 'totp' | 'hotp';
  label: string;
  issuer: string;
  secret: string;
  algorithm: 'SHA-1' | 'SHA-256' | 'SHA-512';
  digits: number;
  period: number;
  counter?: number;
};

export function parseOtpAuth(uri: string): OtpAuth {
  const u = new URL(uri);
  if (u.protocol !== 'otpauth:') throw new Error('not an otpauth URI');
  const type = (u.host || u.pathname.split('/')[0]).toLowerCase();
  if (type !== 'totp' && type !== 'hotp') throw new Error(`unknown otp type: ${type}`);
  const pathLabel = decodeURIComponent(
    u.pathname.replace(/^\/+/, '').replace(new RegExp(`^${type}/?`), ''),
  );
  const q = u.searchParams;
  const secret = (q.get('secret') ?? '').replace(/\s+/g, '').toUpperCase();
  if (!secret) throw new Error('secret missing');
  let issuer = q.get('issuer') ?? '';
  let account = pathLabel;
  if (!issuer && pathLabel.includes(':')) {
    const [i, a] = pathLabel.split(':', 2);
    issuer = i.trim();
    account = a.trim();
  }
  const algoRaw = (q.get('algorithm') ?? 'SHA1').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const algorithm =
    algoRaw === 'SHA256' || algoRaw === 'SHA2' || algoRaw === 'SHA-256'
      ? 'SHA-256'
      : algoRaw === 'SHA512' || algoRaw === 'SHA-512'
      ? 'SHA-512'
      : 'SHA-1';
  const digits = Math.max(6, Math.min(10, Number(q.get('digits') ?? 6)));
  const period = Math.max(5, Math.min(120, Number(q.get('period') ?? 30)));
  return {
    type,
    label: account || pathLabel || 'account',
    issuer: issuer || 'account',
    secret,
    algorithm,
    digits,
    period,
    counter: q.has('counter') ? Number(q.get('counter')) : undefined,
  };
}
