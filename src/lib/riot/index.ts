// Public surface of the Riot auth library. One import point for routes.

export {
  signIn,
  submitCaptcha,
  submitMfaCode,
  mintRitoplus,
  mintAccessTokenFromCookies,
  fetchUserinfo,
  fetchCsrf,
  fetchFactors,
  enableRiotMobile,
  verifyRiotMobile,
  readSsoCookies,
  registerMpsDevice,
  respondToMfa,
  computeTotp,
  formatRiotId,
  randomDeviceName,
  DEVICE_POOL,
  SSO_COOKIE_NAMES,
  ACCOUNT_ORIGIN,
} from './client';

export type {
  SignInResult,
  SsoCookies,
  RiotUserInfo,
  RespondArgs,
} from './client';

export { CookieJar } from './cookie-jar';
export type { CookieRecord } from './cookie-jar';

export { sealBytes, openBytes, openBytesOrNull } from './vault-blob';

export {
  ensureFcm,
  waitForFcm,
  registerFcmDevice,
  getFcmToken,
  fcmConfigured,
} from './fcm';
