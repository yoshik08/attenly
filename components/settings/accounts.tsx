'use client';

/** Settings → ERP accounts. */
import { useState } from 'react';
import { Lightning, PencilSimple, Plus, Stop } from '@/components/icons';
import { ProfileIcon } from '@/components/nav-icons';
import { useStore, useStoreData } from '@/components/store';
import type { AccountView } from '@/lib/db/users';
import { Sheet } from '@/components/overlay';
import { LinkForm } from '@/components/link-form';
import { cn } from '@/components/cn';
import { ago, stopwatch, useNow, useSeconds } from '@/lib/time';
import { LABEL_MAX } from '@/lib/label';
import { Section, ConfirmButton } from './controls';

/** An account's nickname, edited in place on its card: Enter saves, Escape puts it back, empty shows the ID. */
export function NicknameForm({ account, onDone }: { account: AccountView; onDone: () => void }) {
  const { renameAccount } = useStoreData();
  const [draft, setDraft] = useState(account.label ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = `nick-${account.universityId}`;
  return (
    <form
      className="w-full"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const r = await renameAccount(account.universityId, draft.trim() ? draft : null);
        setBusy(false);
        if (r.ok) onDone();
        else setError(r.error ?? 'Could not save the nickname.');
      }}
    >
      <label htmlFor={id} className="label !mb-1.5">
        Nickname for <span className="mono">{account.universityId}</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={id}
          className="field !min-h-[40px] min-w-0 max-w-[280px] flex-1 !text-[15px]"
          value={draft}
          maxLength={LABEL_MAX}
          placeholder="Me, Sister, Roommate…"
          autoComplete="off"
          autoFocus
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-note`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onDone();
            }
          }}
        />
        <button type="submit" className="btn btn-primary btn-sm press" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="btn btn-secondary btn-sm press" onClick={onDone} disabled={busy}>
          Cancel
        </button>
      </div>
      <p id={`${id}-note`} className={cn('mt-1.5 text-[12.5px]', error ? 'text-det' : 'text-fg-3')} role={error ? 'alert' : undefined}>
        {error ?? 'Shown in the account menu and here. Leave it empty to show the University ID.'}
      </p>
    </form>
  );
}

/**
 * Settings → ERP accounts: each linked account with its sync state, nickname, password and
 * Force sync, and linking another. Its two sheets (a password, a new account) open from here.
 */
export function AccountsSection() {
  const store = useStore();
  const { accounts, active, local } = store;
  const now = useNow(30_000);
  const [repair, setRepair] = useState<string | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const { persist, persistSync, stopPersist } = store;
  const persisting = Boolean(persist && !persist.done);
  const tick = useSeconds(persisting);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [accError, setAccError] = useState<string | null>(null);

  return (
    <>
      <Section
        id="accounts"
        title={local ? 'ERP account' : 'ERP accounts'}
        note={local ? 'Signed in without Google, so everything stays in this browser.' : 'The primary account opens first.'}
      >
        {accounts.length === 0 ? (
          <p className="text-[14px] text-fg-2">No ERP account linked yet. Link one on the Attendance tab.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {accounts.map((a) => (
              <li key={a.universityId} className="card p-4 sm:p-5">
                <div className="flex items-start gap-3.5">
                  <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-raised hair">
                    <ProfileIcon size={24} className="text-fg-2" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    {naming === a.universityId ? (
                      <NicknameForm account={a} onDone={() => setNaming(null)} />
                    ) : (
                      <>
                        <p className="flex flex-wrap items-center gap-2 text-[16px] font-semibold">
                          <span className="min-w-0 break-words">{a.label ?? <span className="mono">{a.universityId}</span>}</span>
                          {!local && a.primary && (
                            <span data-tone="none" className="chip !min-h-[22px] !text-[11px]">
                              primary
                            </span>
                          )}
                          {!local && a.universityId === active && (
                            <span data-tone="safe" className="chip !min-h-[22px] !text-[11px]">
                              showing
                            </span>
                          )}
                          <button
                            type="button"
                            className="press -my-1 inline-flex h-7 items-center gap-1 rounded-full px-2 max-sm:-ml-2 text-[12.5px] font-medium text-fg-3 hover:bg-raised hover:text-fg"
                            onClick={() => setNaming(a.universityId)}
                            aria-label={a.label ? `Rename ${a.label} (${a.universityId})` : `Add nickname for ${a.universityId}`}
                          >
                            <PencilSimple size={14} aria-hidden />
                            {a.label ? 'Rename' : 'Add nickname'}
                          </button>
                        </p>
                        {a.label && <p className="mono text-[12.5px] text-fg-3">{a.universityId}</p>}
                      </>
                    )}
                    {a.universityId === active && persisting ? (
                      <p className="mt-1 text-[13px] text-fg-2 tnum" role="status">
                        Force sync · waiting for the ERP {stopwatch(tick - persist!.startedAt)}
                      </p>
                    ) : (
                      <p className={cn('mt-1 text-[13px]', a.needsPassword ? 'text-cond' : a.lastError ? 'text-det' : 'text-fg-2')}>
                        {a.needsPassword
                          ? (a.lastError?.message ?? 'Syncing is paused until you enter the ERP password again.')
                          : a.lastError
                            ? `Last sync didn’t finish: ${a.lastError.message}`
                            : a.lastSyncAt
                              ? `Synced ${ago(a.lastSyncAt, now)}`
                              : 'Not synced yet'}
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 hair-t pt-4">
                  <div className="flex flex-wrap gap-2">
                    {a.universityId !== active && (
                      <button type="button" className="btn btn-secondary btn-sm press" onClick={() => void store.switchAccount(a.universityId)}>
                        Show this account
                      </button>
                    )}
                    {!local && !a.primary && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm press"
                        disabled={busyId === a.universityId}
                        onClick={async () => {
                          setBusyId(a.universityId);
                          setAccError(null);
                          const r = await store.makePrimary(a.universityId);
                          if (!r.ok) setAccError(r.error ?? null);
                          setBusyId(null);
                        }}
                      >
                        Make primary
                      </button>
                    )}
                    <button
                      type="button"
                      className={cn('btn btn-sm press', a.needsPassword ? 'btn-primary' : 'btn-secondary')}
                      onClick={() => setRepair(a.universityId)}
                    >
                      {a.needsPassword ? 'Enter password' : 'Change password'}
                    </button>
                    {a.universityId === active &&
                      !a.needsPassword &&
                      (persisting ? (
                        <button type="button" className="btn btn-secondary btn-sm press" onClick={stopPersist} disabled={persist!.stopping}>
                          <Stop size={14} weight="fill" aria-hidden />
                          {persist!.stopping ? 'Stopping…' : 'Stop waiting'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm press"
                          onClick={() => void persistSync()}
                          title="For a slow ERP: waits for every page to load instead of giving up"
                        >
                          <Lightning size={14} weight="fill" aria-hidden />
                          Force sync
                        </button>
                      ))}
                  </div>
                  {!local && (
                    <ConfirmButton
                      label="Remove"
                      confirm="Remove it and its data"
                      busy={busyId === `rm-${a.universityId}`}
                      onConfirm={async () => {
                        setBusyId(`rm-${a.universityId}`);
                        setAccError(null);
                        const r = await store.removeAccount(a.universityId);
                        if (!r.ok) setAccError(r.error ?? null);
                        setBusyId(null);
                      }}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {accError && (
          <p role="alert" className="mt-3 text-[14px] text-det">
            {accError}
          </p>
        )}
        {!local && (
          <button type="button" className="btn btn-secondary press mt-3" onClick={() => setAdding(true)}>
            <Plus size={16} aria-hidden /> Link another ERP account
          </button>
        )}
      </Section>
      <Sheet
        open={repair !== null}
        onClose={() => setRepair(null)}
        title={accounts.find((a) => a.universityId === repair)?.needsPassword ? 'Enter your ERP password' : 'Change the saved password'}
      >
        {repair && (
          <LinkForm
            mode="repair"
            universityId={repair}
            onLinked={(linked) => {
              setRepair(null);
              void store.onLinked(linked);
            }}
          />
        )}
      </Sheet>
      <Sheet open={adding} onClose={() => setAdding(false)} title="Link another ERP account">
        {adding && (
          <LinkForm
            mode="add"
            onLinked={(linked) => {
              setAdding(false);
              void store.onLinked(linked);
            }}
          />
        )}
      </Sheet>
    </>
  );
}
