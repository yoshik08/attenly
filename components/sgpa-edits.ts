'use client';

import { useEffect, useState } from 'react';
import { useStore } from './store';
import { cleanSgpa, type SgpaEdits } from '@/lib/gpa';

/** One entry per account; "Forget data on this device" and signing out clear them (store.tsx). */
export const SGPA_SAVE_PREFIX = 'attenly:sgpa:';

function load(key: string | null): SgpaEdits {
  if (!key) return {};
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return {};
    const out: SgpaEdits = {};
    for (const [k, v] of Object.entries(raw)) {
      const n = cleanSgpa(v);
      if (n != null) out[k] = n;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * The shown account's own SGPAs (Settings → Your own SGPA), kept on this device. Screens that
 * use them render only in the browser after the store loads, so storage is there at once.
 */
export function useSgpaEdits() {
  const { activeAccount } = useStore();
  const key = activeAccount ? `${SGPA_SAVE_PREFIX}${activeAccount.universityId}` : null;
  const [edits, setEdits] = useState<SgpaEdits>(() => load(key));
  // Another account picked: its own figures.
  const [loadedFor, setLoadedFor] = useState(key);
  if (loadedFor !== key) {
    setLoadedFor(key);
    setEdits(load(key));
  }
  useEffect(() => {
    if (!key || loadedFor !== key) return;
    try {
      if (Object.keys(edits).length > 0) localStorage.setItem(key, JSON.stringify(edits));
      else localStorage.removeItem(key);
    } catch {
      /* storage full or blocked: the figures last until the page is left */
    }
  }, [key, loadedFor, edits]);
  /** One semester's figure; null puts the ERP's back. */
  const setSgpa = (semKey: string, v: number | null) =>
    setEdits((e) => {
      const next = { ...e };
      if (v == null) delete next[semKey];
      else next[semKey] = v;
      return next;
    });
  return { edits, setSgpa, clear: () => setEdits({}) };
}
