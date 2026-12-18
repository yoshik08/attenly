'use client';

/** Who is signed in, the linked ERP accounts to switch between, and signing out. */
import Link from 'next/link';
import { useRef, useState } from 'react';
import {
  UserCircle,
  CaretUpDown,
  Check,
  IdentificationCard,
  GearSix,
  Plus,
  SignOut,
} from '@/components/icons';
import { useStoreData } from './store';
import { Popover, Sheet } from './overlay';
import { LinkForm } from './link-form';
import { cn } from './cn';

export function initialsOf(name: string | null | undefined, email: string | null | undefined) {
  return (name ?? email ?? '?')
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

export function AccountMenu({ variant }: { variant: 'bar' | 'side' }) {
  const { user, local, accounts, active, activeAccount, switchAccount, signOut, onLinked } = useStoreData();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const initials = initialsOf(user?.name, user?.email);
  const short = active ? `…${active.slice(-3)}` : initials;
  const name = local ? 'Without Google' : (user?.name ?? 'Signed in');

  return (
    <div className={cn('relative', variant === 'bar' && 'shrink-0')}>
      <button
        ref={btn}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={variant === 'bar' ? `Account ${short}` : undefined}
        className={cn(
          'press flex items-center gap-2.5 text-left',
          variant === 'bar'
            ? 'h-9 min-w-9 justify-center rounded-full bg-raised px-2.5 hair'
            : 'w-full rounded-[12px] px-2 py-2 hover:bg-white/[0.045]',
        )}
      >
        {variant === 'bar' ? (
          <span className="mono whitespace-nowrap text-[12.5px] font-semibold text-fg">{short}</span>
        ) : (
          <>
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-raised-2 to-raised text-fg hair">
              <UserCircle size={20} weight="fill" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="sr-only">Account </span>
              <span className="block truncate text-[13.5px] font-semibold text-fg">{name}</span>
              <span className={cn('block truncate text-[11.5px] text-fg-3', activeAccount && !activeAccount.label && 'mono')}>
                {activeAccount ? (activeAccount.label ?? activeAccount.universityId) : 'No ERP account yet'}
              </span>
            </span>
            <CaretUpDown size={15} className="shrink-0 text-fg-3" aria-hidden />
          </>
        )}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={btn} label="Account" placement={variant === 'side' ? 'up' : 'down'}>
        <div className="flex items-center gap-3 px-4 pb-3 pt-4">
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-raised-2 to-raised text-[14px] font-bold hair">
            {local ? <IdentificationCard size={20} aria-hidden /> : initials}
          </span>
          <div className="min-w-0">
            <p className="truncate text-[15px] font-semibold">{local ? 'Signed in without Google' : name}</p>
            {local ? (
              <p className="truncate text-[13px] text-fg-2">Saved in this browser only</p>
            ) : (
              user?.email && <p className="truncate text-[13px] text-fg-2">{user.email}</p>
            )}
          </div>
        </div>
        {accounts.length > 0 && (
          <ul className="hair-t px-1.5 py-1.5" aria-label="ERP accounts">
            {accounts.map((a) => {
              const isActive = a.universityId === active;
              return (
                <li key={a.universityId}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      if (!isActive) void switchAccount(a.universityId);
                    }}
                    className="press flex w-full items-center justify-between gap-3 rounded-[12px] px-2.5 py-2.5 text-left hover:bg-white/[0.05]"
                    aria-current={isActive ? 'true' : undefined}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[15px] font-medium">{a.label ?? a.universityId}</span>
                      <span className="block truncate text-[12px] text-fg-3">
                        {a.label ? <span className="mono">{a.universityId}, </span> : ''}
                        {a.needsPassword ? 'needs password' : local ? 'on this device' : a.primary ? 'primary' : 'linked'}
                      </span>
                    </span>
                    {isActive && <Check size={18} weight="bold" className="shrink-0 text-safe" aria-label="Showing" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="hair-t px-1.5 py-1.5">
          {!local && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setAdding(true);
              }}
              className="press flex w-full items-center gap-3 rounded-[12px] px-2.5 py-2.5 text-left text-[15px] hover:bg-white/[0.05]"
            >
              <Plus size={18} aria-hidden className="text-fg-2" /> Link another ERP account
            </button>
          )}
          <Link
            href="/settings"
            onClick={() => setOpen(false)}
            className="press flex w-full items-center gap-3 rounded-[12px] px-2.5 py-2.5 text-left text-[15px] hover:bg-white/[0.05]"
          >
            <GearSix size={18} aria-hidden className="text-fg-2" /> Settings
          </Link>
        </div>
        <div className="hair-t p-3">
          <button type="button" onClick={() => void signOut()} className="btn btn-danger btn-sm press w-full">
            <SignOut size={16} aria-hidden /> {local ? 'Sign out' : 'Sign out of Google'}
          </button>
        </div>
      </Popover>
      <Sheet open={adding} onClose={() => setAdding(false)} title="Link another ERP account">
        {adding && (
          <LinkForm
            mode="add"
            onLinked={(linked) => {
              setAdding(false);
              void onLinked(linked);
            }}
          />
        )}
      </Sheet>
    </div>
  );
}
