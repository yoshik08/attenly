# 002 — Make the phone dock's pill slide like the segmented control's

- **Status**: DONE
- **Commit**: 654a3f7
- **Severity**: MEDIUM
- **Category**: Easing & duration · Cohesion & tokens
- **Estimated scope**: 1 file (`app/globals.css`), 1 line

## Problem

The phone dock is the app's main navigation, tapped tens of times a day. Its
selection pill takes 380ms and overshoots past its target before settling:

```css
/* app/globals.css:451 — current */
.dock-pill {
  …
  transition: transform 380ms var(--ease-spring), width 380ms var(--ease-spring);
}
```

`--ease-spring` is `cubic-bezier(0.34, 1.32, 0.64, 1)` (`globals.css:88`). Its
y1 of 1.32 is the overshoot.

- **Over budget.** UI animations stay under 300ms. A nav indicator isn't one of
  the documented exceptions (modals, drawers, sheets, toasts).
- **Off-personality.** The app's other sliding indicator, the segmented
  control's pill, is the documented pattern ("transitions.dev 'tabs sliding'",
  `components/segmented.tsx:10`). It moves with no overshoot:
  ```css
  /* app/globals.css:728 — the exemplar */
  .t-tabs-pill { transition: transform 260ms var(--ease-smooth), width 260ms var(--ease-smooth); }
  ```
  On phones both indicators are on screen together (dock and a page's Year/Term
  tabs), and only one of them bounces.
- **Dead `width` transition.** The dock's five items are equal grid columns
  (`components/shell.tsx:228`, `grid-cols-5`), and the pill's width is always
  `active.offsetWidth - 8` (`shell.tsx:201`), so the width never changes between
  tabs. Resizes go through `place(false)`, which disables the transition.

The iOS-style switch knob (`.switch::after`, `globals.css:668`) also uses
`--ease-spring`. It is documented as "iOS-style switch" and stays as it is.

## Target

```css
.dock-pill {
  …
  transition: transform 260ms var(--ease-smooth);
}
```

## Repo conventions to follow

- Easing tokens live in `:root` in `app/globals.css:84-88`. Use `var(--ease-smooth)`, and don't type a new cubic-bezier.
- Exemplar: `.t-tabs-pill` at `app/globals.css:728`.

## Steps

1. In `app/globals.css`, inside `.dock-pill { … }` (around line 451), replace
   `transition: transform 380ms var(--ease-spring), width 380ms var(--ease-spring);`
   with `transition: transform 260ms var(--ease-smooth);`.

## Boundaries

- Do NOT touch `components/shell.tsx` (the `place()` logic is correct).
- Do NOT change `.switch::after` or the `--ease-spring` token.
- Do NOT change `.t-tabs-pill`.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint` (exit 0); `npm run test:e2e`
  "tab bar navigates on phones…" passes.
- **Automated motion check**: `tests/e2e.mjs` → "motion: the dock pill and the
  tabs pill slide alike, under 300ms" (reads the computed transition and samples
  the pill's x position during a tab change to prove it never passes its target).
- **Feel check** (390×844 viewport or a real phone):
  - Tap Attendance → Timetable → Plan: the pill lands on the tab with no bounce past it.
  - Tap two tabs in quick succession: the pill retargets mid-flight instead of finishing its first move.
  - In DevTools → Animations at 10%: the curve decelerates into the target, and the pill never crosses it.
- **Done when**: `getComputedStyle(document.querySelector('.dock-pill')).transitionDuration === '0.26s'`
  and the sampled x positions never exceed the final x.
