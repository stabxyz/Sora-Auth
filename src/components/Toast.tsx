'use client';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';

type ToastMsg = { id: number; text: string; action?: { label: string; run: () => void } };
type ToastCtx = {
  push: (t: Omit<ToastMsg, 'id'>, ttlMs?: number) => void;
};

const Ctx = createContext<ToastCtx | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastMsg[]>([]);
  const push = useCallback((t: Omit<ToastMsg, 'id'>, ttlMs = 4500) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setItems((cur) => [...cur, { ...t, id }]);
    setTimeout(() => setItems((cur) => cur.filter((x) => x.id !== id)), ttlMs);
  }, []);
  const api = useMemo(() => ({ push }), [push]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="fixed bottom-5 left-1/2 -translate-x-1/2 flex flex-col gap-2 z-50 pointer-events-none">
        {items.map((t) => (
          <div
            key={t.id}
            className="toast pointer-events-auto card px-4 py-3 min-w-[280px] flex items-center justify-between gap-4"
            style={{
              boxShadow:
                '0 20px 50px -20px rgba(0,0,0,0.6), 0 1px 0 rgba(255,255,255,0.04) inset',
            }}
          >
            <span className="text-sm text-ink-1">{t.text}</span>
            {t.action ? (
              <button
                className="text-sm text-accent-soft hover:text-ink-0 font-medium uppercase tracking-wider text-xs"
                onClick={() => {
                  t.action?.run();
                  setItems((cur) => cur.filter((x) => x.id !== t.id));
                }}
              >
                {t.action.label}
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast(): ToastCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useToast outside provider');
  return c;
}
