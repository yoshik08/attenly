import type { CourseSummary } from '@/lib/insights';
import { cutPct, type PctDecimals } from '@/lib/math';

/** Colours match the app's bands (globals.css). */
const TONE: Record<string, string> = { safe: '#34d47a', condonation: '#ffb23e', medical: '#6aa8ff', detained: '#ff5247' };

/**
 * A Scriptable (iOS) widget script: a 4×2 grid of the courses' attendance, in Attenly's look.
 * The figures are baked in at copy time, so copy it again after a sync to refresh them.
 */
export type WidgetCourse = { t: string; p: number | null; c: string; g?: number };

/**
 * The figure each course shows: the ERP's rounded one, or under Settings → Exact percentages
 * the exact one cut to `decimals` (as the app shows it), with the band the summary gave it.
 */
export function widgetCourses(summaries: CourseSummary[], decimals: PctDecimals = 0): WidgetCourse[] {
  return summaries.slice(0, 8).map((s) => ({
    t: shortName(s.title, s.code),
    p: decimals > 0 && s.exact != null ? cutPct(s.exact, decimals) : s.pct,
    c: s.status ? TONE[s.status] : '#8b8b92',
    g: s.target,
  }));
}

/**
 * With `live`, the script fetches fresh figures from that link each time iOS refreshes the
 * widget (after every website sync) and falls back to the last copy it saw.
 */
export function scriptableWidget(
  summaries: CourseSummary[],
  target: number,
  syncedAt: number | null,
  url: string,
  live: string | null,
  /** The account the script is for: each account's widget keeps its last good copy in a file of its own. */
  account: string | null = null,
  /** Settings → Exact percentages: decimals shown (0, the ERP's whole number). */
  decimals: PctDecimals = 0,
): string {
  const courses = widgetCourses(summaries, decimals);
  const cacheFile = `attenly-widget${account ? `-${fileTag(account)}` : ''}.json`;
  return `// Attenly widget for Scriptable. Add a Medium or Large Scriptable widget and pick this script.
${live ? '// Updates itself from Attenly after each sync. Keep this link private.' : '// Figures are from your last sync; copy the script again from Attenly Settings to update.'}
const LIVE = ${JSON.stringify(live)};
let DATA = ${JSON.stringify({ courses, target, syncedAt })};
const fm = FileManager.local();
const cache = fm.joinPath(fm.documentsDirectory(), ${JSON.stringify(cacheFile)});
if (LIVE) {
  try {
    const r = new Request(LIVE);
    r.timeoutInterval = 10;
    const d = await r.loadJSON();
    if (d && d.courses) { DATA = d; fm.writeString(cache, JSON.stringify(d)); }
    else throw new Error('bad');
  } catch (e) {
    if (fm.fileExists(cache)) DATA = JSON.parse(fm.readString(cache));
  }
}

const sw = Device.screenSize().width;
const big = config.widgetFamily === 'large';
const WW = sw >= 428 ? 364 : sw >= 414 ? 360 : sw >= 390 ? 338 : sw >= 375 ? 329 : 321;
const WH = big ? (sw >= 428 ? 382 : sw >= 390 ? 354 : 345) : (sw >= 428 ? 170 : sw >= 390 ? 158 : 155);
const PAD = 16;

const w = new ListWidget();
w.refreshAfterDate = new Date(Date.now() + 15 * 60000);
w.backgroundGradient = (() => { const g = new LinearGradient(); g.colors = [new Color('#111114'), new Color('#050506')]; g.locations = [0, 1]; return g; })();
w.setPadding(PAD - 2, PAD, PAD - 2, PAD);
w.url = ${JSON.stringify(url)};

const head = w.addStack();
head.centerAlignContent();
const title = head.addText('Attenly');
title.font = Font.semiboldRoundedSystemFont(14);
title.textColor = new Color('#f5f5f7');
head.addSpacer();
const sub = head.addText(DATA.syncedAt ? ago(DATA.syncedAt) : '');
sub.font = Font.mediumSystemFont(11);
sub.textColor = new Color('#6e6e75');
w.addSpacer(10);
w.addImage(grid(WW - PAD * 2, WH - PAD * 2 - 22));
w.addSpacer();

function grid(W, H) {
  const list = DATA.courses.slice(0, 8);
  const rows = Math.max(1, Math.ceil(list.length / 2));
  const ctx = new DrawContext();
  ctx.size = new Size(W, H);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const gap = 18, cw = (W - gap) / 2, rh = H / rows;
  const fs = Math.min(15, rh * 0.42);
  list.forEach((c, i) => {
    const x = (i % 2) * (cw + gap), y = Math.floor(i / 2) * rh + (rh - fs - 12) / 2;
    const col = new Color(c.c);
    ctx.setFont(Font.mediumSystemFont(fs * 0.82));
    ctx.setTextColor(new Color('#a3a3a9'));
    ctx.setTextAlignedLeft();
    ctx.drawTextInRect(c.t, new Rect(x, y + fs * 0.12, cw - 50, fs + 4));
    ctx.setFont(Font.boldRoundedSystemFont(fs));
    ctx.setTextColor(col);
    ctx.setTextAlignedRight();
    ctx.drawTextInRect(c.p == null ? '–' : c.p + '%', new Rect(x + cw - 60, y, 60, fs + 4));
    const by = y + fs + 6, bh = 5;
    bar(ctx, new Rect(x, by, cw, bh), new Color('#ffffff', 0.08));
    if (c.p) bar(ctx, new Rect(x, by, Math.max(bh, cw * Math.min(c.p, 100) / 100), bh), col);
    const tx = x + cw * (c.g || DATA.target) / 100;
    ctx.setFillColor(new Color('#ffffff', 0.55));
    ctx.fillRect(new Rect(tx - 0.75, by - 2, 1.5, bh + 4));
  });
  return ctx.getImage();
}

function bar(ctx, r, color) {
  const p = new Path();
  p.addRoundedRect(r, r.height / 2, r.height / 2);
  ctx.addPath(p);
  ctx.setFillColor(color);
  ctx.fillPath();
}

function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  const h = Math.round(m / 60);
  return h < 48 ? h + 'h ago' : Math.round(h / 24) + 'd ago';
}

if (config.runsInWidget) Script.setWidget(w);
else if (big) await w.presentLarge();
else await w.presentMedium();
Script.complete();
`;
}

function shortName(title: string, code: string): string {
  const t = (title || code).replace(/\s+/g, ' ').trim();
  if (t.length <= 12) return t;
  const initials = t.split(/[\s&-]+/).filter((x) => /^[A-Za-z]/.test(x) && !/^(and|of|the|for|in|to)$/i.test(x)).map((x) => x[0].toUpperCase()).join('');
  return initials.length >= 2 ? initials : code;
}

/** A short, stable tag for an account id (FNV-1a), so the file name doesn't spell the id out. */
function fileTag(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}
