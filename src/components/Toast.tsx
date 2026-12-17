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
            className="toast pointer-events-auto card px-4 py-3 shadow-lg min-w-[280px] flex items-center justify-between gap-4"
          >
            <span className="text-sm">{t.text}</span>
            {t.action ? (
              <button
                className="text-sm text-accent-400 hover:text-accent-500 font-medium"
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
