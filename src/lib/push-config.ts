export interface PushConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  messagingSenderId: string;
  bundleId: string;
  androidCert: string;
}

const KEYS = [
  'RIOT_PUSH_PROJECT_ID',
  'RIOT_PUSH_APP_ID',
  'RIOT_PUSH_API_KEY',
  'RIOT_PUSH_SENDER_ID',
  'RIOT_PUSH_BUNDLE_ID',
  'RIOT_PUSH_ANDROID_CERT',
] as const;

interface FirebaseCredsOverride {
  projectId?: string;
  appId?: string;
  apiKey?: string;
  messagingSenderId?: string;
  senderId?: string;
  bundleId?: string;
  androidCert?: string;
}

function readOverride(): FirebaseCredsOverride | null {
  const raw = process.env.RIOT_FCM_FIREBASE_CREDS_JSON;
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw) as FirebaseCredsOverride;
    if (obj && typeof obj === 'object') return obj;
  } catch (e) {
    console.warn(
      '[push-config] RIOT_FCM_FIREBASE_CREDS_JSON parse failed; falling back to RIOT_PUSH_*',
      e,
    );
  }
  return null;
}

export function readPushConfig(): PushConfig | null {
  const env = process.env as Record<string, string | undefined>;
  const override = readOverride();
  const merged: Record<string, string | undefined> = {
    RIOT_PUSH_PROJECT_ID: override?.projectId ?? env.RIOT_PUSH_PROJECT_ID,
    RIOT_PUSH_APP_ID: override?.appId ?? env.RIOT_PUSH_APP_ID,
    RIOT_PUSH_API_KEY: override?.apiKey ?? env.RIOT_PUSH_API_KEY,
    RIOT_PUSH_SENDER_ID:
      override?.messagingSenderId ?? override?.senderId ?? env.RIOT_PUSH_SENDER_ID,
    RIOT_PUSH_BUNDLE_ID: override?.bundleId ?? env.RIOT_PUSH_BUNDLE_ID,
    RIOT_PUSH_ANDROID_CERT: override?.androidCert ?? env.RIOT_PUSH_ANDROID_CERT,
  };
  for (const k of KEYS) {
    if (!merged[k] || merged[k]!.length === 0) {
      console.warn(`[push-config] missing ${k}; FCM listener disabled`);
      return null;
    }
  }
  return {
    projectId: merged.RIOT_PUSH_PROJECT_ID!,
    appId: merged.RIOT_PUSH_APP_ID!,
    apiKey: merged.RIOT_PUSH_API_KEY!,
    messagingSenderId: merged.RIOT_PUSH_SENDER_ID!,
    bundleId: merged.RIOT_PUSH_BUNDLE_ID!,
    androidCert: merged.RIOT_PUSH_ANDROID_CERT!,
  };
}

let patched = false;
export function patchFetchForFirebase(cfg: PushConfig): void {
  if (patched) return;
  patched = true;
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request).url;
    const isGoogle =
      url.includes('firebaseinstallations.googleapis.com') ||
      url.includes('fcmregistrations.googleapis.com');
    if (!isGoogle) return original(input, init);
    const headers = new Headers(init?.headers ?? {});
    headers.set('X-Android-Package', cfg.bundleId);
    headers.set('X-Android-Cert', cfg.androidCert);
    const signal = init?.signal ?? AbortSignal.timeout(20_000);
    return original(input, { ...init, headers, signal });
  }) as typeof fetch;
}
