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
| 2 Merge 3: `fix/audit-p0` | pending |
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

## Verification log

| Commit | typecheck | lint | `npm test` | other |
|---|---|---|---|---|
| `f4e8ec7` merge 1 | 0 | 0 | (run with merge 2) | |
| `3a2b682` merge 2 | 0 | 0 | 301: 300 pass, 1 skipped | subpath build 0, same 49 routes |
| `fbd86f3` | | | | stylesheet = `main` minus P1 removals |

## Resume instructions

1. `git fetch origin integration/quality main fix/audit-p0 refactor/duet-p1-p2 refactor/opus-p3-p4 refactor/codex-p5`
2. `git checkout -B integration/quality origin/integration/quality`; confirm the pinned SHAs above are unchanged.
3. Continue at the first pending row in Progress. Merge with `git merge --no-ff` in the order
   P1/P2, P3/P4, P0, P5; after each merge run typecheck, lint, `npm test`, a build, the stylesheet
   comparison, and push to `integration/quality` only.
