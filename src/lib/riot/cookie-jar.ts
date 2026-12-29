// Minimal RFC 6265-shaped cookie jar for driving Riot's auth endpoints.
//
// The jar stores cookies by (domain, path, name) and serializes to a plain
// array so a SigninSession row can carry it between API calls. Lookups use
// host-suffix match (so cookies set on `.riotgames.com` attach to a request
// against `auth.riotgames.com`), because Node's fetch does not keep a jar.
//
// Only the attributes that affect sending are kept: anything else (SameSite,
// HttpOnly, Priority, …) is server-side metadata the Riot endpoints don't
// care about, and dropping it keeps the persisted blob small.

export interface CookieRecord {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  secure?: boolean;
}

export class CookieJar {
  private cookies = new Map<string, CookieRecord>();

  private keyOf(c: CookieRecord): string {
    return `${c.domain}\0${c.path}\0${c.name}`;
  }

  set(cookie: CookieRecord): void {
    this.cookies.set(this.keyOf(cookie), cookie);
  }

  remove(cookie: CookieRecord): void {
    this.cookies.delete(this.keyOf(cookie));
  }

  all(): CookieRecord[] {
    return Array.from(this.cookies.values());
  }

  get(domain: string, name: string): CookieRecord | undefined {
    const d = domain.toLowerCase().replace(/^\./, '');
    for (const c of this.cookies.values()) {
      if (c.name === name && c.domain === d) return c;
    }
    return undefined;
  }

  absorb(url: string, setCookieLines: string[]): void {
    if (!setCookieLines || setCookieLines.length === 0) return;
    const host = new URL(url).host.toLowerCase();
    const now = Date.now();
    for (const line of setCookieLines) {
      const c = parseSetCookie(line, host);
      if (!c) continue;
      if (c.expires !== undefined && c.expires <= now) {
        this.remove(c);
      } else {
        this.set(c);
      }
    }
  }

  absorbResponse(url: string, res: Response): void {
    // Node 20 fetch exposes getSetCookie() to return every Set-Cookie header
    // as a separate line, which we need because they share a header name.
    const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
    const lines = typeof anyHeaders.getSetCookie === 'function' ? anyHeaders.getSetCookie() : [];
    if (lines.length === 0) {
      const raw = res.headers.get('set-cookie');
      if (raw) this.absorb(url, [raw]);
      return;
    }
    this.absorb(url, lines);
  }

  cookieHeader(url: string): string {
    const u = new URL(url);
    const host = u.host.toLowerCase();
    const path = u.pathname || '/';
    const now = Date.now();
    const out: string[] = [];
    for (const c of this.cookies.values()) {
      if (c.expires !== undefined && c.expires <= now) continue;
      if (!hostMatches(host, c.domain)) continue;
      if (!pathMatches(path, c.path)) continue;
      out.push(`${c.name}=${c.value}`);
    }
    return out.join('; ');
  }

  toJSON(): CookieRecord[] {
    return this.all();
  }

  static fromJSON(arr: CookieRecord[] | null | undefined): CookieJar {
    const jar = new CookieJar();
    if (!Array.isArray(arr)) return jar;
    for (const c of arr) {
      if (!c || typeof c.name !== 'string' || typeof c.value !== 'string') continue;
      jar.set({
        name: c.name,
        value: c.value,
        domain: (c.domain || '').toLowerCase().replace(/^\./, ''),
        path: c.path || '/',
        expires: typeof c.expires === 'number' ? c.expires : undefined,
        secure: !!c.secure,
      });
    }
    return jar;
  }
}

function hostMatches(host: string, cookieDomain: string): boolean {
  const d = cookieDomain.toLowerCase().replace(/^\./, '');
  if (!d) return false;
  if (host === d) return true;
  return host.endsWith('.' + d);
}

function pathMatches(reqPath: string, cookiePath: string): boolean {
  const cp = cookiePath || '/';
  if (reqPath === cp) return true;
  if (reqPath.startsWith(cp)) {
    return cp.endsWith('/') || reqPath.charAt(cp.length) === '/';
  }
  return false;
}

function parseSetCookie(line: string, defaultHost: string): CookieRecord | null {
  const parts = splitAttrs(line);
  if (parts.length === 0) return null;
  const kv = parts[0];
  const eq = kv.indexOf('=');
  if (eq < 0) return null;
  const name = kv.slice(0, eq).trim();
  const value = kv.slice(eq + 1).trim();
  if (!name) return null;

  let domain = defaultHost.toLowerCase();
  let path = '/';
  let expires: number | undefined;
  let secure = false;

  for (let i = 1; i < parts.length; i++) {
    const attr = parts[i];
    const idx = attr.indexOf('=');
    const key = (idx >= 0 ? attr.slice(0, idx) : attr).trim().toLowerCase();
    const val = (idx >= 0 ? attr.slice(idx + 1) : '').trim();
    if (key === 'domain' && val) {
      domain = val.replace(/^\./, '').toLowerCase();
    } else if (key === 'path' && val) {
      path = val;
    } else if (key === 'expires' && val) {
      const t = Date.parse(val);
      if (!Number.isNaN(t)) expires = t;
    } else if (key === 'max-age' && val) {
      const s = Number.parseInt(val, 10);
      if (!Number.isNaN(s)) expires = Date.now() + s * 1000;
    } else if (key === 'secure') {
      secure = true;
    }
  }

  return { name, value, domain, path, expires, secure };
}

function splitAttrs(line: string): string[] {
  // Set-Cookie values never contain a bare semicolon in Riot's responses,
  // but the Expires attribute uses a comma that is NOT a separator, so we
  // split on `;` only. That matches what browsers do per spec.
  return line.split(';').map((s) => s.trim()).filter((s) => s.length > 0);
}
