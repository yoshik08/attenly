# 006 — Claim the once-a-session intro in an effect, not during render

- **Status**: DONE
- **Commit**: 654a3f7 (found while verifying plan 003)
- **Severity**: MEDIUM
- **Category**: Purpose & frequency (a rare delight moment that doesn't play)
- **Estimated scope**: 2 files (`components/motion.tsx`, `app/page.tsx`), ~25 lines

## Problem

The Attendance intro is the app's one orchestrated moment: rings sweep in from
zero and figures count up, once per session. The once-per-session claim was a
side effect inside a `useState` initializer:

```ts
/* components/motion.tsx:31 — before */
export function claimIntro(): boolean {
  if (reducedMotion()) return false;
  try {
    if (sessionStorage.getItem(PAINTED_KEY)) return false;
    sessionStorage.setItem(PAINTED_KEY, '1');
    return true;
  } catch {
    return false;
  }
}
/* app/page.tsx:40 — before */
const [intro] = useState(() => claimIntro());
```

React may render a component more than once before keeping one. Strict Mode
always does in development, and concurrent rendering can discard a render in
production. Traced in Chromium on a fresh tab in dev, `claimIntro` ran 4 times.
The first call returned `true` and spent the claim, but React kept a later
render that read `false`. So in a new tab the intro never played: 0 of 6
rings had `data-sweep`. It played only in the tab where the account had just
been linked.

Production behaved the same. Against a `next build` of 654a3f7, a fresh tab
called `claimIntro` 3 times, and 0 of 6 course rings counted up (none carried
the count-up's `transition-delay`). After the account was linked, users never
saw the intro again.

## Target

The read stays pure and runs in render; the write happens once, in an effect, after commit:

```ts
/* components/motion.tsx */
export function introPending(): boolean {
  if (reducedMotion()) return false;
  try {
    return !sessionStorage.getItem(PAINTED_KEY);
  } catch {
    return false;
  }
}
export function useIntro(): boolean {
  const [intro] = useState(introPending);
  useEffect(() => {
    if (!intro) return;
    try {
      sessionStorage.setItem(PAINTED_KEY, '1');
    } catch {}
  }, [intro]);
  return intro;
}
/* app/page.tsx */
const intro = useIntro();
```

## Steps

1. `components/motion.tsx`: replace `claimIntro` with `introPending` and `useIntro` as above, and import `useState`.
2. `app/page.tsx`: import `useIntro` instead of `claimIntro`, and replace `const [intro] = useState(() => claimIntro());` with `const intro = useIntro();`.

## Boundaries

- Do NOT change what the intro does (`countUp`, ring `delay`, `Figure`), or the storage key `attenly:painted`.

## Verification

- **Automated**: `tests/e2e.mjs` → "motion: a ring answers input in 300ms; the
  first-paint sweep keeps 800ms" (a fresh tab's course rings carry `data-sweep`).
- **Manual (traced, dev and production builds)**: on a fresh tab, all 6 course
  rings sweep. Client-side back to Attendance in the same tab: 0 sweep. Reload in
  the same session: 0 sweep.
- **Knock-on**: with the intro playing again, the existing "history shortcut" e2e
  test sometimes read the title and pill boxes mid-entrance. It now waits for the
  page's finite animations to finish before measuring the layout at rest.
- **Feel check**: open the app in a new tab. The rings draw in staggered, the
  figures count up, and neither happens again until the tab is closed.
