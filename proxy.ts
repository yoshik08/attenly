/**
 * Preview builds show a made-up student: every /api request is answered here from demo/data.json,
 * so a Vercel preview needs no sign-in and never reaches the database or the ERP. Anywhere else
 * (production above all) this does nothing.
 *
 * Try it locally with ATTENLY_DEMO=1. The data comes from the mock ERP (tests/mock-erp).
 */
import { NextResponse, type NextRequest } from 'next/server';
import demo from './demo/data.json';

const DEMO = process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL && process.env.ATTENLY_DEMO === '1');

export const config = { matcher: '/api/:path*' };

export async function proxy(req: NextRequest) {
  if (!DEMO) return NextResponse.next();
  const path = req.nextUrl.pathname;
  const now = new Date().toISOString();
  const user = { name: 'Demo Student', email: 'demo@example.com', image: null };
  // Always "synced just now", so no screen asks for another sync.
  const snapshot = { ...demo.snapshot, syncedAt: now, attendanceSyncedAt: now };
  const account = { universityId: demo.account, label: null, primary: true, needsPassword: false, lastError: null, lastSyncAt: now, term: null, timings: null };

  if (path === '/api/auth/session') return NextResponse.json({ user, expires: '2099-01-01T00:00:00.000Z' });
  if (path === '/api/data') {
    return NextResponse.json({
      signedIn: true,
      user,
      accounts: [account],
      active: demo.account,
      snapshot,
      lastInstructionDay: null,
      holidays: [],
      roomChanges: [],
      freshMs: 180_000,
      serverNow: Date.now(),
      owner: 'demo',
    });
  }
  if (path === '/api/erp/records') {
    const data = (demo.records as Record<string, unknown>)[req.nextUrl.searchParams.get('set') ?? ''];
    if (data) return NextResponse.json({ ok: true, data, fetchedAt: now });
  }
  if (path === '/api/erp/hard-sync') return NextResponse.json({ ok: true, code: 'synced', snapshot });
  // Settings are taken as saved, and are back to normal after a reload.
  if (path === '/api/prefs') return NextResponse.json({ ok: true, ...(await req.json().catch(() => ({}))) });
  return NextResponse.json({ ok: false, error: 'This preview has made-up data, so that isn’t available here.' }, { status: 501 });
}
