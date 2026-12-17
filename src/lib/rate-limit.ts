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

export function clientIp(req: {
  headers: { get: (name: string) => string | null };
}): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  const real = req.headers.get('x-real-ip');
  if (real) return real.trim();
  return 'unknown';
}
