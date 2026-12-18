import { createHmac, timingSafeEqual } from 'node:crypto';
import type { SummarySettings } from '@/lib/insights';
import { cleanTarget, DEFAULT_TARGET, DEFAULT_WEIGHTS, type CourseTargets, type PctDecimals, type Weights } from '@/lib/math';

/** A widget link's token: who, which ERP account and which settings, signed with NEXTAUTH_SECRET. */
export interface WidgetClaims {
  g: string;
  u: string;
  s: WidgetSettings;
}

/**
 * The settings a widget is summarised with. Settings → Exact percentages comes along
 * (`exactPct`, `pctDecimals`), so the widget shows the figure and band the app does; a
 * token made before it was carried reads as the ERP's rounded figure, as it always showed.
 */
export type WidgetSettings = SummarySettings & { pctDecimals: PctDecimals };

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * The settings a widget is summarised with, whatever the request or an older token carried:
 * every field present and usable, so a malformed one never crashes the widget's feed.
 */
export function cleanWidgetSettings(v: unknown): WidgetSettings {
  const s = isObj(v) ? v : {};
  const w = isObj(s.weights) ? s.weights : {};
  const weights = {} as Weights;
  for (const k of ['L', 'T', 'P', 'S'] as const) {
    const n = w[k];
    weights[k] = typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : DEFAULT_WEIGHTS[k];
  }
  const courseTargets: CourseTargets = {};
  if (isObj(s.courseTargets)) {
    for (const [code, t] of Object.entries(s.courseTargets).slice(0, 60)) {
      const clean = cleanTarget(t);
      if (clean != null) courseTargets[code.slice(0, 24)] = clean;
    }
  }
  const tcbr = isObj(s.tcbr) ? s.tcbr : {};
  const perCourse: Record<string, number> = {};
  if (isObj(tcbr.perCourse)) {
    for (const [code, n] of Object.entries(tcbr.perCourse).slice(0, 60)) {
      if (typeof n === 'number' && Number.isFinite(n) && n > 0) perCourse[code.slice(0, 24)] = Math.min(Math.floor(n), 999);
    }
  }
  // As the app reads them (components/store.tsx): the decimals decide, and an older one-switch
  // setting meant two decimals.
  const d = s.pctDecimals;
  const pctDecimals: PctDecimals = d === 0 || d === 1 || d === 2 ? d : s.exactPct === true ? 2 : 0;
  return {
    target: cleanTarget(s.target) ?? DEFAULT_TARGET,
    courseTargets,
    weights,
    tcbr: { enabled: tcbr.enabled === true, perCourse },
    exactPct: pctDecimals > 0,
    pctDecimals,
  };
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
    const c = JSON.parse(Buffer.from(body, 'base64url').toString()) as Partial<WidgetClaims> | null;
    if (!c || typeof c.g !== 'string' || typeof c.u !== 'string') return null;
    return { g: c.g, u: c.u, s: cleanWidgetSettings(c.s) };
  } catch {
    return null;
  }
}
