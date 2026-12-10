# 005 — Hero rings: use the easing token instead of a hand-typed curve

- **Status**: DONE
- **Commit**: 654a3f7
- **Severity**: LOW
- **Category**: Cohesion & tokens
- **Estimated scope**: 1 file (`components/gate.tsx`), 1 line

## Problem

The sign-in screen's three hero rings type their curve out by hand:

```tsx
/* components/gate.tsx:66 — current */
style={{ stroke: 'var(--tone)', transition: 'stroke-dashoffset 1600ms cubic-bezier(0.22,1,0.36,1)', transitionDelay: `${i * 160}ms` }}
```

`cubic-bezier(0.22,1,0.36,1)` is exactly `--ease-smooth` (`app/globals.css:85`).
Nothing else in the app types a curve outside `:root`. If the token is ever
tuned, the hero drifts.

The 1600ms duration with a 160ms stagger is fine. This is the signed-out
landing moment, a rare marketing surface where longer motion is allowed.

## Target

```tsx
style={{ stroke: 'var(--tone)', transition: 'stroke-dashoffset 1600ms var(--ease-smooth)', transitionDelay: `${i * 160}ms` }}
```

## Repo conventions to follow

- Easing tokens live in `:root` in `app/globals.css:84-88`. Inline styles may reference them with `var(--…)`.

## Steps

1. In `components/gate.tsx`, in `HeroRings`, change the arc circle's inline
   `transition` from `'stroke-dashoffset 1600ms cubic-bezier(0.22,1,0.36,1)'` to
   `'stroke-dashoffset 1600ms var(--ease-smooth)'`.

## Boundaries

- Do NOT change the duration, delay, ring lengths or reduced-motion handling.
- Do NOT merge `--ease-smooth` and `--ease-out`. They're near-identical
  (`0.22, 1, 0.36, 1` vs `0.23, 1, 0.32, 1`), but consolidating would retime
  ~25 transitions for an imperceptible gain. That's out of scope here.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint` (exit 0).
- **Automated motion check**: `tests/e2e.mjs` → "motion: the sign-in rings sweep on the shared easing token".
- **Feel check**: sign out, then load the gate. The three rings still draw in one after another over about 1.9s.
- **Done when**: the hero arcs' computed `transitionTimingFunction` is `cubic-bezier(0.22, 1, 0.36, 1)`, with no literal left in `gate.tsx`.
