# 003 — Rings answer input in 300ms; keep the 800ms sweep for the first paint

- **Status**: TODO
- **Commit**: 654a3f7
- **Severity**: MEDIUM
- **Category**: Easing & duration
- **Estimated scope**: 2 files (`app/globals.css`, `components/ring.tsx`), ~8 lines

## Problem

The ring's arc takes 800ms to follow every value change:

```css
/* app/globals.css:804 — current */
.ring-arc {
  transition: stroke-dashoffset 800ms var(--ease-smooth);
  filter: drop-shadow(0 0 5px color-mix(in oklab, var(--tone) 55%, transparent));
}
```

That's right for the one time it's explanatory, the intro sweep from zero on
the first Attendance paint of a session (`countUp`, `components/ring.tsx:31-45`,
used from `components/course.tsx:206`). But the same 800ms also runs when the
ring is answering the user directly:

- **Forecast**: every day tapped re-projects each course's *Projected* ring (`app/forecast/page.tsx:326`).
- **Plan the day**: every period toggled moves the course's ring (`app/plan/page.tsx:197`).
- **Calculator**: every keystroke in the attended / held fields moves the answer ring (`app/calculator/page.tsx:204`).

In each case the figure inside the ring settles at about 320ms (the digit pop,
`--digit-dur: 320ms`), and the arc keeps crawling for another half second. The
ring is the one thing the user is watching, and it trails their input.

## Target

- Value changes on a ring that's already shown: **300ms**, `var(--ease-in-out)`
  (`cubic-bezier(0.77, 0, 0.175, 1)`, already defined at `app/globals.css:86`).
  This is an element already on screen changing shape, and UI motion stays under 300ms.
- The first-paint sweep (`countUp`): unchanged, **800ms** `var(--ease-smooth)`.

```css
/* target, app/globals.css */
.ring-arc {
  transition: stroke-dashoffset 300ms var(--ease-in-out);
  filter: drop-shadow(0 0 5px color-mix(in oklab, var(--tone) 55%, transparent));
}
/* The first paint's sweep from zero (count-up) takes its time; later changes answer at once. */
.ring-arc[data-sweep] {
  transition: stroke-dashoffset 800ms var(--ease-smooth);
}
```

```tsx
/* target, components/ring.tsx: the arc <circle> */
className="ring-arc"
data-small={small}
data-sweep={countUp || undefined}
```

The reduced-motion block (`.ring-arc { transition: none !important; }`) still
covers both, and the sign-in hero rings (`components/gate.tsx:66`) set their
own inline transition, so they're unaffected.

## Repo conventions to follow

- Variants of a motion rule are keyed by a `data-*` attribute on the element:
  `.ring-arc[data-small="true"]` (`globals.css:808`), `.t-dropdown[data-side="up"]` (`globals.css:823`).
- Tokens only: `var(--ease-in-out)`, `var(--ease-smooth)`. No new cubic-beziers.

## Steps

1. `app/globals.css`: in `.ring-arc` (around line 804), change
   `transition: stroke-dashoffset 800ms var(--ease-smooth);` to
   `transition: stroke-dashoffset 300ms var(--ease-in-out);`.
2. `app/globals.css`: right after the `.ring-arc[data-small="true"] { … }` rule, add
   the `.ring-arc[data-sweep]` rule from **Target**, with its comment.
3. `components/ring.tsx`: on the arc `<circle>` (the one with `className="ring-arc"`),
   add `data-sweep={countUp || undefined}` after `data-small={small}`.

## Boundaries

- Do NOT change the `countUp`, `delay` or `shown` logic in `ring.tsx`.
- Do NOT touch `components/gate.tsx`.
- Do NOT change the `filter: drop-shadow(...)` values.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint` (exit 0); `npm run test:e2e`
  "forecast: marking days moves the projection…" and "calculator: …" pass.
- **Automated motion check**: `tests/e2e.mjs` → "motion: a ring answers input in
  300ms; the first-paint sweep keeps 800ms".
- **Feel check**:
  - Forecast: tap a day. The Projected arc and its figure land together, and the arc no longer trails.
  - Calculator: type a held count that swings the answer from 40% to 90%. The arc moves as one deliberate stroke, settled by the time you look.
  - First Attendance paint of a fresh tab (sessionStorage cleared): rings still sweep in slowly, staggered.
  - DevTools → Animations at 10%: the update eases in and out symmetrically.
- **Done when**: a ring without `countUp` reports `transitionDuration === '0.3s'`,
  and one with `countUp` reports `'0.8s'`.
