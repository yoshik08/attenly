# Integration of P0, P1/P2, P3/P4 and P5

Branch `integration/quality`, cut from `origin/main`. Not merged into `main`, not deployed, no pull request.
Every check below ran in a disposable cloud sandbox: `mongodb-memory-server`, the mock ERP on localhost,
synthetic secrets. No production database, real ERP account or real credential was used.

## Pinned sources

| Ref | SHA |
|---|---|
| `origin/main` | `f31492cc087c2b1ea2f24968f727be146b093879` |
| `origin/refactor/duet-p1-p2` | `38f8528889d80a0ad10544dfa15768538d60d791` |
| `origin/refactor/opus-p3-p4` | `49376430a55a78ea34b86c28648a951076312a52` |
| `origin/fix/audit-p0` | `9681d0d59bb1af4513333a1a16ec3c1939f48043` |
| `origin/refactor/codex-p5` | `e4810a7db5e25944e29a8afd5062c63645768d88` |

All four source branches fork from `f31492c` with nothing of `main` missing.
The repository has no `AGENTS.md` or `CLAUDE.md` (both are listed in `.gitignore`).

## Progress

| Phase | State |
|---|---|
| 1 Baseline on `f31492c` | in progress (see Baseline) |
| 2 Merge 1: `refactor/duet-p1-p2` | done, `f4e8ec7` |
| 2 Merge 2: `refactor/opus-p3-p4` | done, `3a2b682`, plus fix `fbd86f3` |
| 2 Merge 3: `fix/audit-p0` | done, `97d63d7` (P0 ported into the P3/P4 modules) |
| 2 Merge 4: `refactor/codex-p5` | pending |
| 3-8 | pending |

## Baseline (`origin/main` at `f31492c`)

Environment: Linux x86-64, 4 CPUs, 15 GB, Node 22.23.5, npm 10.9.9, `npm ci` from the lockfile,
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/opt/pw-browsers/chromium_headless_shell`.

| Check | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0, no warnings |
| `npm test` | 255 tests: 254 pass, 0 fail, 1 skipped (`.local` captchas folder not in the checkout) |
| build, root (`NEXTAUTH_URL=http://localhost:3200/api/auth`) | exit 0, basePath `""`, 49 app routes |
| build, subpath (`NEXTAUTH_URL=http://localhost:3200/attenly/api/auth`) | exit 0, basePath `/attenly`, the same 49 routes |
| stylesheet, root vs subpath | byte-identical |
| initial JS, gzip (P5 `bundle-size.mjs`) | `/` 253.7, `/forecast` 258.9, `/timetable` 253.4, `/settings` 252.3, `/cgpa` 251.2 KiB; others 230.7-246.2; `/sync` 166.0 |
| `E2E_PROD=1 npm run test:e2e` (subpath build) | 59 tests: 59 pass |
| `npm run test:e2e` (dev server, subpath) | 59 tests: 59 pass |

## Conflict resolutions

### Merge 2 (`refactor/opus-p3-p4` onto P1/P2)

- `components/store.tsx`: P3/P4 split the store into `store.tsx`, `store-persistence.ts`, `store-sync.ts`,
  `store-types.ts`. P1/P2 had replaced the store's own `freshAt` and the literal `180_000` with
  `lib/freshness.ts`. Took the split and re-applied P1/P2 where the code now lives:
  `store-persistence.ts` re-exports `freshAt` from `lib/freshness` (same arithmetic, same name for
  `store-sync.ts` and `tests/store-modules.test.ts`); the provider starts `freshMs` at `FRESH_MS`.
- `package.json`: the `test` script lists P1/P2's and P3/P4's new test files.

### Stylesheet guard after merge 2 (`fbd86f3`)

Tailwind 4 reads every tracked file. The merged build gained a width-capping wrapper utility (six rules)
from a word in `docs/quality/p3-p4.md` and a position-reset utility from a method declaration in
`tests/perf/harness.mjs`. Neither is used by markup. Reworded the doc and assigned the method instead of
declaring it; no CSS configuration changed. The compiled stylesheet then differs from `main` only by the
rules P1 removes (`.hair-b`, the `.btn-mark`/`.btn-line` aliases, `.print-sheet .no-print`, three hover
utilities from `dayToneClass`).

### Merge 3 (`fix/audit-p0` onto P1/P2 + P3/P4)

P0 was written against the pre-split files; each hunk went to where P3/P4 moved its code.

| P0 change | Was in | Now in |
|---|---|---|
| load ignores an older answer for the same term (P0-22) | `store.tsx` | `store.tsx` (load) |
| `ended()` / `lastSyncMessage` on every sync end (P0-23) | `store.tsx` | `store-sync.ts`, returned by `useSyncEngine` |
| local sync acts only for the sign-in that asked (P0-21), keeps over the stored copy (P0-22) | `store.tsx` | `store-sync.ts` (`runLocalSync`) |
| cloud sync never lands an older copy (P0-22) | `store.tsx` | `store-sync.ts` (`runSync`) |
| `pickSynced` / `setTerm` answer (P0-23) | `store.tsx` | `store.tsx`; type in `store-types.ts` |
| `serialSaves` for preferences (P0-26) | `store.tsx` | `store.tsx` |
| three more per-account prefixes cleared (P0-25) | `store.tsx` | `store-persistence.ts` (`ACCOUNT_COPIES`) |
| Feedback answer cleared by Clear this device (P0-25) | `store.tsx` | `store-persistence.ts` (`DEVICE_KEYS`) |
| `applyBunkPlan` (P0-01) | forecast page | forecast page (merged cleanly; `slotOf` from `lib/forecast.ts`) |
| blocks split at a break (P0-05) | timetable page | `lib/timetable-week.ts` |
| setTerm error line (P0-23) | settings page | `components/settings/semester.tsx` |
| widget decimals (P0-02) | settings page | `components/settings/widget.tsx` |
| `gradeDetailLookup` (P0-16) | cgpa page | cgpa page (unused `detailKey`, `part`, `GradeDetail` imports dropped) |

Other resolutions: feedback, marks and payments combine P0's React imports and `active` with
P3/P4's generated icons and `useStoreData` (every field they read is in `StoreData`); `lib/gpa.ts`
keeps P1/P2's `computeGpa` and P0's `gradeDetailLookup`; `package.json` runs P0's three test files.

Semantic conflicts that compiled or merged silently:

- `lib/local-snapshot.ts`: P0's new `olderSnapshot` called `sameTerm`, which P1/P2 removed in favour of
  `sameTermIds` (identical body). Typecheck caught it; now calls `sameTermIds`.
- `tests/snapshots.test.ts` (P1/P2) pinned `main`'s pre-fix result that a local pull whose attendance
  read failed drops the programme. P0-24 intentionally keeps the programme found with the kept attendance.
  The assertion now expects the corrected value, and a new assertion keeps the original intent for the
  case P0-24 does not change (attendance read, no programme: none).

Tests added for the ported code: `tests/timetable-week.test.ts` (blocks split at a break),
`tests/store-modules.test.ts` (`DEVICE_KEYS` includes the Feedback answer; `clearRecordCopies` drops the
three new prefixes and keeps settings, theme, the local sign-in and the Feedback answer).

## Verification log

| Commit | typecheck | lint | `npm test` | other |
|---|---|---|---|---|
| `f4e8ec7` merge 1 | 0 | 0 | (run with merge 2) | |
| `3a2b682` merge 2 | 0 | 0 | 301: 300 pass, 1 skipped | subpath build 0, same 49 routes |
| `fbd86f3` | | | | stylesheet = `main` minus P1 removals |
| `97d63d7` merge 3 | 0 | 0 | 339: 338 pass, 1 skipped | subpath build 0, same 49 routes; stylesheet = `main` minus P1 removals; `gen-icons` output unchanged; `E2E_PROD=1` e2e 59/59 |

## Resume instructions

1. `git fetch origin integration/quality main fix/audit-p0 refactor/duet-p1-p2 refactor/opus-p3-p4 refactor/codex-p5`
2. `git checkout -B integration/quality origin/integration/quality`; confirm the pinned SHAs above are unchanged.
3. Continue at the first pending row in Progress. Merge with `git merge --no-ff` in the order
   P1/P2, P3/P4, P0, P5; after each merge run typecheck, lint, `npm test`, a build, the stylesheet
   comparison, and push to `integration/quality` only.
