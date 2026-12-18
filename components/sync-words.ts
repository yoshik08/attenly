import { stopwatch } from '@/lib/time';
import type { PersistState } from './store-types';

/**
 * What the last sync attempt means, in plain words. A fast stop (the ERP was
 * slow or rate-limiting) is not a failure of the data: the last snapshot is
 * still on screen, so the status says so.
 */
export function syncMeaning(code: string | null): { text: string; tone: 'condonation' | 'detained' } {
  switch (code) {
    case 'erp_slow':
      return { text: 'ERP slow, showing last sync', tone: 'condonation' };
    case 'rate_limited':
      return { text: 'ERP busy, showing last sync', tone: 'condonation' };
    case 'offline':
      return { text: 'You’re offline', tone: 'condonation' };
    case 'solver_unavailable':
      return { text: 'Captcha reader failed', tone: 'detained' };
    case 'bad_captcha':
      return { text: 'ERP captcha unreadable', tone: 'detained' };
    case 'erp_unreachable':
      return { text: 'ERP unreachable', tone: 'detained' };
    case 'db_unavailable':
      return { text: 'Attenly’s database is down', tone: 'detained' };
    default:
      return { text: 'Sync failed', tone: 'detained' };
  }
}

/** How a finished Force sync went, in one line. */
export function persistOutcome(done: NonNullable<PersistState['done']>): { text: string; tone: 'safe' | 'condonation' | 'detained' } {
  const took = stopwatch(done.tookMs);
  if (done.code === 'synced' || done.code === 'fresh') return { text: `Synced. The ERP took ${took}.`, tone: 'safe' };
  if (done.stopped) return { text: `Stopped waiting after ${took}. If the ERP answers later, it still gets saved.`, tone: 'condonation' };
  if (done.code === 'rate_limited') return { text: 'The ERP is rate-limiting logins. Give it a few minutes.', tone: 'condonation' };
  if (done.code === 'needs_password' || done.code === 'bad_credentials') return { text: 'The ERP wants your password again.', tone: 'detained' };
  if (done.code === 'offline') return { text: `Stopped after ${took}: you look offline.`, tone: 'condonation' };
  if (done.code === 'erp_slow') return { text: `Waited ${took}, the ERP still hadn’t finished. The background sync will keep trying.`, tone: 'detained' };
  return { text: `Stopped after ${took} without new data.`, tone: 'detained' };
}
