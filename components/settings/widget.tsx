'use client';

/** Settings → iOS widget (Scriptable). */
import { useState } from 'react';
import { useStoreData } from '@/components/store';
import { summarize } from '@/lib/insights';
import { scriptableWidget } from '@/lib/scriptable';
import { BASE_PATH } from '@/lib/api';
import { WIDGET_PAUSED } from '@/lib/paused';
import { Section } from './controls';

export function WidgetSection() {
  const { snapshot, settings, active, local } = useStoreData();
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const subjects = snapshot?.attendance ?? [];
    const origin = window.location.origin + BASE_PATH;
    setError(null);
    let live: string | null = null;
    if (!local && active) {
      try {
        const r = await fetch(`${BASE_PATH}/api/widget`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: active, settings }),
        });
        const d = (await r.json()) as { token?: string; error?: string };
        if (d.token) live = `${origin}/api/widget?t=${d.token}`;
        else setError(d.error ?? 'Couldn’t make a live link; the copied script won’t update itself.');
      } catch {
        setError('Couldn’t make a live link; the copied script won’t update itself.');
      }
    }
    const code = scriptableWidget(
      subjects.map((x) => summarize(x, settings)),
      settings.target,
      snapshot ? new Date(snapshot.syncedAt).getTime() : null,
      origin,
      live,
      active,
      settings.exactPct ? settings.pctDecimals : 0,
    );
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      setError('This browser didn’t let Attenly copy. Allow clipboard access for this site, or try again from Safari.');
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  if (WIDGET_PAUSED) {
    return (
      <Section title="iPhone widget" note="Widgets you already added keep showing their last figures.">
        <div className="card p-4 sm:p-5">
          <p className="text-[15px] font-semibold">Temporarily unavailable</p>
        </div>
      </Section>
    );
  }
  return (
    <Section
      title="iPhone widget"
      note="A 4×2 grid of your courses for the Scriptable app. Paste it as a new script, then add a Medium widget. Copy it again after changing your target or weights."
    >
      <div className="card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
        <p className="text-[15px] font-semibold">Scriptable widget</p>
        <button type="button" className="btn btn-secondary btn-sm press" disabled={!snapshot} onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy script'}
        </button>
      </div>
      {error && <p className="mt-2 text-[13px] text-fg-3">{error}</p>}
    </Section>
  );
}
