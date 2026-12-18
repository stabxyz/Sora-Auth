'use client';
import { useState } from 'react';

export default function RenameDialog({
  initialLabel,
  initialIssuer,
  onClose,
  onSave,
}: {
  initialLabel: string;
  initialIssuer: string;
  onClose: () => void;
  onSave: (label: string, issuer: string) => Promise<void>;
}) {
  const [label, setLabel] = useState(initialLabel);
  const [issuer, setIssuer] = useState(initialIssuer);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await onSave(label.trim(), issuer.trim());
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 modal-backdrop flex items-center justify-center z-40 p-4">
      <div className="card modal-enter w-full max-w-sm p-6">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold tracking-tight">rename</h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="close">
            ✕
          </button>
        </div>
        <div className="space-y-4">
          <div>
            <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
              label
            </label>
            <input
              className="input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              autoFocus
            />
          </div>
          <div>
            <label className="block text-xs text-ink-3 mb-1.5 uppercase tracking-wider">
              issuer
            </label>
            <input
              className="input"
              value={issuer}
              onChange={(e) => setIssuer(e.target.value)}
            />
          </div>
        </div>
        <div className="mt-6 flex gap-2 justify-end">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={save}
            disabled={busy || !label.trim()}
          >
            {busy ? <span className="spinner" /> : 'save'}
          </button>
        </div>
      </div>
    </div>
  );
}
