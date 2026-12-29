'use client';
import { useMemo, useState } from 'react';
import { parseOtpAuth } from '@/lib/otpauth';
import { base32Decode } from '@/lib/base32';
import type { VaultPayload } from '@/types';

type Submit = (label: string, issuer: string, payload: VaultPayload) => Promise<void>;

export default function AddAccountDialog({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: Submit;
}) {
  const [tab, setTab] = useState<'manual' | 'uri'>('manual');

  const [label, setLabel] = useState('');
  const [issuer, setIssuer] = useState('Riot');
  const [secret, setSecret] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [algo, setAlgo] = useState<'SHA-1' | 'SHA-256' | 'SHA-512'>('SHA-256');
  const [digits, setDigits] = useState(6);
  const [period, setPeriod] = useState(30);
  const [uri, setUri] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const secretValid = useMemo(() => {
    if (!secret) return false;
    try {
      const bytes = base32Decode(secret);
      return bytes.length > 0;
    } catch {
      return false;
    }
  }, [secret]);

  async function save() {
    setErr(null);
    try {
      let out: { label: string; issuer: string; payload: VaultPayload };
      if (tab === 'uri') {
        const parsed = parseOtpAuth(uri.trim());
        out = {
          label: parsed.label,
          issuer: parsed.issuer,
          payload: {
            secret: parsed.secret,
            digits: parsed.digits,
            period: parsed.period,
            algo: parsed.algorithm,
          },
        };
      } else {
        if (!label.trim()) throw new Error('label required');
        if (!secretValid) throw new Error('invalid base32 secret');
        const u = username.trim();
        const p = password;
        out = {
          label: label.trim(),
          issuer: issuer.trim() || 'account',
          payload: {
            secret: secret.replace(/\s+/g, '').toUpperCase(),
            digits,
            period,
            algo: algo,
            ...(u ? { username: u } : {}),
            ...(p ? { password: p } : {}),
          },
        };
      }
      setBusy(true);
      await onSubmit(out.label, out.issuer, out.payload);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 modal-backdrop flex items-center justify-center z-40 p-4">
      <div className="card modal-enter w-full max-w-md p-6">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold tracking-tight">add account</h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="close">
            ✕
          </button>
        </div>

        <div
          className="flex p-1 mb-5 text-sm rounded-xl gap-1"
          style={{
            background: 'rgba(0,0,0,0.2)',
            border: '1px solid var(--border)',
          }}
        >
          <button
            className={
              'flex-1 py-2 rounded-lg transition-all text-sm ' +
              (tab === 'manual'
                ? 'bg-white/8 text-ink-1 shadow-sm'
                : 'text-ink-3 hover:text-ink-1')
            }
            onClick={() => setTab('manual')}
          >
            manual
          </button>
          <button
            className={
              'flex-1 py-2 rounded-lg transition-all text-sm ' +
              (tab === 'uri'
                ? 'bg-white/8 text-ink-1 shadow-sm'
                : 'text-ink-3 hover:text-ink-1')
            }
            onClick={() => setTab('uri')}
          >
            paste otpauth://
          </button>
        </div>

        {tab === 'manual' ? (
          <div className="space-y-4">
            <Field label="label">
              <input
                className="input"
                placeholder="cryba#NA1"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                autoFocus
              />
            </Field>
            <Field label="issuer">
              <input
                className="input"
                value={issuer}
                onChange={(e) => setIssuer(e.target.value)}
              />
            </Field>
            <Field label="secret (base32)">
              <input
                className="input code-font"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                value={secret}
                onChange={(e) => setSecret(e.target.value.toUpperCase())}
              />
              {secret && !secretValid ? (
                <div className="text-xs text-accent-soft mt-1.5">
                  not a valid base32 string
                </div>
              ) : null}
            </Field>
            <Field label="username (optional)">
              <input
                className="input"
                autoComplete="off"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </Field>
            <Field label="password (optional)">
              <div className="relative">
                <input
                  className="input pr-20"
                  type={showPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  spellCheck={false}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-ink-3 hover:text-ink-1 px-2 py-1 rounded"
                >
                  {showPw ? 'hide' : 'show'}
                </button>
              </div>
            </Field>
            <div className="grid grid-cols-3 gap-2">
              <Field label="digits">
                <select
                  className="input"
                  value={digits}
                  onChange={(e) => setDigits(Number(e.target.value))}
                >
                  {[6, 7, 8].map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="period">
                <select
                  className="input"
                  value={period}
                  onChange={(e) => setPeriod(Number(e.target.value))}
                >
                  {[15, 30, 60].map((d) => (
                    <option key={d} value={d}>
                      {d}s
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="algo">
                <select
                  className="input"
                  value={algo}
                  onChange={(e) =>
                    setAlgo(e.target.value as 'SHA-1' | 'SHA-256' | 'SHA-512')
                  }
                >
                  <option value="SHA-1">SHA1</option>
                  <option value="SHA-256">SHA256</option>
                  <option value="SHA-512">SHA512</option>
                </select>
              </Field>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <Field label="otpauth URI">
              <textarea
                className="input code-font min-h-[130px] font-mono text-xs leading-relaxed"
                placeholder="otpauth://totp/Issuer:account?secret=BASE32&issuer=Issuer&algorithm=SHA256"
                value={uri}
                onChange={(e) => setUri(e.target.value)}
              />
            </Field>
          </div>
        )}

        {err ? (
          <div
            className="mt-4 text-sm px-3 py-2 rounded-lg"
            style={{
              color: 'var(--accent-soft)',
              background: 'rgba(255, 79, 79, 0.08)',
              border: '1px solid rgba(255, 79, 79, 0.25)',
            }}
          >
            {err}
          </div>
        ) : null}

        <div className="mt-6 flex gap-2 justify-end">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? <span className="spinner" /> : 'save account'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
        {label}
      </label>
      {children}
    </div>
  );
}
