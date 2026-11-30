import type { CourseSummary } from '@/lib/insights';

/** Colours match the app's bands (globals.css). */
const TONE: Record<string, string> = { safe: '#34d47a', condonation: '#ffb23e', medical: '#6aa8ff', detained: '#ff5247' };

/**
 * A Scriptable (iOS) widget script: a 4×2 grid of the courses' attendance, in Attenly's look.
 * The figures are baked in at copy time, so copy it again after a sync to refresh them.
 */
export function scriptableWidget(summaries: CourseSummary[], target: number, syncedAt: number | null, url: string): string {
  const courses = summaries.slice(0, 8).map((s) => ({
    t: shortName(s.title, s.code),
    p: s.pct,
    c: s.status ? TONE[s.status] : '#8b8b92',
  }));
  return `// Attenly widget for Scriptable. Add a Medium or Large Scriptable widget and pick this script.
// Figures are from your last sync; copy the script again from Attenly Settings to update.
const DATA = ${JSON.stringify({ courses, target, syncedAt })};

const w = new ListWidget();
w.backgroundColor = new Color('#000000');
w.setPadding(12, 12, 12, 12);
w.url = ${JSON.stringify(url)};

const head = w.addStack();
head.centerAlignContent();
const title = head.addText('Attenly');
title.font = Font.boldSystemFont(13);
title.textColor = new Color('#f5f5f7');
head.addSpacer();
const sub = head.addText(DATA.syncedAt ? 'synced ' + ago(DATA.syncedAt) : 'target ' + DATA.target + '%');
sub.font = Font.systemFont(10);
sub.textColor = new Color('#8b8b92');
w.addSpacer(8);

const big = config.widgetFamily === 'large';
const items = DATA.courses.slice();
while (items.length < 8) items.push(null);
for (let r = 0; r < 2; r++) {
  if (r) w.addSpacer(6);
  const row = w.addStack();
  for (let i = 0; i < 4; i++) {
    if (i) row.addSpacer(6);
    box(row, items[r * 4 + i]);
  }
}

function box(row, c) {
  const b = row.addStack();
  b.layoutVertically();
  b.size = new Size(big ? 74 : 72, big ? 120 : 52);
  b.cornerRadius = 12;
  b.setPadding(6, 8, 6, 8);
  b.backgroundColor = new Color('#161619');
  if (!c) return;
  b.borderColor = new Color(c.c, 0.35);
  b.borderWidth = 1;
  const pct = b.addText(c.p == null ? '–' : c.p + '%');
  pct.font = Font.boldRoundedSystemFont(big ? 22 : 17);
  pct.textColor = new Color(c.c);
  pct.minimumScaleFactor = 0.6;
  pct.lineLimit = 1;
  b.addSpacer();
  const name = b.addText(c.t);
  name.font = Font.mediumSystemFont(9);
  name.textColor = new Color('#a3a3a9');
  name.lineLimit = 1;
  name.minimumScaleFactor = 0.7;
}

function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 60) return m + 'm ago';
  const h = Math.round(m / 60);
  return h < 48 ? h + 'h ago' : Math.round(h / 24) + 'd ago';
}

if (config.runsInWidget) Script.setWidget(w);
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
