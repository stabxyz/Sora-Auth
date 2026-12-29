// Server-to-Riot HTTP for the sign-in → enroll → push-approvals flow. There
// is no Electron webview on the web: every endpoint is driven directly, with
// a CookieJar persisted across the SigninSession's auth, captcha and mfa
// stages, and with the stored SSO cookies later used to re-mint a ritoplus
// access token so push approvals survive restarts.
//
// Reference shapes (exact, taken from the Electron build):
//   POST  https://auth.riotgames.com/api/v1/authorization
//   PUT   https://auth.riotgames.com/api/v1/authentication
//   GET   https://account.riotgames.com/
//   GET   https://account.riotgames.com/api/account/v1/user
//   GET   https://account.riotgames.com/api/mfa/v2/factors
//   POST  https://account.riotgames.com/api/mfa/v2/factors/riotmobile/enable
//   POST  https://api.account.riotgames.com/mfa/v1/factor/riotmobile/verify
//   PUT   https://riot-geo.mps.si.riotgames.com/mps/v1/app/riotmobile-mfa/device
//   POST  https://authenticate.riotgames.com/api/v1/session/totp-verification

import { totp } from '@/lib/totp';
import { CookieJar } from './cookie-jar';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export const ACCOUNT_ORIGIN = 'https://account.riotgames.com';
const AUTHORIZE_URL = 'https://auth.riotgames.com/api/v1/authorization';
const AUTHENTICATE_URL = 'https://auth.riotgames.com/api/v1/authentication';
const USERINFO_URL = `${ACCOUNT_ORIGIN}/api/account/v1/user`;
const FACTORS_URL = `${ACCOUNT_ORIGIN}/api/mfa/v2/factors`;
const ENABLE_URL = `${ACCOUNT_ORIGIN}/api/mfa/v2/factors/riotmobile/enable`;
const VERIFY_URL = 'https://api.account.riotgames.com/mfa/v1/factor/riotmobile/verify';
const MPS_URL = 'https://riot-geo.mps.si.riotgames.com/mps/v1/app/riotmobile-mfa/device';
const RESPOND_URL = 'https://authenticate.riotgames.com/api/v1/session/totp-verification';

const RITOPLUS_BODY = {
  client_id: 'ritoplus',
  nonce: '1',
  redirect_uri: 'http://localhost/redirect',
  response_type: 'token id_token',
  scope:
    'openid account link ban lol summoner offline_access riot://riot.authenticator/session.auth',
} as const;

export const SSO_COOKIE_NAMES = [
  'ssid',
  'clid',
  'csid',
  'tdid',
  'sub',
  'ccid',
  'asid',
] as const;

export type SsoCookies = Partial<Record<(typeof SSO_COOKIE_NAMES)[number], string>>;

// Riot shows this label on the account's security / login-history page, so a
// bench-y name would stand out. Keep it looking like an actual phone, and
// vary it so many accounts enrolled from this deploy don't all claim the
// same device.
export const DEVICE_POOL: readonly string[] = [
  'iPhone 15 Pro',
  'iPhone 15',
  'iPhone 14 Pro',
  'iPhone 14',
  'iPhone 13',
  'Pixel 8 Pro',
  'Pixel 8',
  'Pixel 7',
  'Galaxy S24',
  'Galaxy S24 Ultra',
  'Galaxy S23',
  'Galaxy S23 Ultra',
  'Galaxy A54',
  'OnePlus 12',
  'OnePlus 11',
  'Redmi Note 13 Pro',
  'Xiaomi 14',
  'Nothing Phone (2)',
];

export function randomDeviceName(): string {
  return DEVICE_POOL[Math.floor(Math.random() * DEVICE_POOL.length)];
}

// ── low-level request ──────────────────────────────────────────────────────

interface RiotResponse {
  status: number;
  ok: boolean;
  json: unknown;
  text: string;
  headers: Headers;
}

interface RiotRequestOpts {
  method?: string;
  body?: unknown;
  csrf?: string;
  bearer?: string;
  extraHeaders?: Record<string, string>;
  timeoutMs?: number;
}

async function riotFetch(
  jar: CookieJar,
  url: string,
  opts: RiotRequestOpts = {},
): Promise<RiotResponse> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    'user-agent': UA,
  };
  if (opts.body !== undefined && opts.body !== null) headers['content-type'] = 'application/json';
  if (opts.csrf) {
    headers['csrf-token'] = opts.csrf;
    headers['origin'] = ACCOUNT_ORIGIN;
    headers['referer'] = ACCOUNT_ORIGIN + '/';
  }
  if (opts.bearer) headers['authorization'] = `Bearer ${opts.bearer}`;
  if (opts.extraHeaders) for (const [k, v] of Object.entries(opts.extraHeaders)) headers[k] = v;

  const cookie = jar.cookieHeader(url);
  if (cookie) headers['cookie'] = cookie;

  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined && opts.body !== null ? JSON.stringify(opts.body) : undefined,
    redirect: 'manual',
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
  });
  jar.absorbResponse(url, res);
  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, ok: res.ok, json, text, headers: res.headers };
}

// ── sign-in state machine ──────────────────────────────────────────────────

export type SignInResult =
  | {
      stage: 'ok';
      accessToken: string;
      idToken: string;
      expiresIn: number;
    }
  | {
      stage: 'need_mfa';
      emailHint: string;
      method: string;
      codeLength: number;
    }
  | {
      stage: 'need_captcha';
      sitekey: string;
      kind: 'hcaptcha';
    }
  | {
      stage: 'auth_failure';
      message: string;
    }
  | {
      stage: 'rate_limited';
      retryAfterMs: number;
    }
  | {
      stage: 'error';
      status: number;
      message: string;
    };

interface AuthEnvelope {
  type?: string;
  error?: string;
  country?: string;
  multifactor?: {
    email?: string;
    method?: string;
    multiFactorCodeLength?: number;
  };
  captcha?: {
    hcaptcha?: { key?: string; data?: string };
  };
  response?: {
    parameters?: {
      uri?: string;
    };
  };
}

function interpretAuth(r: RiotResponse): SignInResult {
  if (r.status === 429) {
    const retry = Number.parseInt(r.headers.get('retry-after') || '0', 10);
    return {
      stage: 'rate_limited',
      retryAfterMs: Number.isFinite(retry) && retry > 0 ? retry * 1000 : 60_000,
    };
  }
  const j = r.json as AuthEnvelope | null;
  if (!j) return { stage: 'error', status: r.status, message: r.text.slice(0, 500) };
  if (j.type === 'response') {
    const uri = j.response?.parameters?.uri || '';
    const at = extractUriParam(uri, 'access_token');
    const it = extractUriParam(uri, 'id_token') || '';
    const exp = Number.parseInt(extractUriParam(uri, 'expires_in') || '0', 10);
    if (!at) return { stage: 'error', status: r.status, message: 'no access_token in response uri' };
    return { stage: 'ok', accessToken: at, idToken: it, expiresIn: Number.isFinite(exp) ? exp : 0 };
  }
  if (j.type === 'multifactor') {
    return {
      stage: 'need_mfa',
      emailHint: j.multifactor?.email || '',
      method: j.multifactor?.method || 'email',
      codeLength: j.multifactor?.multiFactorCodeLength || 6,
    };
  }
  const sitekey = j.captcha?.hcaptcha?.key;
  if (sitekey) return { stage: 'need_captcha', sitekey, kind: 'hcaptcha' };
  if (j.type === 'auth' && j.error) {
    return { stage: 'auth_failure', message: String(j.error) };
  }
  return { stage: 'error', status: r.status, message: r.text.slice(0, 500) };
}

function extractUriParam(uri: string, key: string): string | null {
  // Riot returns tokens in the fragment (`#access_token=…`), so a URL parser
  // won't see them as query params. Match raw with a strict allowlist.
  const re = new RegExp(`[#&?]${key}=([^&#]+)`);
  const m = re.exec(uri);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function signIn(
  jar: CookieJar,
  username: string,
  password: string,
): Promise<SignInResult> {
  // 1) /authorization seeds the cookie jar and asserts the ritoplus client.
  //    On a fresh jar it always answers `type:'auth'` with no challenge;
  //    we don't branch on its result, only on the next step's.
  await riotFetch(jar, AUTHORIZE_URL, { method: 'POST', body: RITOPLUS_BODY });
  // 2) /authentication carries the actual credentials.
  const r = await riotFetch(jar, AUTHENTICATE_URL, {
    method: 'PUT',
    body: {
      type: 'auth',
      username,
      password,
      remember: true,
      language: 'en_US',
    },
  });
  return interpretAuth(r);
}

export async function submitCaptcha(
  jar: CookieJar,
  username: string,
  password: string,
  sitekey: string,
  captchaToken: string,
): Promise<SignInResult> {
  // Single-shot: hCaptcha tokens are one-use, so there is exactly one
  // /authentication PUT per solve. Riot's embedded flow uses the space-
  // delimited `hcaptcha <sitekey> <token>` form; the RE'd Electron build
  // ships the same shape. If Riot replays the captcha challenge, the
  // caller is expected to force the UI to produce a fresh token — a
  // retry here with the burned token would always fail.
  const body = {
    type: 'auth' as const,
    username,
    password,
    remember: true,
    language: 'en_US',
    captcha: `hcaptcha ${sitekey} ${captchaToken}`,
  };
  const r = await riotFetch(jar, AUTHENTICATE_URL, { method: 'PUT', body });
  return interpretAuth(r);
}

export async function submitMfaCode(jar: CookieJar, code: string): Promise<SignInResult> {
  const r = await riotFetch(jar, AUTHENTICATE_URL, {
    method: 'PUT',
    body: {
      type: 'multifactor',
      code,
      rememberDevice: true,
    },
  });
  return interpretAuth(r);
}

// ── post-signin helpers ────────────────────────────────────────────────────

export async function mintRitoplus(
  jar: CookieJar,
): Promise<{ accessToken: string; idToken: string } | null> {
  const r = await riotFetch(jar, AUTHORIZE_URL, { method: 'POST', body: RITOPLUS_BODY });
  const j = r.json as AuthEnvelope | null;
  if (!r.ok || !j || j.type !== 'response') return null;
  const uri = j.response?.parameters?.uri || '';
  const at = extractUriParam(uri, 'access_token');
  const it = extractUriParam(uri, 'id_token');
  if (!at) return null;
  return { accessToken: at, idToken: it || '' };
}

export async function mintAccessTokenFromCookies(
  cookies: SsoCookies | null | undefined,
): Promise<string | null> {
  if (!cookies || !cookies.ssid) return null;
  const header = Object.entries(cookies)
    .filter(([, v]) => !!v)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  try {
    const res = await fetch(AUTHORIZE_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': UA,
        cookie: header,
      },
      body: JSON.stringify(RITOPLUS_BODY),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let j: AuthEnvelope | null = null;
    try {
      j = text ? (JSON.parse(text) as AuthEnvelope) : null;
    } catch {
      j = null;
    }
    if (!j || j.type !== 'response') return null;
    const uri = j.response?.parameters?.uri || '';
    return extractUriParam(uri, 'access_token');
  } catch {
    return null;
  }
}

export interface RiotUserInfo {
  puuid: string;
  gameName: string;
  tagLine: string;
  sub: string | null;
  raw: Record<string, unknown>;
}

export async function fetchUserinfo(jar: CookieJar): Promise<RiotUserInfo> {
  const r = await riotFetch(jar, USERINFO_URL);
  if (!r.ok || !r.json) {
    throw new Error(`userinfo failed (HTTP ${r.status})`);
  }
  const raw = r.json as Record<string, unknown>;
  const alias = (raw.alias as Record<string, unknown> | undefined) || {};
  const puuid = String(raw.puuid || raw.sub || '');
  return {
    puuid,
    gameName: String(alias.game_name || ''),
    tagLine: String(alias.tag_line || ''),
    sub: raw.sub ? String(raw.sub) : null,
    raw,
  };
}

export function formatRiotId(u: { gameName: string; tagLine: string }): string {
  if (u.gameName && u.tagLine) return `${u.gameName}#${u.tagLine}`;
  return u.gameName || 'Unknown';
}

export async function fetchCsrf(jar: CookieJar): Promise<string | null> {
  try {
    const res = await fetch(ACCOUNT_ORIGIN + '/', {
      headers: {
        'user-agent': UA,
        accept: 'text/html,*/*;q=0.8',
        cookie: jar.cookieHeader(ACCOUNT_ORIGIN + '/'),
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    jar.absorbResponse(ACCOUNT_ORIGIN + '/', res);
    const html = await res.text();
    const m =
      /<meta[^>]+name=["']csrf-token["'][^>]+content=["']([^"']+)["']/i.exec(html) ||
      /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']csrf-token["']/i.exec(html);
    if (m) return m[1];
  } catch {
    /* fall through */
  }
  const c = jar.all().find((x) => /csrf/i.test(x.name));
  return c?.value || null;
}

export async function fetchFactors(
  jar: CookieJar,
  csrf: string | null,
): Promise<Array<Record<string, unknown>>> {
  const r = await riotFetch(jar, FACTORS_URL, { csrf: csrf || undefined });
  const j = r.json as Array<Record<string, unknown>> | { factors?: Array<Record<string, unknown>> } | null;
  if (Array.isArray(j)) return j;
  if (j && Array.isArray((j as { factors?: unknown[] }).factors)) {
    return (j as { factors: Array<Record<string, unknown>> }).factors;
  }
  return [];
}

export async function enableRiotMobile(
  jar: CookieJar,
  csrf: string,
): Promise<{ ok: boolean; status: number; secret: string | null; text: string }> {
  const r = await riotFetch(jar, ENABLE_URL, { method: 'POST', csrf });
  const j = r.json as { secret?: string } | null;
  return { ok: r.ok, status: r.status, secret: j?.secret || null, text: r.text };
}

export async function verifyRiotMobile(
  jar: CookieJar,
  accessToken: string,
  seed: string,
  device: string,
): Promise<{ ok: boolean; status: number; text: string }> {
  const otp = await computeTotp(seed);
  const r = await riotFetch(jar, VERIFY_URL, {
    method: 'POST',
    bearer: accessToken,
    body: { device, otp },
  });
  return { ok: r.ok, status: r.status, text: r.text };
}

// DELETE /api/mfa/v2/factors/riotmobile — tells Riot to drop the mobile
// authenticator factor server-side. Used when the user rolls back a
// partial enrollment (verify or push registration failed) or removes an
// account with ?revoke=1. Needs the cookie jar's authenticated session
// plus the account page's csrf token (same requirement as enable).
const DISABLE_URL = `${ACCOUNT_ORIGIN}/api/mfa/v2/factors/riotmobile`;

export async function disableRiotMobile(
  jar: CookieJar,
  csrf: string,
): Promise<{ ok: boolean; status: number; text: string }> {
  // Rollback-grade: NEVER throws. The caller is already in a brick-
  // prevention window — a thrown promise here would defeat the point of
  // calling us. Any transport failure is reported as ok:false with
  // status:0, and 404 (factor already gone) is treated as success
  // because the user's rotated seed is no longer on Riot either way.
  //
  // Stale csrf → Riot answers 401/403 on the DELETE. We refresh the csrf
  // via the account page and retry once before giving up.
  try {
    const first = await riotFetch(jar, DISABLE_URL, { method: 'DELETE', csrf });
    if (first.ok || first.status === 204 || first.status === 404) {
      return { ok: true, status: first.status, text: first.text };
    }
    if (first.status === 401 || first.status === 403) {
      const fresh = await fetchCsrf(jar).catch(() => null);
      if (fresh && fresh !== csrf) {
        try {
          const second = await riotFetch(jar, DISABLE_URL, { method: 'DELETE', csrf: fresh });
          const ok2 = second.ok || second.status === 204 || second.status === 404;
          return { ok: ok2, status: second.status, text: second.text };
        } catch (e) {
          return {
            ok: false,
            status: 0,
            text: `disable retry network: ${(e as Error).message || 'unknown'}`,
          };
        }
      }
    }
    return { ok: false, status: first.status, text: first.text };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      text: `disable network: ${(e as Error).message || 'unknown'}`,
    };
  }
}

export function readSsoCookies(jar: CookieJar): SsoCookies {
  const out: SsoCookies = {};
  for (const c of jar.all()) {
    if (!c.value) continue;
    if (!(SSO_COOKIE_NAMES as readonly string[]).includes(c.name)) continue;
    const host = c.domain.replace(/^\./, '');
    if (host !== 'riotgames.com' && !host.endsWith('.riotgames.com')) continue;
    (out as Record<string, string>)[c.name] = c.value;
  }
  return out;
}

// ── push device registration ───────────────────────────────────────────────

export async function registerMpsDevice(
  accessToken: string,
  fcmToken: string,
): Promise<{ ok: boolean; status: number; text: string }> {
  const res = await fetch(MPS_URL, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': UA,
    },
    body: JSON.stringify({ device_token: fcmToken, platform: 'android', locale: 'en-US' }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, text };
}

// ── respond to a pushed login attempt ──────────────────────────────────────

export interface RespondArgs {
  suuid: string;
  cluster: string;
  puuid: string;
  totpSecret: string;
  action: 'approve' | 'deny';
}

export async function respondToMfa(
  args: RespondArgs,
): Promise<{ ok: boolean; status: number; text: string }> {
  const totpCode = await computeTotp(args.totpSecret);
  const res = await fetch(RESPOND_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': UA,
    },
    body: JSON.stringify({
      suuid: args.suuid,
      cluster: args.cluster,
      puuid: args.puuid,
      totp: totpCode,
      action: args.action,
      known_value: null,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, text };
}

// ── TOTP ───────────────────────────────────────────────────────────────────

// Riot Mobile TOTP: HMAC-SHA256, 6 digits, 30s period. The lib/totp primitive
// takes `SHA-256` as its WebCrypto algo name — do not change these params
// unless Riot itself changes the factor.
export async function computeTotp(secret: string, atMs: number = Date.now()): Promise<string> {
  return totp({ secret, algo: 'SHA-256', digits: 6, period: 30 }, atMs);
}
