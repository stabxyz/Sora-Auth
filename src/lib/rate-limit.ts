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

// -----------------------------------------------------------------------
// Per-user MFA failure counter.
//
// Keyed on `${userId}::${usernameLower}`, so it survives SigninSession
// destruction (either hitting MAX_MFA_ATTEMPTS or the user cancelling and
// restarting). Without this, an attacker with a stolen Riot password
// could cycle signinTokens indefinitely, burning 4 free guesses at the
// 6-digit email code per cycle.
//
// Independent of the signinToken-keyed `mfaStore` above: that one is the
// per-session guard (one hijacked cookie ≠ bruteforce of a different
// session). This one is the cross-session per-(local-account, Riot-login)
// guard. Both tick on every failed attempt; either tripping returns 429.
// -----------------------------------------------------------------------

export const MAX_USER_MFA_ATTEMPTS = 8;

type UserMfaEntry = { failures: number; firstFailureAt: number };
type UserMfaStore = Map<string, UserMfaEntry>;

const umg = globalThis as unknown as { __saUserMfaFailStore?: UserMfaStore };
if (!umg.__saUserMfaFailStore) umg.__saUserMfaFailStore = new Map();
const userMfaStore = umg.__saUserMfaFailStore;

const USER_MFA_WINDOW_MS = 30 * 60_000;

function userMfaKey(userId: string, username: string): string {
  return `${userId}::${username.toLowerCase()}`;
}

function userMfaPruneIfNeeded(): void {
  if (userMfaStore.size <= MAX_STORE_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of userMfaStore) {
    if (now > v.firstFailureAt + USER_MFA_WINDOW_MS) userMfaStore.delete(k);
  }
  if (userMfaStore.size <= MAX_STORE_ENTRIES) return;
  const over = userMfaStore.size - MAX_STORE_ENTRIES;
  let dropped = 0;
  for (const k of userMfaStore.keys()) {
    if (dropped >= over) break;
    userMfaStore.delete(k);
    dropped++;
  }
}

export function recordUserMfaFailure(
  userId: string,
  username: string,
): { count: number; limited: boolean } {
  userMfaPruneIfNeeded();
  const now = Date.now();
  const key = userMfaKey(userId, username);
  const prev = userMfaStore.get(key);
  if (!prev || now > prev.firstFailureAt + USER_MFA_WINDOW_MS) {
    userMfaStore.set(key, { failures: 1, firstFailureAt: now });
    return { count: 1, limited: 1 >= MAX_USER_MFA_ATTEMPTS };
  }
  const next = prev.failures + 1;
  userMfaStore.set(key, { failures: next, firstFailureAt: prev.firstFailureAt });
  return { count: next, limited: next >= MAX_USER_MFA_ATTEMPTS };
}

export function getUserMfaFailureCount(userId: string, username: string): number {
  const key = userMfaKey(userId, username);
  const e = userMfaStore.get(key);
  if (!e) return 0;
  if (Date.now() > e.firstFailureAt + USER_MFA_WINDOW_MS) {
    userMfaStore.delete(key);
    return 0;
  }
  return e.failures;
}

export function clearUserMfaFailures(userId: string, username: string): void {
  userMfaStore.delete(userMfaKey(userId, username));
}

// -----------------------------------------------------------------------
// Per-user /api/riot/signin attempt counter.
//
// Ticks on EVERY entry to /api/riot/signin (before auth runs), independent
// of result. Caps cycling attackers who drive the signin endpoint to spin
// up fresh SigninSession rows — each cycle gives them a new signinToken
// (and, before the user-scoped MFA counter above, a fresh MFA guess
// budget). 10 attempts / 15 min / userId.
// -----------------------------------------------------------------------

export const MAX_SIGNIN_ATTEMPTS = 10;

type SigninAttemptEntry = { count: number; firstAt: number };
type SigninAttemptStore = Map<string, SigninAttemptEntry>;

const sag = globalThis as unknown as {
  __saSigninAttemptStore?: SigninAttemptStore;
};
if (!sag.__saSigninAttemptStore) sag.__saSigninAttemptStore = new Map();
const signinAttemptStore = sag.__saSigninAttemptStore;

const SIGNIN_ATTEMPT_WINDOW_MS = 15 * 60_000;

function signinAttemptPruneIfNeeded(): void {
  if (signinAttemptStore.size <= MAX_STORE_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of signinAttemptStore) {
    if (now > v.firstAt + SIGNIN_ATTEMPT_WINDOW_MS) signinAttemptStore.delete(k);
  }
  if (signinAttemptStore.size <= MAX_STORE_ENTRIES) return;
  const over = signinAttemptStore.size - MAX_STORE_ENTRIES;
  let dropped = 0;
  for (const k of signinAttemptStore.keys()) {
    if (dropped >= over) break;
    signinAttemptStore.delete(k);
    dropped++;
  }
}

export function recordSigninAttempt(userId: string): {
  count: number;
  limited: boolean;
} {
  signinAttemptPruneIfNeeded();
  const now = Date.now();
  const prev = signinAttemptStore.get(userId);
  if (!prev || now > prev.firstAt + SIGNIN_ATTEMPT_WINDOW_MS) {
    signinAttemptStore.set(userId, { count: 1, firstAt: now });
    return { count: 1, limited: 1 > MAX_SIGNIN_ATTEMPTS };
  }
  const next = prev.count + 1;
  signinAttemptStore.set(userId, { count: next, firstAt: prev.firstAt });
  return { count: next, limited: next > MAX_SIGNIN_ATTEMPTS };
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
