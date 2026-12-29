// Shared FCM payload shapes.
//
// Imported by the standalone worker (worker/index.ts) and by the in-process
// receiver in src/lib/riot/fcm.ts. Both the dynamic-import path in the Next
// server and the esbuild-compiled worker consume these types; the
// implementation never depends on the @eneris/push-receiver module at type
// time so the web bundle stays edge-safe.

export interface FcmCredentials {
  keys?: {
    privateKey?: string;
    publicKey?: string;
    authSecret?: string;
  };
  fcm?: {
    token?: string;
  };
  gcm?: {
    androidId?: string | number;
    securityToken?: string | number;
  };
  config?: unknown;
}

// Data map delivered as FCM `message.data` by the Riot Mobile Firebase
// project. Every value is a string on the wire — Firebase coerces anything
// non-string in the publisher. See PROTOCOL.md §3 for the field list.
export interface RiotPushData {
  puuid?: string;
  suuid?: string;
  cluster?: string;
  id?: string;
  riot_id_game_name?: string;
  riot_id_tag_line?: string;
  geolocation_latitude?: string;
  geolocation_longitude?: string;
  attempted_at?: string;
  [extra: string]: string | undefined;
}
