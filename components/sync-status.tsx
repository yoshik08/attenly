'use client';

/** The sync pill (top bar and sidebar) and its panel: Sync now, Force sync and how the last one went. */
import Link from 'next/link';
import { useRef, useState } from 'react';
import { ArrowsClockwise, Lightning, Stop, WarningCircle } from '@/components/icons';
import { PATIENT_WAIT_MS, useStore } from './store';
import { Popover } from './overlay';
import { cn } from './cn';
import { DAILY_SYNC, OPEN_TAB_SYNC } from '@/lib/schedule';
import { persistOutcome, syncMeaning } from './sync-words';
import { ago, clock, stopwatch, useNow, useSeconds } from '@/lib/time';
import { termText } from '@/lib/terms';

function useSyncView() {
  const store = useStore();
  const { snapshot, sync, stale, activeAccount, persist } = store;
  const now = useNow(20_000);
  /** Force sync is waiting on the ERP: shown as progress with a timer, not as a failure. */
  const persisting = Boolean(persist && !persist.done);
  const tick = useSeconds(persisting);
  const waited = persisting ? stopwatch(tick - persist!.startedAt) : null;
  const failed = Boolean(!persisting && !sync.running && sync.message && sync.code !== 'synced' && sync.code !== 'fresh');
  const needsPassword = Boolean(activeAccount?.needsPassword);
  const meaning = syncMeaning(sync.code);
  // The last Force sync's summary, until a later sync replaces it.
  const outcome = persist?.done && persist.done.at >= (sync.at ?? 0) ? persistOutcome(persist.done) : null;
  let tone: 'none' | 'safe' | 'condonation' | 'detained' | 'mark' = 'none';
  let text = snapshot ? `Synced ${ago(snapshot.syncedAt, now)}` : 'Not synced yet';
  if (persisting) {
    tone = 'mark';
    text = `Waiting for ERP · ${waited}`;
  } else if (sync.running) {
    tone = 'mark';
    text = 'Syncing with ERP';
  } else if (needsPassword) {
    tone = 'condonation';
    text = 'Password needed';
  } else if (failed) {
    tone = meaning.tone;
    text = meaning.text;
  } else if (snapshot && !stale) {
    tone = 'safe';
  }
  return { ...store, now, failed, needsPassword, meaning, tone, text, persisting, waited, outcome };
}

export function SyncButton({ variant }: { variant: 'bar' | 'side' }) {
  const v = useSyncView();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const label = (
    <>
      <span data-tone={v.tone} className="dot" aria-hidden />
      <span className="truncate">{v.text}</span>
    </>
  );
  return (
    <div className="relative min-w-0">
      <button
        ref={btn}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Sync status: ${v.text}`}
        className={cn(
          'press flex min-w-0 items-center gap-2 text-[13px] font-medium text-fg-2 hover:text-fg',
          variant === 'bar' ? 'h-9 max-w-[min(200px,100%)] rounded-full bg-raised px-3 hair' : 'h-10 w-full rounded-[12px] px-3 hover:bg-white/[0.045]',
        )}
      >
        {label}
        {variant === 'side' && (
          <ArrowsClockwise size={15} className={cn('ml-auto shrink-0 text-fg-3', (v.sync.running || v.persisting) && 'spin')} aria-hidden />
        )}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={btn} label="Sync status" placement={variant === 'side' ? 'up' : 'down'}>
        <SyncPanel v={v} onDone={() => setOpen(false)} />
      </Popover>
    </div>
  );
}

function SyncPanel({ v, onDone }: { v: ReturnType<typeof useSyncView>; onDone: () => void }) {
  const {
    snapshot,
    sync,
    failed,
    needsPassword,
    meaning,
    now,
    activeAccount,
    forceSync,
    persistSync,
    stopPersist,
    persist,
    persisting,
    waited,
    outcome,
    local,
  } = v;
  const busy = sync.running || persisting;
  const patience = Math.round((PATIENT_WAIT_MS / 60000) * 2) / 2;
  return (
    <div className="p-4">
      <div className="flex items-center gap-3">
        <span data-tone={v.tone} className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-tone/15">
          <ArrowsClockwise size={18} className={cn('text-tone', busy && 'spin')} aria-hidden />
        </span>
        <div className="min-w-0">
          {snapshot ? (
            <p className="text-[15px] font-semibold">Last synced at {clock(snapshot.syncedAt)}</p>
          ) : (
            <p className="text-[15px] font-semibold">No synced data yet</p>
          )}
          <p className="text-[13px] text-fg-2">
            {snapshot ? ago(snapshot.syncedAt, now) : 'Sync once to pull it from the ERP'}
            {snapshot?.term ? ` · ${termText(snapshot.term)}` : ''}
          </p>
        </div>
      </div>
      {local ? (
        <p className="mt-3 text-[13px] leading-relaxed text-fg-2 pretty">
          {OPEN_TAB_SYNC
            ? 'Syncs to this browser when you open Attenly or come back to it after 5 minutes, or when you tap Sync now.'
            : 'Syncs to this browser once when you open Attenly, or when you tap Sync now.'}{' '}
          Nothing is kept on the server.
        </p>
      ) : (
        <p className="mt-3 text-[13px] leading-relaxed text-fg-2 pretty">
          {OPEN_TAB_SYNC ? 'Syncs when you open Attenly or come back to it after 5 minutes, when you tap Sync now' : 'Syncs once when you open Attenly, or when you tap Sync now'}
          {DAILY_SYNC ? ', and once a day on its own.' : '.'}
        </p>
      )}
      {failed && !needsPassword && (
        <div data-tone={meaning.tone} className="mt-3 rounded-[14px] bg-tone/10 p-3">
          <p className="flex gap-2 text-[13px] font-semibold text-tone">
            <WarningCircle size={17} weight="fill" className="mt-px shrink-0" aria-hidden />
            <span>{meaning.text}</span>
          </p>
          <p className="mt-1 pl-[25px] text-[13px] leading-relaxed text-fg-2 pretty">
            {sync.message}
            {meaning.text.includes('showing last sync') && snapshot ? ` The numbers on screen are from ${ago(snapshot.syncedAt, now)}.` : ''}
          </p>
        </div>
      )}
      {needsPassword && (
        <p data-tone="condonation" className="mt-3 flex gap-2 rounded-[14px] bg-tone/10 p-3 text-[13px] text-fg">
          <WarningCircle size={18} weight="fill" className="mt-px shrink-0 text-tone" aria-hidden />
          <span>{activeAccount?.lastError?.message ?? 'Enter your ERP password once to resume syncing.'}</span>
        </p>
      )}
      {persisting ? (
        <>
          <div data-tone="mark" className="mt-3 rounded-[14px] bg-tone/10 p-3" role="status">
            <p className="flex items-center gap-2 text-[13px] font-semibold text-tone">
              <Lightning size={16} weight="fill" className="shrink-0" aria-hidden />
              <span className="tnum" aria-live="off">
                Force sync · waiting {waited}
              </span>
            </p>
            <p className="mt-1 pl-[24px] text-[13px] leading-relaxed text-fg-2 pretty">
              {persist!.stopping ? 'Stopping…' : `Waiting for the ERP to answer, up to ${patience} min. Nothing is asked twice.`}
            </p>
          </div>
          <button type="button" data-autofocus disabled={persist!.stopping} onClick={stopPersist} className="btn btn-secondary press mt-4 w-full">
            <Stop size={17} weight="fill" aria-hidden />
            {persist!.stopping ? 'Stopping…' : 'Stop waiting'}
          </button>
        </>
      ) : (
        <>
          {outcome && (
            <p data-tone={outcome.tone} className="mt-3 flex gap-2 text-[13px] leading-relaxed text-fg-2 pretty">
              <Lightning size={15} weight="fill" className="mt-[3px] shrink-0 text-tone" aria-hidden />
              <span>{outcome.text}</span>
            </p>
          )}
          <button type="button" data-autofocus disabled={busy || needsPassword} onClick={() => void forceSync()} className="btn btn-primary press mt-4 w-full">
            <ArrowsClockwise size={18} className={sync.running ? 'spin' : ''} aria-hidden />
            {sync.running ? 'Syncing…' : failed ? 'Try again' : 'Sync now'}
          </button>
          {!needsPassword && (
            <>
              <button type="button" disabled={persisting} onClick={() => void persistSync()} className="btn btn-secondary press mt-2 w-full">
                <Lightning size={17} weight="fill" aria-hidden />
                Force sync
              </button>
              <p className="mt-2 text-center text-[12px] leading-snug text-fg-3 pretty">
                When the ERP is slow. Waits up to {patience} min instead of giving up.
              </p>
            </>
          )}
        </>
      )}
      {needsPassword && (
        <Link href="/settings#accounts" onClick={onDone} className="btn btn-secondary press mt-2 w-full">
          Enter password
        </Link>
      )}
    </div>
  );
}
