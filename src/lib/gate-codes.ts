import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

type Entry = { codeHash: string; expiresAt: number; attempts: number };

declare global {
  var __gateCodes: Map<string, Entry> | undefined;
  var __gateLastSend: Map<string, number> | undefined;
  var __gateFailures: Map<string, { count: number; firstMs: number }> | undefined;
}

const codes = (globalThis.__gateCodes ??= new Map<string, Entry>());
const lastSend = (globalThis.__gateLastSend ??= new Map<string, number>());
const failures = (globalThis.__gateFailures ??= new Map<
  string,
  { count: number; firstMs: number }
>());

const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 30 * 1000;
const MAX_ATTEMPTS = 5;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES_PER_IP = 10;

function hash(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

function sweep(now: number): void {
  for (const [k, v] of codes) if (v.expiresAt < now) codes.delete(k);
  for (const [k, v] of lastSend) if (now - v > RESEND_COOLDOWN_MS * 20) lastSend.delete(k);
  for (const [k, v] of failures)
    if (now - v.firstMs > FAILURE_WINDOW_MS) failures.delete(k);
}

export function generateCode(): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += String(randomInt(0, 10));
  return s;
}

export function canSend(userId: string, now: number): { ok: boolean; waitMs: number } {
  sweep(now);
  const last = lastSend.get(userId) ?? 0;
  const waitMs = RESEND_COOLDOWN_MS - (now - last);
  return waitMs > 0 ? { ok: false, waitMs } : { ok: true, waitMs: 0 };
}

export function recordSend(userId: string, code: string, now: number): void {
  codes.set(userId, {
    codeHash: hash(code),
    expiresAt: now + CODE_TTL_MS,
    attempts: 0,
  });
  lastSend.set(userId, now);
}

export function verify(userId: string, code: string, now: number): 'ok' | 'bad' | 'expired' | 'locked' {
  sweep(now);
  const e = codes.get(userId);
  if (!e || e.expiresAt < now) return 'expired';
  if (e.attempts >= MAX_ATTEMPTS) {
    codes.delete(userId);
    return 'locked';
  }
  e.attempts += 1;
  const a = Buffer.from(hash(code));
  const b = Buffer.from(e.codeHash);
  const ok = a.length === b.length && timingSafeEqual(a, b);
  if (ok) {
    codes.delete(userId);
    return 'ok';
  }
  return 'bad';
}

export function ipFailure(ip: string, now: number): boolean {
  sweep(now);
  const f = failures.get(ip);
  if (!f) {
    failures.set(ip, { count: 1, firstMs: now });
    return false;
  }
  if (now - f.firstMs > FAILURE_WINDOW_MS) {
    failures.set(ip, { count: 1, firstMs: now });
    return false;
  }
  f.count += 1;
  return f.count > MAX_FAILURES_PER_IP;
}
