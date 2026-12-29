export type AccountDto = {
  id: string;
  label: string;
  issuer: string;
  cipherB64: string;
  ivB64: string;
  pinned: boolean;
  position: number;
  deletedAt: string | null;
  updatedAt: string;
};

export type ValorantRegion = 'na' | 'eu' | 'ap' | 'kr' | 'latam' | 'br';

export type VaultPayload = {
  secret: string;
  digits: number;
  period: number;
  algo: 'SHA-1' | 'SHA-256' | 'SHA-512';
  username?: string;
  password?: string;
  region?: ValorantRegion;
  rank?: string;
  rr?: number;
  riotId?: string;
  tagline?: string;
  notes?: string;
};

export type MeDto = { email: string; encSaltB64: string };
