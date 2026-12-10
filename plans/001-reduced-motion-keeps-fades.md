# 001 — Keep the fades under reduced motion; drop only the movement

- **Status**: DONE
- **Commit**: 654a3f7
- **Severity**: MEDIUM
- **Category**: Accessibility
- **Estimated scope**: 1 file (`app/globals.css`), ~30 lines inside one media query

## Problem

The `prefers-reduced-motion: reduce` block switches off every transition and
entrance on overlays, pages and accordions, opacity included. Under reduced
motion the sync and account popovers, every sheet (More, Link account,
receipts), and every page and card list appear and vanish in a single frame.
Reduced motion should mean fewer and gentler animations, not none: keep the
opacity that explains what appeared, and drop the slide or scale.

It also turns off two animations that never move anything:

- `.flash`, the box-shadow highlight on a course you just jumped to
  (`app/page.tsx:62-64`, `app/timetable/page.tsx:191`). This is pure colour, and
  under reduced motion it is the only cue to which card you landed on.
- `.t-acc-panel-inner`, the accordion content's opacity fade.

```css
/* app/globals.css:1054 — current */
@media (prefers-reduced-motion: reduce) {
  .page-in,
  .rise,
  .flash,
  .skel {
    animation: none !important;
  }
  .t-shimmer::before {
    animation: none !important;
  }
  .t-digit-group.is-animating .t-digit {
    animation: none !important;
  }
  .ring-arc,
  .t-tabs-pill,
  .t-tab,
  .dock-pill,
  .t-dropdown,
  .t-modal,
  .t-acc-panel,
  .t-acc-panel-inner,
  .t-acc-chevron,
  .switch,
  .switch::after {
    transition: none !important;
  }
  .spin {
    animation-duration: 2.4s;
  }
}
```

The JS side already handles reduced motion correctly and stays as it is:
`reducedMotion()` in `components/motion.tsx:25` skips the count-up and digit
pop, and `components/gate.tsx:31` shows the hero rings' end state at once.

## Target

```css
@media (prefers-reduced-motion: reduce) {
  /* Movement goes; colour and opacity stay (the .flash highlight, the accordion's fade). */
  .skel {
    animation: none !important;
  }
  .t-shimmer::before {
    animation: none !important;
  }
  .t-digit-group.is-animating .t-digit {
    animation: none !important;
  }
  .ring-arc,
  .t-tabs-pill,
  .t-tab,
  .dock-pill,
  .t-acc-panel,
  .t-acc-chevron,
  .switch,
  .switch::after {
    transition: none !important;
  }
  /* Pages and cards fade in without rising. */
  .page-in,
  .rise {
    animation: fade 0.2s ease !important;
  }
  /* A card that was just jumped to keeps its highlight over the fade. */
  .rise.flash {
    animation: flash 1500ms var(--ease-out) both !important;
  }
  /* Popovers and sheets fade in place: no scale, no slide from the edge. */
  .t-dropdown,
  .t-modal {
    transform: none !important;
  }
  .t-dropdown {
    transition: opacity 150ms ease !important;
  }
  .t-dropdown.is-closing {
    transition: opacity 120ms ease !important;
  }
  .t-modal {
    opacity: 0;
    transition: opacity 200ms ease !important;
  }
  .t-modal.is-open {
    opacity: 1;
  }
  .t-modal.is-closing {
    opacity: 0;
    transition: opacity 150ms ease !important;
  }
  .spin {
    animation-duration: 2.4s;
  }
}
@keyframes fade {
  from {
    opacity: 0;
  }
}
```

Timing constraints that make these values safe: `usePresence` keeps a closing
Popover mounted for 130ms and a closing Sheet for 190ms
(`components/overlay.tsx:16`, `:149`), so the exit fades (120ms and 150ms)
finish before unmount. The `animation` shorthand resets `.rise`'s
`animation-delay` to 0, so cards fade together with no stagger.
Course cards carry both `.rise` and `.flash` (`components/course.tsx:182`,
`app/page.tsx:64`). Without the `.rise.flash` rule, the `!important` fade on
`.rise` would override the highlight.

## Repo conventions to follow

- All motion lives in `app/globals.css`. Keyframes sit next to the rule that
  uses them (see `@keyframes page-in` right after `.page-in`, `globals.css:972-983`).
- Opacity and colour transitions already use the bare `ease` keyword
  (`.scrim`, `globals.css:866-874`). The reduced-motion fades follow suit.

## Steps

1. In `app/globals.css`, replace the whole `@media (prefers-reduced-motion: reduce) { … }`
   block that starts at line 1054 (the one listing `.page-in, .rise, .flash, .skel`)
   with the **Target** block above, including the `@keyframes fade` that follows it.
2. Leave the second reduced-motion block (`.hue-block, .hue-cell, .tt-row`, around
   line 1150) untouched.

## Boundaries

- Do NOT touch `components/motion.tsx`, `components/gate.tsx`, `components/ring.tsx`.
- Do NOT change any rule outside the reduced-motion block.
- Do NOT add `.press` to the reduced-motion block. The 0.97 press scale is feedback and stays.
- If the block at line 1054 doesn't match the excerpt above, STOP and report.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint` (both exit 0), and `npm run test:e2e`, which should pass as it did before the change.
- **Automated motion check**: `tests/e2e.mjs` → "motion: reduced motion keeps
  the fades and drops the movement" (emulates `reducedMotion: 'reduce'` and
  reads computed styles).
- **Feel check**: in Chrome DevTools → Rendering → "Emulate CSS media feature
  prefers-reduced-motion: reduce", then:
  - Open the sync pill popover: it fades in place, with no grow from the corner.
  - On a phone viewport open More: the sheet fades in where it sits and doesn't slide up from the bottom.
  - Navigate between tabs: content fades in and doesn't rise.
  - Jump to a course from Up next: the blue ring still flashes and fades over 1.5s.
- **Done when**: under reduce, `getComputedStyle(popover).transform === 'none'`
  while it is open, its `transitionProperty === 'opacity'`, and
  `.page-in`'s `animationName === 'fade'`.
