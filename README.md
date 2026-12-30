# Authenticator (web)

Self-hosted TOTP vault. Web port of
[dancer/authenticator](https://github.com/dancer/authenticator), stripped down
to the generally-useful 2FA surface so it can run on Railway.

- RFC 6238 TOTP (SHA-1/SHA-256/SHA-512, 6-8 digits, configurable period)
- Zero-knowledge vault: password never leaves the browser; secrets are
  encrypted with AES-GCM using a key derived via PBKDF2-SHA-256 (600k iters)
- Postgres-backed (Prisma), session-cookie auth, Node 20+
- Add via manual base32 or paste any `otpauth://` URI (compatible with Google
  Authenticator, Authy, Aegis, 2FAS export URIs, etc.)
- Pin, drag-reorder, rename, remove-with-undo, trash + restore + forget
- Backup export (encrypted ciphertext bundle) and import (re-encrypts to the
  current vault's key)
- Dark, minimal UI

> The original app enrolls specifically as a Riot Mobile MFA factor and
> handles push approvals. Those paths need Riot Mobile's private identity
> values and a mobile FCM token; they're not included here. This web port
> covers the TOTP vault for any site that supports it — Riot included, which
> can hand you a TOTP `otpauth://` secret during enrollment.

## Run it on Railway

1. Push this folder to a repo (or use Railway's GitHub integration).
2. In Railway: **New Project → Deploy from GitHub repo** → pick it.
3. Add a **Postgres** plugin to the project.
4. In the service **Variables**, set:
   - `DATABASE_URL` — Railway's postgres plugin exposes this as
     `${{Postgres.DATABASE_URL}}`; reference it in your service.
5. Deploy. The Dockerfile runs `prisma migrate deploy` on each start, so the
   schema goes up on the first boot.
6. Open the service URL. Create a vault (email + password). You're live.

That's it. Railway's healthcheck hits `/api/health`.

## Run it locally

```bash
docker run --name authdb -e POSTGRES_PASSWORD=dev -p 5432:5432 -d postgres:16
echo 'DATABASE_URL=postgresql://postgres:dev@localhost:5432/postgres' > .env
npm install
npx prisma db push
npm run dev
```

Open http://localhost:3000.

## Security model

- The server **only sees ciphertext** of each TOTP secret. The AES-GCM key is
  derived from your password + a per-user salt via PBKDF2-SHA-256 at 600 000
  iterations and is held in memory in your browser tab only (lost on reload
  and on explicit lock).
- The server stores a scrypt-over-your-PBKDF2-hash with a per-user pepper
  salt for the auth check.
- Account labels and issuers are stored in plaintext so search works
  server-side. If you don't want that, encrypt them too — the pattern is the
  same as `cipherB64` / `ivB64` on each row.
- Losing your vault password means losing the secrets. The server cannot
  reset it. Export backups.

## License

MIT. Not affiliated with Riot Games. Not affiliated with the upstream
`dancer/authenticator` project.

<!-- deploy touch 2026-12-30 -->
