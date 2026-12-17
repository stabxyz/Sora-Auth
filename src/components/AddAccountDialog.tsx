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
        out = {
          label: label.trim(),
          issuer: issuer.trim() || 'account',
          payload: {
            secret: secret.replace(/\s+/g, '').toUpperCase(),
            digits,
            period,
            algo: algo,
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
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-40 p-4">
      <div className="card w-full max-w-md p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">add account</h2>
          <button className="btn-ghost btn text-sm" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="flex gap-1 mb-4 text-sm">
          <button
            className={`btn flex-1 ${tab === 'manual' ? '' : 'btn-ghost'}`}
            onClick={() => setTab('manual')}
          >
            manual
          </button>
          <button
            className={`btn flex-1 ${tab === 'uri' ? '' : 'btn-ghost'}`}
            onClick={() => setTab('uri')}
          >
            paste otpauth://
          </button>
        </div>

        {tab === 'manual' ? (
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-ink-400 mb-1">label</label>
              <input
                className="input"
                placeholder="cryba#NA1"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-ink-400 mb-1">issuer</label>
              <input
                className="input"
                value={issuer}
                onChange={(e) => setIssuer(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-ink-400 mb-1">secret (base32)</label>
              <input
                className="input code-font"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                value={secret}
                onChange={(e) => setSecret(e.target.value.toUpperCase())}
              />
              {secret && !secretValid ? (
                <div className="text-xs text-accent-400 mt-1">not a valid base32 string</div>
              ) : null}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-xs text-ink-400 mb-1">digits</label>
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
              </div>
              <div>
                <label className="block text-xs text-ink-400 mb-1">period</label>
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
              </div>
              <div>
                <label className="block text-xs text-ink-400 mb-1">algo</label>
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
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <label className="block text-xs text-ink-400 mb-1">
              paste <span className="code-font">otpauth://</span> URI
            </label>
            <textarea
              className="input code-font min-h-[110px]"
              placeholder="otpauth://totp/Issuer:account?secret=BASE32…&issuer=Issuer&algorithm=SHA256"
              value={uri}
              onChange={(e) => setUri(e.target.value)}
            />
          </div>
        )}

        {err ? <div className="mt-3 text-sm text-accent-400">{err}</div> : null}

        <div className="mt-5 flex gap-2 justify-end">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? 'saving…' : 'save'}
          </button>
        </div>
      </div>
    </div>
  );
}
