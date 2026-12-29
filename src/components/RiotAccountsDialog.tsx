'use client';

// Wrapper modal that mounts the account list + the add-account flow. Keeps
// the Vault page itself thin: a single menu item opens this, and all the
// multi-step signin/enroll UX stays inside one dialog boundary.

import { useState } from 'react';
import RiotAccountsList from './RiotAccountsList';
import AddRiotAccount from './AddRiotAccount';

export default function RiotAccountsDialog({ onClose }: { onClose: () => void }) {
  const [adding, setAdding] = useState(false);
  const [listKey, setListKey] = useState(0);

  return (
    <div
      className="fixed inset-0 modal-backdrop flex items-center justify-center z-30 p-4"
      onClick={onClose}
    >
      <div
        className="card modal-enter w-full max-w-xl p-6"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-semibold tracking-tight">riot accounts</h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="close">
            ✕
          </button>
        </div>

        <RiotAccountsList key={listKey} onAdd={() => setAdding(true)} />

        <p className="mt-6 text-[11px] text-ink-4">
          this web vault speaks to Riot directly — enroll an account once and every login push
          from Riot will land here as a live allow/deny prompt.
        </p>
      </div>

      {adding ? (
        <AddRiotAccount
          onClose={() => setAdding(false)}
          onEnrolled={() => {
            setAdding(false);
            setListKey((k) => k + 1);
          }}
        />
      ) : null}
    </div>
  );
}
