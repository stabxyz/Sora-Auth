// Scrub well-known secrets from values destined for logs so Railway's
// log stream never catches a Bearer, an ssid cookie, or a short numeric
// code. Used by jsonError and any other console.error path that may
// receive a Riot response body or an Error with one embedded.

const SENSITIVE_KEY =
  /^(password|token|secret|cookie|authorization|totp|seed|access_token|refresh_token|id_token)$/i;
const BEARER_RE = /Bearer [A-Za-z0-9._-]+/g;
const SSID_RE = /ssid=[A-Za-z0-9._%-]+/g;
const CODE_RE = /"code":"\d{4,10}"/g;
const REDACTED = '<redacted>';

function redactString(s: string): string {
  return s
    .replace(BEARER_RE, 'Bearer <redacted>')
    .replace(SSID_RE, 'ssid=<redacted>')
    .replace(CODE_RE, '"code":"<redacted>"');
}

export function redact(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return value;
  if (typeof value === 'function' || typeof value === 'symbol') return String(typeof value);
  if (typeof value !== 'object') return value;

  const obj = value as object;
  if (seen.has(obj)) return '<circular>';
  seen.add(obj);

  if (value instanceof Error) {
    return {
      name: value.name,
      message: typeof value.message === 'string' ? redactString(value.message) : value.message,
      stack: typeof value.stack === 'string' ? redactString(value.stack) : undefined,
    };
  }

  if (Array.isArray(value)) {
    return value.map((v) => redact(v, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(k)) {
      out[k] = REDACTED;
    } else {
      out[k] = redact(v, seen);
    }
  }
  return out;
}
