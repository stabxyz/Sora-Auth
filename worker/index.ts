/**
 * FCM listener worker — ONE PushReceiver for the whole deploy.
 *
 *   Railway: run this as a SECOND service pointing at the same image.
 *   Set env START_CMD="npm run worker" on that service; the shared
 *   Dockerfile CMD honours it. Web service leaves START_CMD unset.
 *
 * Model: a single @eneris/push-receiver instance holds the ONLY MCS
 * socket to mtalk.google.com:5228. Its credentials live encrypted in
 * the FcmDevice singleton row (id:"singleton"):
 *   - credsCipher   AES-GCM sealed JSON of the full eneris bundle
 *                   ({ keys, fcm, gcm, config }). Null-sized on first boot.
 *   - token         plaintext FCM registration token (routing address,
 *                   not a secret). Every RiotAccount hands THIS value
 *                   to Riot's MPS PUT so Riot's pushes land here.
 *
 * On a push: the Firebase data payload carries puuid, so this worker
 * looks up RiotAccount by puuid (with a riotId fallback for a renamed
 * account whose puuid drifted) and writes one LoginAttempt row. The
 * web UI's existing 3-second poll surfaces it.
 *
 * Wake-up: Postgres LISTEN on channel 'riot_account_added'. The web
 * enroll route fires pg_notify when a new RiotAccount lands, so the
 * worker logs it immediately instead of waiting out the 15 s poll.
 *
 * Reconnect: exponential backoff, cap 30 s, forever.
 * Teardown: SIGTERM → close pg listener, destroy receiver, prisma
 *           $disconnect, exit.
 */

import { PushReceiver } from '@eneris/push-receiver';
import { PrismaClient } from '@prisma/client';
import { Client as PgClient, type Notification } from 'pg';
import {
  readPushConfig,
  patchFetchForFirebase,
  type PushConfig,
} from '../src/lib/push-config';
import { sealJsonBuffer, openJsonBuffer } from '../src/lib/vault-aes';
import type { FcmCredentials, RiotPushData } from '../src/lib/fcm/types';

const prisma = new PrismaClient({ log: ['warn', 'error'] });

const ATTEMPT_MAX_AGE_MS = 3 * 60 * 1000;
const ATTEMPT_TTL_MS = 2 * 60 * 1000;
const PERSISTENT_ID_CAP = 500;
const SUUID_CAP = 500;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
const HEARTBEAT_MS = 60_000;
// Server-side MCS heartbeat is 5 min. One missed cycle + a safety
// margin = quiet-threshold before the watchdog decides the stream is
// dead. If neither a push nor an ON_HEARTBEAT has arrived in this
// window, the watchdog forces a fresh socket.
const STALE_ACTIVITY_MS = 6 * 60 * 1000;
// Expired SigninSession rows are swept at this cadence so stale
// pending signins (and the Bytes blobs they carry) don't pile up.
const SIGNIN_SESSION_SWEEP_MS = 60_000;
// Fallback poll for new RiotAccount rows — the LISTEN/NOTIFY channel is
// the fast path, this just logs anything the wake-up missed. Override
// via WORKER_POLL_INTERVAL_SEC. Defaults to 15 s.
const POLL_FALLBACK_MS = (() => {
  const raw = process.env.WORKER_POLL_INTERVAL_SEC;
  if (!raw) return 15_000;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 1 ? n * 1000 : 15_000;
})();
const STARTUP_SETTLE_MS = 500;
const LISTEN_CHANNEL = 'riot_account_added';

type EnelisReceiver = InstanceType<typeof PushReceiver>;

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

class SharedPushReceiver {
  private receiver: EnelisReceiver | null = null;
  private backoffMs = BACKOFF_MIN_MS;
  private stopped = false;
  private connectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private missedHeartbeats = 0;
  // Seeded true once a live connect() resolves, flipped false on
  // ON_DISCONNECT, flipped true again on ON_CONNECT/ON_READY. The
  // underlying Client type exposes no connection-state property, so
  // the watchdog keys off this flag + lastActivityAt instead.
  private connected = false;
  // Updated on ON_HEARTBEAT (library acks/pings) and on every push
  // received. The passive-signal fallback uses this when the library
  // emits no state events: a long quiet window = assumed dead socket.
  private lastActivityAt = 0;
  private readonly persistentIds = new BoundedSet(PERSISTENT_ID_CAP);
  private readonly suuids = new BoundedSet(SUUID_CAP);
  private creds: FcmCredentials | null = null;

  constructor(private readonly cfg: PushConfig) {}

  async start(): Promise<void> {
    if (this.stopped) return;
    try {
      const row = await prisma.fcmDevice.findUnique({
        where: { id: 'singleton' },
      });
      if (row && row.credsCipher && (row.credsCipher as Buffer).length > 0) {
        try {
          const cred = openJsonBuffer<FcmCredentials>(row.credsCipher as Buffer);
          if (cred && typeof cred === 'object') this.creds = cred;
        } catch (e) {
          logErr('[worker] creds decrypt failed, will re-register', e);
          this.creds = null;
        }
      }
    } catch (e) {
      logErr('[worker] fcmDevice lookup', e);
    }
    await this.spin();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.connected = false;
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
      } catch (e) {
        logErr('[worker] destroy', e);
      }
    }
  }

  private async spin(): Promise<void> {
    if (this.stopped) return;

    let receiver: EnelisReceiver;
    try {
      receiver = new PushReceiver({
        firebase: {
          projectId: this.cfg.projectId,
          appId: this.cfg.appId,
          apiKey: this.cfg.apiKey,
          messagingSenderId: this.cfg.messagingSenderId,
        },
        bundleId: this.cfg.bundleId,
        // The library's credentials type is deeply nested; we store the
        // same shape JSON-sealed and pass it back unchanged.
        credentials:
          (this.creds as unknown as ConstructorParameters<
            typeof PushReceiver
          >[0]['credentials']) ?? undefined,
        persistentIds: [],
      });
    } catch (e) {
      await this.markError('construct-failed', e);
      this.scheduleReconnect();
      return;
    }

    this.receiver = receiver;
    this.connected = false;

    receiver.onCredentialsChanged(async ({ newCredentials }) => {
      try {
        const fresh = newCredentials as FcmCredentials | undefined;
        if (!fresh) return;
        this.creds = fresh;
        await this.persistCreds(fresh);
      } catch (e) {
        logErr('[worker] persist creds', e);
      }
    });

    receiver.onNotification((envelope) => {
      // Any decrypted push is proof the stream is live — bump activity
      // before dispatching so the watchdog can't falsely force-reconnect
      // during a burst of routed work.
      this.lastActivityAt = Date.now();
      void this.onPush(envelope);
    });

    // Connection-state events from @eneris/push-receiver's ClientEvents.
    // ON_CONNECT fires on raw socket connect; ON_READY fires after the
    // MCS LoginResponse — the real "stream is up" moment. ON_DISCONNECT
    // fires on socket close (library then schedules its own retry; we
    // also schedule ours so a retry wedge is covered either way).
    // ON_HEARTBEAT fires on every ping and ack — cheap liveness ticker.
    receiver.on('ON_CONNECT', () => {
      this.lastActivityAt = Date.now();
      logInfo('[worker] push receiver socket connected');
    });
    receiver.on('ON_READY', () => {
      this.connected = true;
      this.missedHeartbeats = 0;
      this.lastActivityAt = Date.now();
      logInfo('[worker] push receiver ready');
    });
    receiver.on('ON_HEARTBEAT', () => {
      this.lastActivityAt = Date.now();
    });
    receiver.on('ON_DISCONNECT', () => {
      if (!this.connected && !this.receiver) return;
      this.connected = false;
      logErr('[worker] push receiver disconnected', '');
      // Library will try its own retry via #socketRetry on close, but
      // that path can wedge (destroys socket mid-retry on some errors).
      // Tear down our instance and schedule a clean reconnect on our
      // backoff — belt and suspenders.
      void this.forceReconnect('on-disconnect');
    });

    try {
      await receiver.connect();
      this.backoffMs = BACKOFF_MIN_MS;
      this.missedHeartbeats = 0;
      this.connected = true;
      this.lastActivityAt = Date.now();
      // The receiver populates fcmToken once connected. Mirror it to
      // FcmDevice.token in case onCredentialsChanged did not fire with
      // the plaintext token in creds.fcm.token (it will on any fresh
      // registration, but a resume from stored creds may skip it).
      const token =
        (receiver as unknown as { fcmToken?: string | null }).fcmToken || null;
      if (token) await this.persistToken(token);
      logInfo(
        `[worker] push receiver connected; token=${token ? 'live' : 'cold'}`,
      );
      this.startHeartbeat();
    } catch (e) {
      this.connected = false;
      await this.markError('connect-failed', e);
      this.scheduleReconnect();
    }
  }

  private async persistCreds(creds: FcmCredentials): Promise<void> {
    const blob = sealJsonBuffer(creds);
    const rawToken = creds.fcm?.token;
    const freshToken =
      typeof rawToken === 'string' && rawToken.length > 0 ? rawToken : null;
    // UPDATE path must preserve the stored token when this credentials
    // emission is missing fcm.token — a resume or installation-token
    // refresh often arrives without the plaintext FCM token, and
    // nulling the DB field would unroute every RiotAccount's pushes.
    // Omit both fields in that case so Prisma keeps prior values.
    const updateData: {
      credsCipher: Buffer;
      token?: string;
      tokenUpdatedAt?: Date;
      lastConnectAt: Date;
      lastError: null;
    } = {
      credsCipher: blob,
      lastConnectAt: new Date(),
      lastError: null,
    };
    if (freshToken !== null) {
      updateData.token = freshToken;
      updateData.tokenUpdatedAt = new Date();
    }
    await prisma.fcmDevice.upsert({
      where: { id: 'singleton' },
      create: {
        id: 'singleton',
        credsCipher: blob,
        token: freshToken,
        tokenUpdatedAt: freshToken ? new Date() : null,
        lastConnectAt: new Date(),
        lastError: null,
      },
      update: updateData,
    });
  }

  private async persistToken(token: string): Promise<void> {
    try {
      const row = await prisma.fcmDevice.findUnique({
        where: { id: 'singleton' },
        select: { token: true },
      });
      if (!row) return; // onCredentialsChanged will land the row.
      if (row.token === token) return;
      await prisma.fcmDevice.update({
        where: { id: 'singleton' },
        data: {
          token,
          tokenUpdatedAt: new Date(),
          lastConnectAt: new Date(),
        },
      });
    } catch (e) {
      logErr('[worker] persistToken', e);
    }
  }

  private async markError(reason: string, err: unknown): Promise<void> {
    const msg = truncate(reason + ': ' + errMessage(err), 480);
    logErr('[worker]', msg);
    try {
      await prisma.fcmDevice.update({
        where: { id: 'singleton' },
        data: { lastError: msg },
      });
    } catch {
      // Row may not exist yet on first-boot failure — skip, next
      // successful connect will write the row.
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.stopped) return;
      if (!this.receiver) return;
      const now = Date.now();
      const quietFor = now - this.lastActivityAt;
      // Alive if the flag is set AND the stream has produced a push or
      // heartbeat recently. Either leg failing bumps missedHeartbeats;
      // two consecutive misses (2 * HEARTBEAT_MS of silence or a
      // disconnect flag that never cleared) forces a fresh socket.
      const alive = this.connected && quietFor < STALE_ACTIVITY_MS;
      if (alive) {
        this.missedHeartbeats = 0;
        return;
      }
      this.missedHeartbeats++;
      if (this.missedHeartbeats >= 2) {
        this.missedHeartbeats = 0;
        const reason = this.connected
          ? `stale-activity:${Math.floor(quietFor / 1000)}s`
          : 'flag-disconnected';
        void this.forceReconnect(reason);
      }
    }, HEARTBEAT_MS);
  }

  private async forceReconnect(reason: string): Promise<void> {
    if (this.stopped) return;
    logErr('[worker] force reconnect', reason);
    const r = this.receiver;
    this.receiver = null;
    this.connected = false;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (r) {
      try {
        await r.destroy();
      } catch {
        /* best-effort */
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
    if (
      attemptedAtMs !== null &&
      Date.now() - attemptedAtMs > ATTEMPT_MAX_AGE_MS
    ) {
      return;
    }

    const suuid = data.suuid?.trim();
    if (suuid) {
      if (this.suuids.has(suuid)) return;
      this.suuids.add(suuid);
    }

    const puuid = data.puuid?.trim();
    if (!puuid) {
      logErr('[worker] push without puuid', JSON.stringify(data));
      return;
    }

    let acct = await prisma.riotAccount.findUnique({
      where: { puuid },
      select: { id: true, userId: true, riotId: true },
    });
    if (!acct) {
      // Riot ID fallback for an account that was renamed on Riot's
      // side — the puuid may have been reissued; heal the row so the
      // next push hits.
      const gn = data.riot_id_game_name;
      const tl = data.riot_id_tag_line;
      if (gn && tl) {
        const alt = await prisma.riotAccount.findFirst({
          where: { riotId: { equals: `${gn}#${tl}`, mode: 'insensitive' } },
          select: { id: true, userId: true, riotId: true },
        });
        if (alt) {
          try {
            await prisma.riotAccount.update({
              where: { id: alt.id },
              data: { puuid },
            });
            acct = alt;
          } catch {
            // Another row already owns this puuid — bail.
            return;
          }
        }
      }
    }
    if (!acct) return;

    const lat = parseFloatSafe(data.geolocation_latitude);
    const lon = parseFloatSafe(data.geolocation_longitude);
    const expiresAt = new Date(Date.now() + ATTEMPT_TTL_MS);
    const gameName = data.riot_id_game_name ?? null;
    const tagLine = data.riot_id_tag_line ?? null;

    try {
      if (suuid) {
        const existing = await prisma.loginAttempt.findFirst({
          where: { userId: acct.userId, suuid, status: 'pending' },
          select: { id: true },
        });
        if (existing) return;
      }
      await prisma.loginAttempt.create({
        data: {
          userId: acct.userId,
          riotAccountId: acct.id,
          accountLabel: acct.riotId,
          status: 'pending',
          source: 'fcm',
          suuid: suuid ?? null,
          cluster: data.cluster ?? null,
          puuid,
          gameName,
          tagLine,
          latitude: lat,
          longitude: lon,
          expiresAt,
        },
      });
    } catch (e) {
      logErr('[worker] loginAttempt.create', e);
    }
  }
}

/**
 * Postgres LISTEN loop. A dedicated client (Prisma's pool won't hold a
 * LISTEN subscription). Reconnects with exponential backoff on any
 * error. Returns a close() that tears it down on SIGTERM.
 */
async function startPgListener(
  onNotify: (payload: string | undefined) => void,
): Promise<() => Promise<void>> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    logErr('[worker] DATABASE_URL missing; LISTEN disabled', '');
    return async () => {
      /* no-op */
    };
  }

  let stopped = false;
  let client: PgClient | null = null;
  let backoffMs = BACKOFF_MIN_MS;

  const spin = async (): Promise<void> => {
    if (stopped) return;
    const next = new PgClient({ connectionString: url });
    let retried = false;

    const retry = (): void => {
      if (retried) return;
      retried = true;
      if (stopped) return;
      next.removeAllListeners();
      next.end().catch(() => {});
      if (client === next) client = null;
      const delay = backoffMs;
      backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
      setTimeout(() => void spin(), delay);
    };

    next.on('notification', (msg: Notification) => {
      if (msg.channel !== LISTEN_CHANNEL) return;
      onNotify(msg.payload ?? undefined);
    });
    next.on('error', (e: Error) => {
      logErr('[worker] pg listener error', e);
      retry();
    });
    next.on('end', () => {
      if (!stopped) retry();
    });

    try {
      await next.connect();
      await next.query(`LISTEN ${LISTEN_CHANNEL}`);
      client = next;
      backoffMs = BACKOFF_MIN_MS;
      logInfo(`[worker] LISTEN ${LISTEN_CHANNEL} established`);
    } catch (e) {
      logErr('[worker] pg LISTEN connect failed', e);
      retry();
    }
  };

  void spin();

  return async (): Promise<void> => {
    stopped = true;
    const c = client;
    client = null;
    if (c) {
      try {
        c.removeAllListeners();
        await c.end();
      } catch {
        /* ignore */
      }
    }
  };
}

async function main(): Promise<void> {
  const loaded = readPushConfig();
  if (!loaded) {
    logInfo('[worker] push config missing; idling, will reload every 30 s');
    const idle = setInterval(() => {
      if (readPushConfig()) {
        clearInterval(idle);
        void main();
      }
    }, 30_000);
    return;
  }
  const cfg: PushConfig = loaded;
  patchFetchForFirebase(cfg);

  const receiver = new SharedPushReceiver(cfg);
  let shuttingDown = false;
  let lastSeenAt = new Date();
  let closeListener: (() => Promise<void>) | null = null;

  const handleWake = (payload: string | undefined): void => {
    // The wake is diagnostic — the shared receiver already routes any
    // puuid at push time by DB lookup, so there is no per-account
    // state to refresh. Log the id so operators can tell the LISTEN
    // path is alive.
    const id = (payload || '').trim();
    logInfo(`[worker] wake: riot_account_added id=${id || '<empty>'}`);
    lastSeenAt = new Date(); // Mute the poll's "new rows since" bark.
  };

  try {
    closeListener = await startPgListener(handleWake);
  } catch (e) {
    logErr('[worker] startPgListener', e);
  }

  try {
    await receiver.start();
  } catch (e) {
    logErr('[worker] receiver start', e);
  }

  // Fallback poll: counts RiotAccount rows created since the last
  // sweep. The LISTEN channel is the fast path; this catches anything
  // the NOTIFY missed and keeps a visible heartbeat in logs.
  const pollTimer = setInterval(() => {
    (async () => {
      if (shuttingDown) return;
      try {
        const count = await prisma.riotAccount.count({
          where: { createdAt: { gt: lastSeenAt } },
        });
        if (count > 0) {
          logInfo(
            `[worker] poll: ${count} new RiotAccount(s) since ${lastSeenAt.toISOString()}`,
          );
          lastSeenAt = new Date();
        }
      } catch (e) {
        logErr('[worker] poll', e);
      }
    })().catch((e) => logErr('[worker] poll outer', e));
  }, POLL_FALLBACK_MS);

  // Expired SigninSession sweeper. Signin flows seed a row with a
  // short-lived expiresAt for each MFA/captcha step; abandoned flows
  // leave behind the row (plus its encrypted cookieJar/accessToken
  // Bytes blobs). Run every 60 s, delete anything past expiresAt, log
  // only when the sweep actually removed rows.
  const signinSessionSweeper = setInterval(() => {
    (async () => {
      if (shuttingDown) return;
      try {
        const res = await prisma.signinSession.deleteMany({
          where: { expiresAt: { lt: new Date() } },
        });
        if (res.count > 0) {
          logInfo(`[worker] signinSession sweep: deleted ${res.count}`);
        }
      } catch (e) {
        logErr('[worker] signinSession sweep', e);
      }
    })().catch((e) => logErr('[worker] signinSession sweep outer', e));
  }, SIGNIN_SESSION_SWEEP_MS);

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo(`[worker] ${signal} received, draining`);
    clearInterval(pollTimer);
    clearInterval(signinSessionSweeper);
    if (closeListener) {
      try {
        await closeListener();
      } catch (e) {
        logErr('[worker] close listener', e);
      }
    }
    try {
      await receiver.stop();
    } catch (e) {
      logErr('[worker] receiver stop', e);
    }
    try {
      await prisma.$disconnect();
    } catch (e) {
      logErr('[worker] prisma disconnect', e);
    }
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('uncaughtException', (err) =>
    logErr('[worker] uncaughtException', err),
  );
  process.on('unhandledRejection', (err) =>
    logErr('[worker] unhandledRejection', err),
  );

  await new Promise((resolve) => setTimeout(resolve, STARTUP_SETTLE_MS));
  logInfo('[worker] running; one shared receiver, LISTEN + 15 s fallback');
}

void main().catch((err) => {
  logErr('[worker] fatal', err);
  process.exit(1);
});
