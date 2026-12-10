# 004 — Give the switch's press scale a transition

- **Status**: TODO
- **Commit**: 654a3f7
- **Severity**: LOW
- **Category**: Physicality & origin
- **Estimated scope**: 1 file (`app/globals.css`), 1 line

## Problem

The Settings switch has both classes, `switch press` (`app/settings/page.tsx:728`).
`.press` gives every pressable control `transform: scale(0.97)` on `:active`
with a 160ms transition:

```css
/* app/globals.css:474 */
.press {
  transition: transform 160ms var(--ease-out), background-color 150ms ease, color 150ms ease, box-shadow 150ms ease,
    opacity 150ms ease;
}
.press:active:not(:disabled) { transform: scale(0.97); }
```

But `.switch` is declared later with the same specificity, so its `transition`
replaces `.press`'s outright:

```css
/* app/globals.css:653 — current */
.switch {
  …
  transition: background-color 220ms ease;
}
```

`transform` is no longer transitioned, so on the switch the press scale snaps
to 0.97 in one frame and snaps back on release. Every other `.press` control
eases. `.hue-block`, which also combines with `.press`, already re-lists
`transform 160ms var(--ease-out)` for exactly this reason (`globals.css:1116-1117`).

## Target

```css
.switch {
  …
  transition: background-color 220ms ease, transform 160ms var(--ease-out);
}
```

## Repo conventions to follow

- Exemplar: `.hue-block` (`app/globals.css:1116`) re-lists `transform 160ms var(--ease-out)` alongside its own properties.

## Steps

1. In `app/globals.css`, in `.switch { … }` (around line 653), replace
   `transition: background-color 220ms ease;` with
   `transition: background-color 220ms ease, transform 160ms var(--ease-out);`.

## Boundaries

- Do NOT touch `.switch::after` (the knob) or `.press`.
- Do NOT remove `press` from the switch's className.

## Verification

- **Mechanical**: `npm run typecheck`, `npm run lint` (exit 0).
- **Automated motion check**: `tests/e2e.mjs` → "motion: the settings switch eases its press like every other control".
- **Feel check**: Settings → hold the "Leave out classes held before I registered"
  switch down. It squeezes over 160ms instead of jumping, and releases the same way.
- **Done when**: the switch's computed `transitionProperty` includes `transform` with a `0.16s` duration.
