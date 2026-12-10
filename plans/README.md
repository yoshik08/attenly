# Animation plans

Written by the `improve-animations` skill (Emil Kowalski's animation
philosophy) at commit `654a3f7`. Each plan is self-contained: exact files,
current code, target values, steps, boundaries and a feel check.

| # | Plan | Severity | Category | Status |
| --- | --- | --- | --- | --- |
| 001 | [Keep the fades under reduced motion; drop only the movement](001-reduced-motion-keeps-fades.md) | MEDIUM | Accessibility | DONE |
| 002 | [Make the phone dock's pill slide like the segmented control's](002-dock-pill-matches-tabs.md) | MEDIUM | Easing & duration · Cohesion | DONE |
| 003 | [Rings answer input in 300ms; keep the 800ms sweep for the first paint](003-ring-arc-follows-input.md) | MEDIUM | Easing & duration | DONE |
| 004 | [Give the switch's press scale a transition](004-switch-press-transition.md) | LOW | Physicality | DONE |
| 005 | [Hero rings: use the easing token instead of a hand-typed curve](005-hero-rings-use-token.md) | LOW | Cohesion & tokens | DONE |
| 006 | [Claim the once-a-session intro in an effect, not during render](006-intro-claim-out-of-render.md) | MEDIUM | Purpose & frequency | DONE |

## Execution order

001 → 002 → 003 → 004 → 005 → 006. All six are independent: no two edit the same
rule. 006 was found while verifying 003: its sweep test showed the intro never
played in a fresh tab. 001 and 003 both touch `app/globals.css`, but different blocks. 003's
`.ring-arc[data-sweep]` rule is still switched off by 001's reduced-motion
`.ring-arc { transition: none !important; }`, which is intended.

Each plan's automated check lives in `tests/e2e.mjs` under the `motion:` tests.

## Considered and not planned

- **Page entrance stacking** (LOW). `.page-in` lifts a page 6px over 200ms, and
  its `.rise` cards lift another 8px over 300ms with a 24ms stagger capped at 8,
  so a card travels about 14px and the last one settles around 490ms after a
  navigation. That's noticeable on the highest-frequency surface, but whether it
  reads as "too much" can't be judged from code. Feel-check it on a phone first.
  If it is too much, make `.rise` opacity-only inside a `.page-in`.
- **`--ease-smooth` and `--ease-out` are near-duplicates** (LOW):
  `cubic-bezier(0.22, 1, 0.36, 1)` vs `cubic-bezier(0.23, 1, 0.32, 1)`. Merging
  would retime about 25 transitions for an imperceptible difference.
- **Missed opportunity: the phone sheet's grabber has no drag-to-dismiss.**
  `components/overlay.tsx:184` draws a grabber, which promises a gesture the sheet
  doesn't support (it closes by ✕, scrim or Escape). A pointer-driven drag would
  close it: track the pointer while held, dismiss past the edge or on a flick
  (velocity `Math.abs(distance) / elapsedMs > 0.11`), add rising friction when
  dragged upward, and spring back otherwise. It's additive and needs a
  real-device feel check, so it isn't planned yet.

## Cleared categories

- **Purpose & frequency**: no animation on 100+/day keyboard actions. The press
  scale (0.97, 160ms, `--ease-out`) already matches the target.
- **Physicality & origin**: no `scale(0)`. Popovers scale from their trigger
  corner (`top right` / `bottom left`), and the desktop modal scales from centre, which is exempt.
- **Interruptibility**: overlays, pills and accordions use transitions, so they
  retarget. Keyframes are used only for mount-once entrances and the digit pop,
  which renders a new value each time.
- **Performance**: no `transition: all`. Height changes use `grid-template-rows`
  (the measured-height exception), and blur stays at 2px.
- **Hover**: Tailwind v4's `hover:` is already gated behind `(hover: hover)`, and the
  hand-written hovers that move anything sit inside `(hover: hover) and (pointer: fine)`.
