/**
 * FCM listener worker.
 *
 *   Railway: run this as a SECOND service pointing at the same image.
 *   Set env START_CMD="npm run worker" on that service; the shared Dockerfile
 *   CMD honours it. Web service leaves START_CMD unset.
 *
 * Model: one @eneris/push-receiver instance per RiotAccount. Each listener
 * holds its own MCS socket to mtalk.google.com:5228. Credentials live
 * encrypted on the RiotAccount row as Bytes columns:
 *   - riotDeviceToken: AES-GCM sealed JSON of the full eneris credentials bundle
 *                     ({ keys, fcm, gcm, config }). Null → first-time registration.
 *   - fcmAndroidId / fcmSecurityToken: convenience mirrors of the gcm half for
 *     any code path that only needs those two values.
 *
 * Pushes land as LoginAttempt rows for the web UI's existing 3-second poll.
 *
 * Reconnect: per-listener exponential backoff, cap 30s, forever.
 * Teardown : SIGTERM → stop new pushes, destroy every receiver, prisma $disconnect, exit.
 */

import { PushReceiver } from '@eneris/push-receiver';
import { PrismaClient } from '@prisma/client';
import { readPushConfig, patchFetchForFirebase, type PushConfig } from '../src/lib/push-config';
import {
  sealJsonBuffer,
  openJsonBuffer,
  sealString,
} from '../src/lib/vault-aes';
import type { FcmCredentials, RiotPushData } from '../src/lib/fcm/types';

const prisma = new PrismaClient({ log: ['warn', 'error'] });

const ATTEMPT_MAX_AGE_MS = 3 * 60 * 1000;
const ATTEMPT_TTL_MS = 2 * 60 * 1000;
const PERSISTENT_ID_CAP = 500;
const SUUID_CAP = 500;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
// How often the worker sweeps RiotAccount rows for attach/detach. Override
// via env WORKER_POLL_INTERVAL_SEC; defaults to 15s.
const POLL_NEW_MS = (() => {
  const raw = process.env.WORKER_POLL_INTERVAL_SEC;
  if (!raw) return 15_000;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 1 ? n * 1000 : 15_000;
})();
const HEARTBEAT_MS = 60_000;
const STARTUP_SETTLE_MS = 500;

type EnelisReceiver = InstanceType<typeof PushReceiver>;

interface AccountSnapshot {
  id: string;
  userId: string;
  riotId: string;
  puuid: string;
  riotDeviceToken: Uint8Array | null;
}

class RiotPushListener {
  private receiver: EnelisReceiver | null = null;
  private backoffMs = BACKOFF_MIN_MS;
  private stopped = false;
  private connectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private missedHeartbeats = 0;
  private persistentIds = new BoundedSet(PERSISTENT_ID_CAP);
  private suuids = new BoundedSet(SUUID_CAP);

  constructor(
    private readonly snapshot: AccountSnapshot,
    private readonly cfg: PushConfig,
  ) {}

  async start(): Promise<void> {
    if (this.stopped) return;
    await this.spin();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    const r = this.receiver;
    this.receiver = null;
    if (r) {
      try {
        await r.destroy();
      } catch (err) {
        logErr(`[listener ${this.snapshot.riotId}] destroy`, err);
      }
    }
  }

  private async spin(): Promise<void> {
    if (this.stopped) return;

    let creds: FcmCredentials | undefined;
    if (this.snapshot.riotDeviceToken && this.snapshot.riotDeviceToken.length > 0) {
      try {
        creds = openJsonBuffer<FcmCredentials>(this.snapshot.riotDeviceToken);
      } catch (err) {
        await this.markError('decrypt-failed', err);
        return;
      }
    }

    let receiver: EnelisReceiver;
    try {
      // The library's ClientConfig['credentials'] is deeply typed; we store
      // the same shape JSON-sealed and pass it back unchanged, so cast via
      // unknown to avoid pulling the subpath type.
      receiver = new PushReceiver({
        firebase: {
          projectId: this.cfg.projectId,
          appId: this.cfg.appId,
          apiKey: this.cfg.apiKey,
          messagingSenderId: this.cfg.messagingSenderId,
        },
        bundleId: this.cfg.bundleId,
        credentials: (creds as unknown as ConstructorParameters<typeof PushReceiver>[0]['credentials']) ?? undefined,
        persistentIds: [],
      });
    } catch (err) {
      await this.markError('construct-failed', err);
      this.scheduleReconnect();
      return;
    }

    this.receiver = receiver;

    receiver.onCredentialsChanged(async ({ newCredentials }) => {
      try {
        const fresh = newCredentials as FcmCredentials | undefined;
        if (!fresh) return;
        const sealed = sealJsonBuffer(fresh);
        const data: {
          riotDeviceToken: Buffer;
          fcmAndroidId?: Buffer;
          fcmSecurityToken?: Buffer;
        } = { riotDeviceToken: sealed };
        if (typeof fresh.gcm?.androidId === 'string' && fresh.gcm.androidId.length > 0) {
          data.fcmAndroidId = sealString(fresh.gcm.androidId);
        }
        if (typeof fresh.gcm?.securityToken === 'string' && fresh.gcm.securityToken.length > 0) {
          data.fcmSecurityToken = sealString(fresh.gcm.securityToken);
        }
        await prisma.riotAccount.update({
          where: { id: this.snapshot.id },
          data,
        });
        this.snapshot.riotDeviceToken = sealed;
      } catch (err) {
        logErr(`[listener ${this.snapshot.riotId}] persist creds`, err);
      }
    });

    receiver.onNotification((envelope) => {
      void this.onPush(envelope);
    });

    try {
      await receiver.connect();
      this.backoffMs = BACKOFF_MIN_MS;
      this.missedHeartbeats = 0;
      await prisma.riotAccount.update({
        where: { id: this.snapshot.id },
        data: {
          pushState: 'registered',
          pushLastSyncAt: new Date(),
          pushLastError: null,
        },
      });
      this.startHeartbeat();
    } catch (err) {
      await this.markError('connect-failed', err);
      this.scheduleReconnect();
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.stopped) return;
      const r = this.receiver as unknown as { isConnected?: boolean };
      const alive = typeof r?.isConnected === 'boolean' ? r.isConnected : true;
      if (alive) {
        this.missedHeartbeats = 0;
        return;
      }
      this.missedHeartbeats++;
      if (this.missedHeartbeats >= 2) {
        this.missedHeartbeats = 0;
        void this.forceReconnect('heartbeat-dead');
      }
    }, HEARTBEAT_MS);
  }

  private async forceReconnect(reason: string): Promise<void> {
    if (this.stopped) return;
    logErr(`[listener ${this.snapshot.riotId}] force reconnect`, reason);
    const r = this.receiver;
    this.receiver = null;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (r) {
      try {
        await r.destroy();
      } catch {
        // best-effort
      }
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    const delay = this.backoffMs + Math.floor(Math.random() * 500);
    this.backoffMs = Math.min(this.backoffMs * 2, BACKOFF_MAX_MS);
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      void this.spin();
    }, delay);
  }

  private async markError(reason: string, err: unknown): Promise<void> {
    const msg = truncate(reason + ': ' + errMessage(err), 480);
    logErr(`[listener ${this.snapshot.riotId}]`, msg);
    try {
      await prisma.riotAccount.update({
        where: { id: this.snapshot.id },
        data: { pushState: 'failed', pushLastError: msg },
      });
    } catch (e) {
      logErr(`[listener ${this.snapshot.riotId}] markError persist`, e);
    }
  }

  private async onPush(envelope: unknown): Promise<void> {
    if (this.stopped) return;
    let persistentId: string | undefined;
    let data: RiotPushData | undefined;
    try {
      const env = envelope as {
        persistentId?: string;
        message?: { data?: Record<string, string> };
      };
      persistentId = env.persistentId;
      data = env.message?.data as RiotPushData | undefined;
    } catch {
      return;
    }
    if (!data) return;
    if (persistentId && this.persistentIds.has(persistentId)) return;
    if (persistentId) this.persistentIds.add(persistentId);

    const attemptedAtMs = parseAttemptedAt(data.attempted_at);
    if (attemptedAtMs !== null && Date.now() - attemptedAtMs > ATTEMPT_MAX_AGE_MS) return;

    const suuid = data.suuid?.trim();
    if (suuid) {
      if (this.suuids.has(suuid)) return;
      this.suuids.add(suuid);
    }

    const lat = parseFloatSafe(data.geolocation_latitude);
    const lon = parseFloatSafe(data.geolocation_longitude);
    const expiresAt = new Date(Date.now() + ATTEMPT_TTL_MS);
    const gameName = data.riot_id_game_name ?? null;
    const tagLine = data.riot_id_tag_line ?? null;

    try {
      await prisma.loginAttempt.create({
        data: {
          userId: this.snapshot.userId,
          riotAccountId: this.snapshot.id,
          accountLabel: this.snapshot.riotId,
          status: 'pending',
          source: 'fcm',
          suuid: suuid ?? null,
          cluster: data.cluster ?? null,
          puuid: data.puuid ?? this.snapshot.puuid,
          gameName,
          tagLine,
          latitude: lat,
          longitude: lon,
          expiresAt,
        },
      });
    } catch (err) {
      logErr(`[listener ${this.snapshot.riotId}] loginAttempt.create`, err);
    }
  }
}

class BoundedSet {
  private readonly set = new Set<string>();
  private readonly order: string[] = [];
  constructor(private readonly cap: number) {}
  has(id: string): boolean {
    return this.set.has(id);
  }
  add(id: string): void {
    if (this.set.has(id)) return;
    this.set.add(id);
    this.order.push(id);
    while (this.order.length > this.cap) {
      const dropped = this.order.shift();
      if (dropped !== undefined) this.set.delete(dropped);
    }
  }
}

function parseAttemptedAt(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? Math.floor(n * 1000) : Math.floor(n);
}

function parseFloatSafe(s: string | undefined): number | null {
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return typeof err === 'string' ? err : JSON.stringify(err);
  } catch {
    return 'unknown';
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) : s;
}

function logErr(tag: string, err: unknown): void {
  const msg = errMessage(err);
  process.stderr.write(`${new Date().toISOString()} ${tag} ${msg}\n`);
}

function logInfo(msg: string): void {
  process.stdout.write(`${new Date().toISOString()} ${msg}\n`);
}

async function main(): Promise<void> {
  const loaded = readPushConfig();
  if (!loaded) {
    logInfo('[worker] push config missing; idling as a no-op with periodic reload');
    const idle = setInterval(() => {
      if (readPushConfig()) {
        clearInterval(idle);
        void main();
      }
    }, 30_000);
    return;
  }
  // Pin after the narrow so TS keeps the PushConfig type inside the
  // closures (refresh, shutdown) defined below.
  const cfg: PushConfig = loaded;
  patchFetchForFirebase(cfg);

  const listeners = new Map<string, RiotPushListener>();
  let shuttingDown = false;

  async function refresh(): Promise<void> {
    if (shuttingDown) return;
    const rows = await prisma.riotAccount.findMany({
      select: {
        id: true,
        userId: true,
        riotId: true,
        puuid: true,
        riotDeviceToken: true,
      },
    });
    const live = new Set<string>();
    for (const row of rows) {
      live.add(row.id);
      if (listeners.has(row.id)) continue;
      const snapshot: AccountSnapshot = {
        id: row.id,
        userId: row.userId,
        riotId: row.riotId,
        puuid: row.puuid,
        riotDeviceToken: row.riotDeviceToken as Uint8Array | null,
      };
      const listener = new RiotPushListener(snapshot, cfg);
      listeners.set(row.id, listener);
      logInfo(`[worker] attach listener ${row.riotId} (${row.id})`);
      void listener.start().catch((err) => logErr(`[worker] start ${row.id}`, err));
    }
    for (const [id, listener] of Array.from(listeners.entries())) {
      if (live.has(id)) continue;
      listeners.delete(id);
      logInfo(`[worker] detach listener ${id}`);
      void listener.stop().catch((err) => logErr(`[worker] stop ${id}`, err));
    }
  }

  try {
    await refresh();
  } catch (err) {
    logErr('[worker] initial refresh', err);
  }

  const pollTimer = setInterval(() => {
    void refresh().catch((err) => logErr('[worker] refresh', err));
  }, POLL_NEW_MS);

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo(`[worker] ${signal} received, draining`);
    clearInterval(pollTimer);
    const stops = Array.from(listeners.values()).map((l) =>
      l.stop().catch((err) => logErr('[worker] stop during shutdown', err)),
    );
    await Promise.allSettled(stops);
    listeners.clear();
    try {
      await prisma.$disconnect();
    } catch (err) {
      logErr('[worker] prisma disconnect', err);
    }
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('uncaughtException', (err) => logErr('[worker] uncaughtException', err));
  process.on('unhandledRejection', (err) => logErr('[worker] unhandledRejection', err));

  await new Promise((resolve) => setTimeout(resolve, STARTUP_SETTLE_MS));
  logInfo(`[worker] running; ${listeners.size} listener(s)`);
}

void main().catch((err) => {
  logErr('[worker] fatal', err);
  process.exit(1);
});
