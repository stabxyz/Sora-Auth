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
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-40 p-4">
      <div className="card w-full max-w-sm p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">rename</h2>
          <button className="btn-ghost btn text-sm" onClick={onClose}>
            ✕
          </button>
        </div>
        <label className="block text-xs text-ink-400 mb-1">label</label>
        <input
          className="input mb-3"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          autoFocus
        />
        <label className="block text-xs text-ink-400 mb-1">issuer</label>
        <input
          className="input"
          value={issuer}
          onChange={(e) => setIssuer(e.target.value)}
        />
        <div className="mt-5 flex gap-2 justify-end">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy || !label.trim()}>
            save
          </button>
        </div>
      </div>
    </div>
  );
}
