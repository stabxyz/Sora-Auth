type Entry = {
  failures: number;
  firstFailureAt: number;
  lockedUntil: number;
};

type Store = Map<string, Entry>;

const g = globalThis as unknown as { __saRateStore?: Store };
if (!g.__saRateStore) g.__saRateStore = new Map();
const store = g.__saRateStore;

function tier(failures: number): number {
  if (failures < 5) return 0;
  if (failures < 10) return 60_000;
  if (failures < 20) return 5 * 60_000;
  return 60 * 60_000;
}

const WINDOW_MS = 10 * 60_000;

export function checkLock(key: string, now: number): number {
  const e = store.get(key);
  if (!e) return 0;
  if (now > e.firstFailureAt + WINDOW_MS && now > e.lockedUntil) {
    store.delete(key);
    return 0;
  }
  if (e.lockedUntil > now) return e.lockedUntil - now;
  return 0;
}

export function recordFailure(key: string, now: number): number {
  const prev = store.get(key);
  if (!prev || now > prev.firstFailureAt + WINDOW_MS) {
    const e: Entry = { failures: 1, firstFailureAt: now, lockedUntil: 0 };
    store.set(key, e);
    return 0;
  }
  const failures = prev.failures + 1;
  const lockFor = tier(failures);
  const lockedUntil = lockFor > 0 ? now + lockFor : prev.lockedUntil;
  store.set(key, {
    failures,
    firstFailureAt: prev.firstFailureAt,
    lockedUntil,
  });
  return lockedUntil > now ? lockedUntil - now : 0;
}

export function recordSuccess(key: string): void {
  store.delete(key);
}

const MAX_STORE_ENTRIES = 10_000;

function pruneIfNeeded(): void {
  if (store.size <= MAX_STORE_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of store) {
    if (now > v.firstFailureAt + WINDOW_MS && now > v.lockedUntil) {
      store.delete(k);
    }
  }
  if (store.size <= MAX_STORE_ENTRIES) return;
  const over = store.size - MAX_STORE_ENTRIES;
  let dropped = 0;
  for (const k of store.keys()) {
    if (dropped >= over) break;
    store.delete(k);
    dropped++;
  }
}

export function recordFailureBounded(key: string, now: number): number {
  pruneIfNeeded();
  return recordFailure(key, now);
}

// -----------------------------------------------------------------------
// SigninSession-scoped failure counter.
//
// Independent from the tiered checkLock/recordFailure store above: we don't
// want tier-based backoff for MFA code attempts, we want a hard cap. Keyed
// on signinToken so one hijacked cookie can't brute-force a different
// session's 6-digit code by starting a fresh signin and reusing the counter.
//
// Capacity: MAX_MFA_ATTEMPTS. After that many failed /captcha or /mfa
// submissions the caller must delete the SigninSession row and return 429.
// -----------------------------------------------------------------------

export const MAX_MFA_ATTEMPTS = 5;

type MfaEntry = { failures: number; firstFailureAt: number };
type MfaStore = Map<string, MfaEntry>;

const mg = globalThis as unknown as { __saMfaFailStore?: MfaStore };
if (!mg.__saMfaFailStore) mg.__saMfaFailStore = new Map();
const mfaStore = mg.__saMfaFailStore;

const MFA_WINDOW_MS = 15 * 60_000;

function mfaPruneIfNeeded(): void {
  if (mfaStore.size <= MAX_STORE_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of mfaStore) {
    if (now > v.firstFailureAt + MFA_WINDOW_MS) mfaStore.delete(k);
  }
  if (mfaStore.size <= MAX_STORE_ENTRIES) return;
  const over = mfaStore.size - MAX_STORE_ENTRIES;
  let dropped = 0;
  for (const k of mfaStore.keys()) {
    if (dropped >= over) break;
    mfaStore.delete(k);
    dropped++;
  }
}

// Record one failed attempt against `signinToken`. Returns the resulting
// failure count. Caller compares against MAX_MFA_ATTEMPTS.
export function recordMfaFailure(signinToken: string, now: number): number {
  mfaPruneIfNeeded();
  const prev = mfaStore.get(signinToken);
  if (!prev || now > prev.firstFailureAt + MFA_WINDOW_MS) {
    mfaStore.set(signinToken, { failures: 1, firstFailureAt: now });
    return 1;
  }
  const next = prev.failures + 1;
  mfaStore.set(signinToken, { failures: next, firstFailureAt: prev.firstFailureAt });
  return next;
}

export function getMfaFailures(signinToken: string, now: number): number {
  const e = mfaStore.get(signinToken);
  if (!e) return 0;
  if (now > e.firstFailureAt + MFA_WINDOW_MS) {
    mfaStore.delete(signinToken);
    return 0;
  }
  return e.failures;
}

export function clearMfaFailures(signinToken: string): void {
  mfaStore.delete(signinToken);
}

// -----------------------------------------------------------------------
// Captcha replay counter.
//
// hCaptcha tokens are one-shot: once Riot consumes one, it can't be
// re-sent against the same challenge. If Riot replays `need_captcha`
// after a solve, the UI has to produce a fresh token. We cap how many
// replays we tolerate on a single signinToken so a broken challenge
// chain can't loop indefinitely. Independent of MfaFailures: a replay
// is not an auth failure, it's Riot refusing to move on.
// -----------------------------------------------------------------------

export const MAX_CAPTCHA_REPLAYS = 3;

type CaptchaEntry = { replays: number; firstReplayAt: number };
type CaptchaStore = Map<string, CaptchaEntry>;

const cg = globalThis as unknown as { __saCaptchaReplayStore?: CaptchaStore };
if (!cg.__saCaptchaReplayStore) cg.__saCaptchaReplayStore = new Map();
const captchaStore = cg.__saCaptchaReplayStore;

const CAPTCHA_WINDOW_MS = 15 * 60_000;

function captchaPruneIfNeeded(): void {
  if (captchaStore.size <= MAX_STORE_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of captchaStore) {
    if (now > v.firstReplayAt + CAPTCHA_WINDOW_MS) captchaStore.delete(k);
  }
  if (captchaStore.size <= MAX_STORE_ENTRIES) return;
  const over = captchaStore.size - MAX_STORE_ENTRIES;
  let dropped = 0;
  for (const k of captchaStore.keys()) {
    if (dropped >= over) break;
    captchaStore.delete(k);
    dropped++;
  }
}

// Record one replay against `signinToken`. Returns the resulting count.
// Caller compares against MAX_CAPTCHA_REPLAYS before deciding to bail.
export function recordCaptchaReplay(signinToken: string, now: number): number {
  captchaPruneIfNeeded();
  const prev = captchaStore.get(signinToken);
  if (!prev || now > prev.firstReplayAt + CAPTCHA_WINDOW_MS) {
    captchaStore.set(signinToken, { replays: 1, firstReplayAt: now });
    return 1;
  }
  const next = prev.replays + 1;
  captchaStore.set(signinToken, { replays: next, firstReplayAt: prev.firstReplayAt });
  return next;
}

export function clearCaptchaReplays(signinToken: string): void {
  captchaStore.delete(signinToken);
}

export function clientIp(req: {
  headers: { get: (name: string) => string | null };
}): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const hops = Number(process.env.TRUST_PROXY_HOPS ?? '1');
    const n = Number.isFinite(hops) && hops >= 1 ? Math.floor(hops) : 1;
    const idx = parts.length - n;
    if (idx >= 0 && idx < parts.length) return parts[idx];
    if (parts.length > 0) return parts[0];
  }
  const real = req.headers.get('x-real-ip');
  if (real) return real.trim();
  return 'unknown';
}
