'use client';

import { useEffect, useRef } from 'react';
import { useStore } from '@/components/store';
import { readLocalAccount } from '@/components/local';
import { summarize } from '@/lib/insights';
import { widgetCourses } from '@/lib/scriptable';
import { BASE_PATH } from '@/lib/api';

type NativePlugin = { configure: (o: Record<string, unknown>) => Promise<unknown> };

function nativePlugin(): NativePlugin | null {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Record<string, unknown> } }).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  return (cap.Plugins?.AttenlyNative as NativePlugin | undefined) ?? null;
}

/**
 * Inside the Android app: hands the phone what its widget and 3-minute background sync need
 * (the sealed local login, or a Google account's live widget link) every time it changes.
 * Renders nothing; does nothing in a browser.
 */
export function NativeBridge() {
  const { phase, local, active, snapshot, settings } = useStore();
  const liveRef = useRef<{ key: string; url: string } | null>(null);

  useEffect(() => {
    const plugin = nativePlugin();
    if (!plugin || phase === 'boot') return;
    const { target, weights, tcbr } = settings;
    const base = window.location.origin + BASE_PATH;
    const shown = {
      courses: widgetCourses((snapshot?.attendance ?? []).map((s) => summarize(s, settings))),
      target,
      syncedAt: snapshot ? new Date(snapshot.syncedAt).getTime() : null,
    };
    let cancelled = false;
    void (async () => {
      if (phase === 'signed-out' || !active) {
        await plugin.configure({ mode: 'off' });
        return;
      }
      if (local) {
        const acc = readLocalAccount();
        if (!acc) return;
        await plugin.configure({ mode: 'local', base, key: acc.key, erp: acc.erp, term: acc.term, settings: { target, weights, tcbr }, data: shown });
        return;
      }
      const cacheKey = JSON.stringify([active, target, weights, tcbr]);
      if (liveRef.current?.key !== cacheKey) {
        try {
          const r = await fetch(`${BASE_PATH}/api/widget`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ account: active, settings: { target, weights, tcbr } }),
          });
          const d = (await r.json()) as { token?: string };
          if (d.token) liveRef.current = { key: cacheKey, url: `${base}/api/widget?t=${d.token}` };
        } catch {
          /* keep the last link */
        }
      }
      if (cancelled) return;
      await plugin.configure({ mode: 'live', url: liveRef.current?.url ?? null, data: shown });
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [phase, local, active, snapshot, settings]);

  return null;
}
