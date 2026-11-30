import { createHmac, timingSafeEqual } from 'node:crypto';
import type { SummarySettings } from '@/lib/insights';

/** A widget link's token: who, which ERP account and which settings, signed with NEXTAUTH_SECRET. */
export interface WidgetClaims {
  g: string;
  u: string;
  s: SummarySettings;
}

const mac = (body: string) => createHmac('sha256', `widget:${process.env.NEXTAUTH_SECRET ?? ''}`).update(body).digest('base64url');

export function signWidget(c: WidgetClaims): string {
  const body = Buffer.from(JSON.stringify(c)).toString('base64url');
  return `${body}.${mac(body)}`;
}

export function verifyWidget(token: string): WidgetClaims | null {
  if (!process.env.NEXTAUTH_SECRET) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = Buffer.from(mac(body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString()) as WidgetClaims;
  } catch {
    return null;
  }
}
