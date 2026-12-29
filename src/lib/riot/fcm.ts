// FCM listener for Riot push approvals. One receiver per process, kept alive
// for the life of the Node server — Next.js' instrumentation hook wires it in
// at boot, and ensureFcm() also lazy-starts it on the first API call that
// needs a token (enroll, re-register). When the push identity isn't
// configured or the @eneris/push-receiver package isn't installed, every
// function in here returns null gracefully so codes still work.
//
// Credentials live in FcmDevice.credsCipher (one row, id:"singleton") so the
// FCM token is stable across restarts; the plaintext token is stored
// alongside for display/debug but is not itself a secret.

import { prisma } from '@/lib/db';
import { sealBytes, openBytesOrNull } from './vault-blob';

interface FcmConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  messagingSenderId: string;
  bundleId: string;
  androidCert: string;
}

interface FcmCredentials {
  keys?: { privateKey?: string; publicKey?: string; authSecret?: string };
  fcm?: { token?: string };
  gcm?: { androidId?: string | number; securityToken?: string | number };
  config?: unknown;
}

let receiverSingleton: unknown = null;
let tokenSingleton: string | null = null;
let readyPromise: Promise<string | null> | null = null;
let credsCache: FcmCredentials | null = null;
let patched = false;
const pushSeen = new Set<string>();
const suuidSeen = new Set<string>();

function loadConfig(): FcmConfig | null {
  const e = process.env;
  const cfg: FcmConfig = {
    projectId: e.RIOT_PUSH_PROJECT_ID || '',
    appId: e.RIOT_PUSH_APP_ID || '',
    apiKey: e.RIOT_PUSH_API_KEY || '',
    messagingSenderId: e.RIOT_PUSH_SENDER_ID || '',
    bundleId: e.RIOT_PUSH_BUNDLE_ID || '',
    androidCert: e.RIOT_PUSH_ANDROID_CERT || '',
  };
  for (const v of Object.values(cfg)) if (!v) return null;
  return cfg;
}

function patchFetch(config: FcmConfig): void {
  if (patched) return;
  patched = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((
    url: Parameters<typeof fetch>[0],
    opts: Parameters<typeof fetch>[1] = {},
  ) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.toString() : '';
    const incoming = (opts || {}) as RequestInit & { signal?: AbortSignal };
    let next: RequestInit & { signal?: AbortSignal } = incoming;
    if (
      u.includes('firebaseinstallations.googleapis.com') ||
      u.includes('fcmregistrations.googleapis.com')
    ) {
      const base = (incoming.headers || {}) as Record<string, string>;
      next = {
        ...incoming,
        headers: {
          ...base,
          'X-Android-Package': config.bundleId,
          'X-Android-Cert': config.androidCert,
        },
      };
    }
    if (
      (u.includes('android.clients.google.com') || u.includes('.googleapis.com')) &&
      !next.signal
    ) {
      try {
        next = { ...next, signal: AbortSignal.timeout(20_000) };
      } catch {
        /* older runtimes */
      }
    }
    return realFetch(url, next);
  }) as typeof fetch;
}

async function loadStoredCreds(): Promise<FcmCredentials | null> {
  try {
    const row = await prisma.fcmDevice.findUnique({ where: { id: 'singleton' } });
    if (!row) return null;
    return openBytesOrNull<FcmCredentials>(row.credsCipher as Buffer);
  } catch {
    return null;
  }
}

async function persistCreds(creds: FcmCredentials, token: string | null): Promise<void> {
  const blob = sealBytes(creds);
  try {
    await prisma.fcmDevice.upsert({
      where: { id: 'singleton' },
      create: {
        id: 'singleton',
        credsCipher: blob,
        token,
        tokenUpdatedAt: new Date(),
        lastConnectAt: new Date(),
      },
      update: {
        credsCipher: blob,
        token,
        tokenUpdatedAt: new Date(),
        lastConnectAt: new Date(),
      },
    });
  } catch (e) {
    console.error('[riot-fcm] persistCreds failed', e);
  }
}

async function recordError(message: string): Promise<void> {
  try {
    await prisma.fcmDevice.update({
      where: { id: 'singleton' },
      data: { lastError: message.slice(0, 500) },
    });
  } catch {
    /* no row yet */
  }
}

// ── push dispatch ─────────────────────────────────────────────────────────

const ATTEMPT_MAX_AGE_MS = 3 * 60 * 1000;
const ATTEMPT_TTL_MS = 120_000;

function attemptAgeMs(v: string | number | undefined): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  if (!n || !Number.isFinite(n)) return null;
  const asMs = n < 1e12 ? n * 1000 : n;
  return Date.now() - asMs;
}

async function reverseGeocode(lat: number | null, lon: number | null): Promise<string | null> {
  if (lat === null || lon === null) return null;
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&zoom=10`;
    const r = await fetch(url, {
      headers: { 'user-agent': 'authenticator-web/1.0' },
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return null;
    const j = (await r.json().catch(() => null)) as {
      address?: Record<string, string>;
    } | null;
    const a = j?.address || {};
    const city = a.city || a.town || a.village || a.county || a.state;
    const parts = [city, a.country].filter(Boolean);
    return parts.length ? parts.join(', ') : null;
  } catch {
    return null;
  }
}

interface PushPayload {
  puuid?: string;
  suuid?: string;
  cluster?: string;
  riot_id_game_name?: string;
  riot_id_tag_line?: string;
  geolocation_latitude?: string;
  geolocation_longitude?: string;
  attempted_at?: string;
}

async function routePush(data: PushPayload, persistentId: string | undefined): Promise<void> {
  if (!data || !data.puuid || !data.suuid) return;
  const puuid = data.puuid;
  const suuid = data.suuid;

  // De-dup replays. @eneris/push-receiver resends anything we haven't ACKed
  // when it reconnects, so a prompt approved yesterday would re-fire on the
  // next socket bounce without this guard.
  if (persistentId) {
    if (pushSeen.has(persistentId)) return;
    pushSeen.add(persistentId);
    if (pushSeen.size > 500) pushSeen.clear();
  }
  if (suuidSeen.has(suuid)) return;

  const age = attemptAgeMs(data.attempted_at);
  if (age !== null && age > ATTEMPT_MAX_AGE_MS) return;

  const acct = await prisma.riotAccount.findUnique({ where: { puuid } });
  if (!acct) {
    // Fallback: match on Riot ID (an account that was renamed on Riot's side
    // still needs to be approvable). Heal the puuid so the next push hits.
    const gn = data.riot_id_game_name;
    const tl = data.riot_id_tag_line;
    if (!gn || !tl) return;
    const alt = await prisma.riotAccount.findFirst({
      where: { riotId: { equals: `${gn}#${tl}`, mode: 'insensitive' } },
    });
    if (!alt) return;
    try {
      await prisma.riotAccount.update({ where: { id: alt.id }, data: { puuid } });
    } catch {
      /* unique collision: another row already owns this puuid; skip */
      return;
    }
    await insertAttempt(alt.id, alt.userId, alt.riotId, data);
  } else {
    await insertAttempt(acct.id, acct.userId, acct.riotId, data);
  }

  if (suuidSeen.size > 500) suuidSeen.clear();
  suuidSeen.add(suuid);
}

async function insertAttempt(
  riotAccountId: string,
  userId: string,
  riotId: string,
  data: PushPayload,
): Promise<void> {
  const lat =
    typeof data.geolocation_latitude === 'string'
      ? Number.parseFloat(data.geolocation_latitude)
      : null;
  const lon =
    typeof data.geolocation_longitude === 'string'
      ? Number.parseFloat(data.geolocation_longitude)
      : null;
  const resolvedLat = lat !== null && Number.isFinite(lat) ? lat : null;
  const resolvedLon = lon !== null && Number.isFinite(lon) ? lon : null;
  const location =
    (await reverseGeocode(resolvedLat, resolvedLon)) ||
    (resolvedLat !== null && resolvedLon !== null
      ? `${resolvedLat}, ${resolvedLon}`
      : null);

  // Suppress a repeat if an unresolved pending attempt already exists for
  // the same suuid — can happen across worker restarts.
  if (data.suuid) {
    const existing = await prisma.loginAttempt.findFirst({
      where: { userId, suuid: data.suuid, status: 'pending' },
      select: { id: true },
    });
    if (existing) return;
  }

  await prisma.loginAttempt.create({
    data: {
      userId,
      riotAccountId,
      accountLabel: riotId,
      location,
      source: 'fcm',
      status: 'pending',
      suuid: data.suuid || null,
      cluster: data.cluster || null,
      puuid: data.puuid || null,
      gameName: data.riot_id_game_name || null,
      tagLine: data.riot_id_tag_line || null,
      latitude: resolvedLat,
      longitude: resolvedLon,
      expiresAt: new Date(Date.now() + ATTEMPT_TTL_MS),
    },
  });
}

// ── receiver lifecycle ─────────────────────────────────────────────────────

async function startReceiver(cfg: FcmConfig): Promise<string | null> {
  // Load the native-TCP push receiver lazily so a deploy without it (or
  // without the push identity env vars) still boots the rest of the API.
  let PushReceiverCtor: unknown;
  try {
    const mod = (await import('@eneris/push-receiver')) as {
      PushReceiver?: unknown;
      default?: unknown;
    };
    PushReceiverCtor = mod.PushReceiver || mod.default;
  } catch (e) {
    console.warn('[riot-fcm] @eneris/push-receiver not installed, push approvals disabled', e);
    return null;
  }
  if (typeof PushReceiverCtor !== 'function') {
    console.warn('[riot-fcm] push-receiver module missing PushReceiver export');
    return null;
  }

  patchFetch(cfg);
  credsCache = (await loadStoredCreds()) || null;

  const Ctor = PushReceiverCtor as new (opts: unknown) => {
    fcmToken: string | null;
    onCredentialsChanged: (
      cb: (ev: { newCredentials: FcmCredentials }) => void,
    ) => void;
    onNotification: (
      cb: (envelope: {
        persistentId?: string;
        message?: { data?: PushPayload };
      }) => void,
    ) => void;
    connect: () => Promise<void>;
    destroy?: () => void;
  };

  const r = new Ctor({
    firebase: {
      projectId: cfg.projectId,
      appId: cfg.appId,
      apiKey: cfg.apiKey,
      messagingSenderId: cfg.messagingSenderId,
    },
    bundleId: cfg.bundleId,
    credentials: credsCache || undefined,
    persistentIds: [],
  });

  r.onCredentialsChanged(({ newCredentials }) => {
    credsCache = newCredentials;
    const tok = (newCredentials?.fcm?.token as string | undefined) || null;
    persistCreds(newCredentials, tok).catch(() => {});
  });

  r.onNotification((envelope) => {
    const data = envelope?.message?.data;
    const pid = envelope?.persistentId;
    if (data) {
      routePush(data, pid).catch((e) => {
        console.error('[riot-fcm] routePush failed', e);
      });
    }
  });

  try {
    await r.connect();
  } catch (e) {
    console.error('[riot-fcm] connect failed', e);
    await recordError(String((e as Error)?.message || e));
    return null;
  }

  receiverSingleton = r;
  tokenSingleton = r.fcmToken || null;
  if (credsCache && tokenSingleton) {
    await persistCreds(credsCache, tokenSingleton);
  }
  return tokenSingleton;
}

export async function ensureFcm(): Promise<string | null> {
  if (tokenSingleton) return tokenSingleton;
  if (readyPromise) return readyPromise;
  const cfg = loadConfig();
  if (!cfg) {
    console.warn(
      '[riot-fcm] push identity missing (set RIOT_PUSH_* env vars); push approvals disabled',
    );
    return null;
  }
  readyPromise = (async () => {
    try {
      return await startReceiver(cfg);
    } catch (e) {
      console.error('[riot-fcm] ensureFcm failed', e);
      return null;
    }
  })();
  const token = await readyPromise;
  // Allow a later retry if the first start failed.
  if (!token) readyPromise = null;
  return token;
}

// Wait up to `maxMs` for an FCM token. Mirrors the Electron app's waitForFcm:
// the first-ever boot can take 5–12s against Google, and enrolling in that
// window would silently skip push registration.
export async function waitForFcm(maxMs: number = 12_000): Promise<string | null> {
  if (tokenSingleton) return tokenSingleton;
  const racer: Promise<string | null> = ensureFcm();
  const bail: Promise<string | null> = new Promise((resolve) =>
    setTimeout(() => resolve(null), maxMs),
  );
  const result = await Promise.race([racer, bail]);
  return result ?? tokenSingleton;
}

export async function registerFcmDevice(): Promise<{
  androidId: string | null;
  securityToken: string | null;
  fcmToken: string | null;
}> {
  const token = await waitForFcm();
  const creds = credsCache;
  const gcm = creds?.gcm || {};
  return {
    androidId: gcm.androidId !== undefined ? String(gcm.androidId) : null,
    securityToken: gcm.securityToken !== undefined ? String(gcm.securityToken) : null,
    fcmToken: token,
  };
}

export function getFcmToken(): string | null {
  return tokenSingleton;
}

export function fcmConfigured(): boolean {
  return !!loadConfig();
}
