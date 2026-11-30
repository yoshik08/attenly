import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * A calendar feed link's token: which Google user and which of their ERP accounts,
 * signed with NEXTAUTH_SECRET (its own key, so a widget token is never a calendar one).
 * Calendar apps can't sign in, so the link itself is the key: keep it private.
 */
export interface CalendarClaims {
  g: string;
  u: string;
}

const mac = (body: string) => createHmac('sha256', `calendar:${process.env.NEXTAUTH_SECRET ?? ''}`).update(body).digest('base64url');

export function signCalendar(c: CalendarClaims): string {
  const body = Buffer.from(JSON.stringify({ g: c.g, u: c.u })).toString('base64url');
  return `${body}.${mac(body)}`;
}

export function verifyCalendar(token: string): CalendarClaims | null {
  if (!process.env.NEXTAUTH_SECRET) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const want = Buffer.from(mac(body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString()) as Partial<CalendarClaims>;
    return typeof c.g === 'string' && typeof c.u === 'string' ? { g: c.g, u: c.u } : null;
  } catch {
    return null;
  }
}
