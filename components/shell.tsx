'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { useStoreData } from './store';
import { Haptics } from './haptics';
import { useThemeSync } from './theme';
import { ThemeToggle } from './theme-toggle';
import { cn } from './cn';
import { Logo } from './logo';
import { Dock, Sidebar } from './nav';
import { SyncButton } from './sync-status';
import { AccountMenu } from './account-menu';

export { Logo } from './logo';

export function AppShell({ children }: { children: ReactNode }) {
  const { phase } = useStoreData();
  useThemeSync();
  const signedIn = phase === 'ready' || phase === 'error';
  return (
    <div className={cn('min-h-dvh', signedIn && 'lg:grid lg:grid-cols-[252px_minmax(0,1fr)]')}>
      {signedIn && <Sidebar />}
      <div className="relative flex min-h-dvh min-w-0 flex-col">
        <TopBar signedIn={signedIn} />
        {/* Desktop has no top bar once signed in: the theme switch sits at the column's top right. */}
        {signedIn && (
          <div className="absolute right-5 top-4 z-30 hidden lg:block">
            <ThemeToggle />
          </div>
        )}
        <main className="page-bottom mx-auto w-full max-w-[1120px] flex-1 px-4 sm:px-6 lg:px-12">
          {children}
        </main>
      </div>
      {signedIn && <Dock />}
      <Haptics />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Phones: the top bar                                                 */
/* ------------------------------------------------------------------ */

function TopBar({ signedIn }: { signedIn: boolean }) {
  const hasAccount = useStoreData().accounts.length > 0;
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 4);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);

  return (
    <header className={cn('topbar material sticky top-0 z-40', signedIn && 'lg:hidden')} data-scrolled={scrolled}>
      <div className="mx-auto flex h-[var(--bar-h)] max-w-[1120px] items-center justify-between gap-3 px-4 sm:px-6">
        <Link href="/" className="press flex shrink-0 items-center gap-2 rounded-lg py-1" aria-label="Attenly home">
          <Logo size={20} />
          {/* The narrowest phones keep the mark alone once signed in: the sync pill, account and theme switch need the room. */}
          <span className={cn('wordmark text-[19px]', signedIn && 'max-[399px]:sr-only')}>Attenly</span>
        </Link>
        <div className="flex min-w-0 items-center gap-2">
          {signedIn && hasAccount && <SyncButton variant="bar" />}
          {signedIn && <AccountMenu variant="bar" />}
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
