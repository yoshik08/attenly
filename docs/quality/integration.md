# Integration of P0, P1/P2, P3/P4 and P5

Branch `integration/quality`, cut from `origin/main`. Not merged into `main`, not deployed, no pull request.
Every check below ran in a disposable cloud sandbox: `mongodb-memory-server`, the mock ERP on localhost,
synthetic secrets. No production database, real ERP account or real credential was used. Numbers here were
measured in this sandbox; anything not measured says so.

## Pinned sources

| Ref | SHA |
|---|---|
| `origin/main` at the start | `f31492cc087c2b1ea2f24968f727be146b093879` |
| `origin/main` at the end (one new commit, merged, see Merge 5) | `69871fb68ed67b8931a74fcaec6b93488cdb792e` |
| `origin/refactor/duet-p1-p2` | `38f8528889d80a0ad10544dfa15768538d60d791` |
| `origin/refactor/opus-p3-p4` | `49376430a55a78ea34b86c28648a951076312a52` |
| `origin/fix/audit-p0` | `9681d0d59bb1af4513333a1a16ec3c1939f48043` |
| `origin/refactor/codex-p5` | `e4810a7db5e25944e29a8afd5062c63645768d88` |

All four source branches fork from `f31492c`. None of them, and not `main`, was changed by this work (checked
with `git fetch` at the end: the four source SHAs are unchanged). The repository has no `AGENTS.md` or
`CLAUDE.md` (both are in `.gitignore`).

## Progress

| Phase | State |
|---|---|
| 1 Baseline on `f31492c` (and again on `69871fb`) | done |
| 2 Merges: P1/P2 `f4e8ec7`, P3/P4 `3a2b682` (+ `fbd86f3`), P0 `97d63d7`, P5 `191202e`, `main` `5b0d889` | done |
| fixes after the first and second final runs | `736f9cc` (e2e), `9fe1483` (upgrade fixture clock) |
| 3 P0 reconciliation, P0-04, P0-28 | done (below) |
| 4 Authentication and data compatibility | done (below) |
| 5 Visual regression | done (below) |
| 6 Performance | done (below) |
| 7 Complete matrix from a clean checkout | done on `2464506` (see "Final verification") |
| 8 Independent review (six read-only reviewers) | done; findings below |

## History of the branch

```
9fe1483 Quality: the upgrade fixture's tokens are read as of when they were made
736f9cc E2E: exact Attendance heading; read preferences once their save answered
5b0d889 Merge origin/main (69871fb): home page metadata and server-rendered heading
ca7f632 Quality: bundle budgets from the integrated build
46c221e Store: a sync answered for a replaced sign-in ends this tab's "Syncing…"
a329233 Quality: browser upgrade check covers switching, offline and bad sessions
8039e89 Quality: upgrade and rollback in the browser, both builds on one database
86eafcf Quality harness: stop the whole server, refuse a busy port
191202e Merge refactor/codex-p5 (e4810a7): P5 quality tooling
97d63d7 Merge fix/audit-p0 (9681d0d): P0 correctness fixes, ported into the P3/P4 modules
fbd86f3 Integration: keep two stray Tailwind utilities out of the stylesheet
3a2b682 Merge refactor/opus-p3-p4 (4937643): P3 modularity and P4 runtime performance
f4e8ec7 Merge refactor/duet-p1-p2 (38f8528): P1 dead code removal and P2 shared logic
```

Each merge is a separate `--no-ff` merge commit; docs-only commits are left out of the list above.

## Baseline (`origin/main` at `f31492c`)

Environment: Linux x86-64, 4 CPUs, 15 GB, Node 22.23.5, npm 10.9.9, `npm ci` from the lockfile,
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/opt/pw-browsers/chromium_headless_shell`, `MONGOMS_VERSION=7.0.24`.

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run lint` | exit 0, no warnings |
| `npm test` | 255 tests: 254 pass, 0 fail, 1 skipped (`.local` captchas folder not in the checkout) |
| build, root (`NEXTAUTH_URL=http://localhost:3200/api/auth`) | exit 0, basePath `""`, 49 app routes |
| build, subpath (`NEXTAUTH_URL=http://localhost:3200/attenly/api/auth`) | exit 0, basePath `/attenly`, the same 49 routes |
| stylesheet, root vs subpath | byte-identical |
| initial JS, gzip (`tests/quality/bundle-size.mjs`) | `/` 253.7, `/forecast` 258.9, `/timetable` 253.4, `/settings` 252.3, `/cgpa` 251.2 KiB; others 230.7-246.2; `/sync` 166.0 |
| `E2E_PROD=1 npm run test:e2e` (subpath build) | 59 tests: 59 pass |
| `npm run test:e2e` (dev server, subpath) | 59 tests: 59 pass |

An unset `NEXTAUTH_URL` builds the `/attenly` layout (lib/site.ts), so root builds always set it explicitly.
The e2e stack (`tests/stack.mjs`) serves only `/attenly`; the root layout is checked in the browser with the
visual harness (`--base-path ''`), see Visual regression.

## Conflict resolutions

### Merge 1: `refactor/duet-p1-p2` (`f4e8ec7`)

No conflicts.

### Merge 2: `refactor/opus-p3-p4` (`3a2b682`, then `fbd86f3`)

- `components/store.tsx`: P3/P4 split the store into `store.tsx`, `store-persistence.ts`, `store-sync.ts`,
  `store-types.ts`. P1/P2 had replaced the store's own `freshAt` and the literal `180_000` with
  `lib/freshness.ts`. Took the split and re-applied P1/P2 where the code now lives:
  `store-persistence.ts` re-exports `freshAt` from `lib/freshness` (same arithmetic, same export name for
  `store-sync.ts` and `tests/store-modules.test.ts`); the provider starts `freshMs` at `FRESH_MS`.
- `package.json`: the `test` script lists P1/P2's and P3/P4's new test files.
- Stylesheet (`fbd86f3`): Tailwind 4 reads every tracked file. The merged build gained a width-capping
  wrapper utility (six rules) from a word in `docs/quality/p3-p4.md` and a position-reset utility from a
  method declaration in `tests/perf/harness.mjs`. Neither is used by markup. Reworded two words in the doc and
  assigned the method instead of declaring it (same behaviour). No CSS configuration changed.

### Merge 3: `fix/audit-p0` (`97d63d7`)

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

Feedback, marks and payments combine P0's React imports and `active` with P3/P4's generated icons and
`useStoreData` (every field they read is in `StoreData`). `lib/gpa.ts` keeps P1/P2's `computeGpa` and P0's
`gradeDetailLookup`. `package.json` runs P0's three test files.

Semantic conflicts that compiled or merged silently:

- `lib/local-snapshot.ts`: P0's new `olderSnapshot` called `sameTerm`, which P1/P2 removed in favour of
  `sameTermIds` (identical body). Typecheck caught it; now calls `sameTermIds`.
- `tests/snapshots.test.ts` (P1/P2) pinned `main`'s pre-fix result that a local pull whose attendance read
  failed drops the programme. P0-24 intentionally keeps the programme found with the kept attendance. The
  assertion now expects the corrected value, and a new assertion keeps the original intent for the case
  P0-24 does not change (attendance read, no programme: none).

Tests added for the ported code: `tests/timetable-week.test.ts` (blocks split at a break),
`tests/store-modules.test.ts` (`DEVICE_KEYS` includes the Feedback answer; `clearRecordCopies` drops the three
new prefixes and keeps settings, theme, the local sign-in and the Feedback answer).

### Merge 4: `refactor/codex-p5` (`191202e`)

No textual conflicts; `package-lock.json` comes from P5 alone and `npm ci` / `npm ls --all` are consistent.
`knip.json` gained P3/P4's command-line scripts (`tests/perf/*.mjs`, `scripts/**/*.mjs`) as entries; without
them the dead-code gate failed on six "unused files".

### Merge 5: `origin/main` advanced to `69871fb` (`5b0d889`)

`main` gained one commit during the integration: the Attendance screen moved verbatim from `app/page.tsx` to
`components/attendance-page.tsx` (checked: identical but for a byte-order mark), and `app/page.tsx` became a
server page with metadata and a visually hidden heading. Took `main`'s new `app/page.tsx` and applied the
integration's changes to the old `app/page.tsx` (generated icons, `useStoreData`/`useSyncStatus`, P3/P4's
`FirstSync`) to `components/attendance-page.tsx`; the result is byte-identical to the integration's previous
`app/page.tsx`.

That commit also broke two e2e tests on `main` itself (57/59 with `E2E_PROD=1` at `69871fb`, measured): its
hidden `<h1>KL University Attendance Calculator</h1>` makes locators that match the heading "Attendance" as a
substring resolve to two elements. Fixed in `736f9cc` (below).

## Fixes made during the integration

| Commit | What | Why |
|---|---|---|
| `fbd86f3` | two stray Tailwind utilities out of the stylesheet | P3/P4's doc and perf harness added rules to the production CSS |
| `97d63d7` | `sameTerm` → `sameTermIds` in `olderSnapshot` | P0 called a helper P1/P2 removed |
| `191202e` | Knip entries for P3/P4 scripts | dead-code gate failed on the merged tree |
| `86eafcf` | visual/runtime harness stops the whole server; refuses a busy port | `next start`'s child process survived `kill()`, kept the port, and the next run silently measured the previous build |
| `46c221e` | a sync answered for a replaced local sign-in ends this tab's "Syncing…" | P0-21 dropped such an answer without ending the sync state (another tab kept spinning for minutes; on `main` it always ended); found by the auth reviewer |
| `ca7f632` | bundle budgets from the integrated build | `main`'s budgets would let P3/P4's 5.5-12.8 KiB gain erode unnoticed; tolerance unchanged |
| `736f9cc` | e2e: exact "Attendance" heading locators (4) | `main`'s hidden heading made them ambiguous; 2 tests failed on `main` and here |
| `736f9cc` | e2e: "holidays and room changes" waits for the PATCH answer before reading MongoDB | race exposed by P0-26 (see below) |
| `9fe1483` | upgrade fixture's tokens read as of when they were made | P5's committed fixture holds a sealed ERP session that the app expires 6 h after sealing and a 30-day NextAuth JWT; `test:quality` passed only within 6 h of the fixture being made and failed from then on (seen in the second final run) |

### The upgrade fixture's clock

`consume()` (P5, `tests/quality/upgrade/state.mts`) opened the fixture's sealed ERP session and NextAuth JWT at
today's date. The session's seal expires 6 hours after it is made (`lib/local.ts`, the same on `main`), so the
check failed once the fixture was older than that, and the JWT (30-day `maxAge`) would have failed from
mid-January 2027. It now finds the seal's own expiry from the token (open up to that moment, never after: a
binary search over a pinned clock), checks it opens for its account just before and for none just after, and
reads the JWT at that moment. No fixture regenerated, no assertion dropped. Checked with the process clock
shifted 200 days ahead: 2/2. The same probe over the whole unit suite found no other date-dependent test (its
only two failures were assertions comparing `Date` objects with the probe's own `Date` subclass).

### The "holidays and room changes" e2e race

The first dev-server e2e run of the integrated tree failed this test (the database still held the reset room
change). Reproduced in dev mode with only this test and the one that links the account: integration 2 of 6
runs failed, `fix/audit-p0` alone 5 of 8, `main` 0 of 6, `refactor/opus-p3-p4` 0 of 8. Logged timings (P0 tip):
the PATCH left at 3877 ms, the test saw the field emptied at 3889 ms and read MongoDB before the answer at
3897 ms. Cause: on `main` `savePref` started `fetch` inside the click handler before React rendered; P0-26's
`serialSaves` shows the value first and sends it in the next microtask, so the screen now changes a few ms
before the request leaves. The save itself is unaffected (sent, in order, answered 200); the test asserted
server state after only the optimistic screen change. The test now waits for the PATCH answer, as it already
did when adding a holiday; assertions unchanged. 8 of 8 dev-server runs of the affected tests pass after it.
P0's report ran only production-mode e2e, which is why it did not see this.

## P0 reconciliation (P0-01 … P0-36)

P0's report gives "31 CONFIRMED_FIXED, 2 NOT_A_BUG, 1 DEFERRED", which sums to 34. Its own table has
33 CONFIRMED_FIXED (P0-04 partly), 2 NOT_A_BUG (P0-07, P0-30) and 1 DEFERRED_WITH_REASON (P0-28) = 36; the
"31" matches its count of pure regression tests, not of fixes. Every row below was checked in the integrated
code (by me, and independently by the calculations reviewer, who diffed P0's own changes against the P0 merge
for all 35 files P0 touched: 29 identical, 6 differing only where code moved).

| ID | Problem (short) | P0 disposition | Integrated location | Regression test | Verified | Limitations |
|---|---|---|---|---|---|---|
| 01 | bunk plan cleared not-taken classes | FIXED | `lib/bunk.ts` `applyBunkPlan`; `app/forecast/page.tsx` `showBunk` | `audit-p0`: two P0-01 tests | pass; reviewer re-ran the plan through `lib/forecast.ts` projection at 85/80/75 | — |
| 02 | widget lost Exact percentages | FIXED | `lib/widget-token.ts`, `lib/scriptable.ts`, `app/api/widget/route.ts`, `components/settings/widget.tsx` | two P0-02 tests | pass; old tokens verify on both builds | — |
| 03 | timed period already on the register still "up next" | FIXED | `lib/insights.ts` `markedOn`, `aheadToday` | P0-03 | pass | History's own marks don't use it (untimed periods only) |
| 04 | Sunday teaching ignored in trimester end | FIXED (partly) | `lib/program.ts` | P0-04 | pass | see P0-04 below |
| 05 | timetable merged blocks across a break | FIXED | `lib/insights.ts` `runsOn`; `lib/timetable-week.ts` `blocksOf`; `lib/ics.ts` | P0-05; integration test in `timetable-week.test.ts` | pass | — |
| 06 | zero-padded periods | FIXED | `lib/insights.ts` `periodNumber`; `app/history/page.tsx` | P0-06 | pass | — |
| 07 | calculator rounds | NOT_A_BUG | — | existing calculator tests | unchanged | — |
| 08 | verdict ignored scheduled types without register | FIXED | `lib/insights.ts`, `lib/math.ts` | P0-08 | pass | — |
| 09 | budgets past 999 shown out of reach | FIXED | `lib/math.ts` `componentBudget` | P0-09 | pass | capped at 1,000,000 |
| 10-12, 17, 18 | Estimate CGPA terms and keys | FIXED | `lib/estimate.ts`; `components/estimate-cgpa.tsx` | P0-10, 11, 12, 17, 18 | pass | a second same-named component starts from the default bar |
| 13-16 | grades awaited, failed credits, term grouping, detail lookup | FIXED | `lib/gpa.ts`; `app/cgpa/page.tsx` | P0-13 … P0-16 | pass; stored `sgpaTerms` keys keep the first spelling | — |
| 19 | maintenance page read as empty | FIXED | `lib/erp/full-sync.ts`, `lib/erp/parsers.ts` `isGridAnswer` | P0-19 (pure and MongoDB + mock ERP) | pass | a real "nothing here" page without a table would read as failed (data kept); unverified against the real ERP |
| 20 | account-wide fallback used an older copy | FIXED | `lib/db/snapshots.ts` | P0-20 (MongoDB) | pass; DB reviewer's differential run | — |
| 21 | late local answer patched another sign-in | FIXED | `components/store-sync.ts`, `components/local.ts` | three P0-21 tests | pass; plus `46c221e` | — |
| 22 | stale fallback / older answer replaced newer | FIXED | `lib/sync.ts`; `components/store.tsx`, `store-sync.ts` | P0-22 (`olderSnapshot`) | pass | server race window not reproducible deterministically |
| 23 | setTerm said ok when its sync failed | FIXED | `components/store.tsx`, `store-sync.ts`, `components/settings/semester.tsx` | e2e semester tests | e2e pass | no unit test (hook) |
| 24 | partial local sync dropped the programme | FIXED | `lib/local-snapshot.ts` `keepFailed` | P0-24; `snapshots.test.ts` updated | pass | — |
| 25 | Forget data / sign-out left per-account copies | FIXED | `components/store-persistence.ts` | integration tests in `store-modules.test.ts` | pass | — |
| 26 | preference saves out of order | FIXED | `lib/serial-saves.ts`; `components/store.tsx` | two P0-26 tests | pass | — |
| 27 | Feedback, Marks, Payments across an account switch | FIXED | the three pages | e2e account switching; browser upgrade scenarios | pass | no dedicated unit test |
| 28 | online orders only refresh on a sync | DEFERRED | — | — | confirmed | see P0-28 below |
| 29 | missing balance shown as Settled | FIXED | `app/payments/page.tsx` `FeeLedger` | e2e Payments | pass | — |
| 30 | fee order aggregation | NOT_A_BUG (now tested) | `lib/fee-orders.ts` | P0-30 | pass; reviewer's synthetic run (below) | — |
| 31-34 | past events, calendar end, impossible dates, future dates | FIXED | `lib/ics.ts`, `lib/erp/parsers.ts`, `lib/terms.ts` | P0-31 … P0-34 | pass | — |
| 35 | time-only period headers | FIXED | `lib/erp/parsers.ts` | P0-35 | pass | a timed break column would count as a period |
| 36 | one-letter header aliases | FIXED | `lib/erp/parsers.ts` | P0-36 | pass | — |

No P0 fix was lost, duplicated, or overridden by a moved copy of older code (one `blocksOf`, one bunk-plan
apply, one copy of each settings section; checked by grep and by the reviewers).

### P0-04

`lib/program.ts` now counts Sunday (7) in `teachingWeekdays`, `lastTeachingWeekday` and `trimesterEnd`. Two
things on the Holidays screen still assume Sundays are off:

1. the calendar paints Sundays as off and its footnote reads "Sundays are always off" (presentation and
   wording: left as they are, out of scope);
2. `app/holidays/page.tsx` `classesIn` skips Sundays when counting the classes a holiday takes off
   (`if (d.getDay() !== 0) n += …`). For a timetable with Sunday periods the count is too low. P0's report
   called the remainder "display only"; this part is a calculated value.

Proposed, not applied (it is new scope with no test harness for that component): drop the Sunday condition
(`n += perDay.get(WEEK[d.getDay()]) ?? 0`). A timetable without Sunday periods has no `Sun` entry, so its
counts do not change; with a test, move `classesIn` into `lib/prefs.ts` and test it there.

### P0-28

Confirmed on the integrated code: Payments' Refresh calls `useRecord('fees').refresh`, which reads the fee
ledger page only; online orders are `snapshot.feeOrders`, written by a sync. The header shows the ledger's
`fetchedAt` beside the online order count.

It cannot be fixed inside the constraints:

- reading the fee-order pages on Refresh adds ERP requests to an existing action (the brief forbids extra
  automatic requests; this one is user-initiated, but it is new traffic on an existing button);
- the orders would have to be stored somewhere: in the `fees` record (`records` collection and
  `attenly:rec:v1:*` in the browser), which changes a persisted shape, or in the snapshot outside a sync,
  which changes the snapshot contract;
- a full sync on Refresh is ruled out.

Proposed implementation, deferred: a new record set `feeOrders` (`lib/erp/records.ts`), read only when the
person presses Refresh on Payments, with the same rate limits as other records; the server writes its result
into the latest snapshot's `feeOrders` with the same `isGridAnswer`/later-page checks as the sync, and keeps
the stored list on any failure. The ledger and the online orders stay separate measures (a ledger row's Paid
includes concessions and offline payments; the online total counts only successful online orders).

Payments, verified with synthetic data (calculations reviewer, `lib/fee-orders.ts`, `parseFeeOrderPages`,
`FeeLedger`): two pages with an order on both: counted once; success/SUCCESS/Success paid, fail/Aborted/pending
excluded, empty status "Unknown" and excluded; a paid order without a receipt link still counts (button reads
"No receipt"); the same list twice: same total; ledger figures shown as the ERP prints them (no sums across
partial payments); a blank or "-" balance reads "Balance unknown", 0 reads "Settled". Stale fallback: the
browser upgrade check fails the fee-order read and CGPA together on the integrated build and finds the stored
orders kept.

## Authentication and data compatibility

### Server state (P5 harness, `scripts/quality/upgrade-check.sh`)

Each side runs its own code with synthetic secrets: passwords sealed with a current and a rotated key, a
local sign-in token, a sealed ERP session, widget and calendar links, a NextAuth session JWT, two ERP
accounts under one Google user and the same account under another, preferences, per-term snapshots.

| Direction | Result |
|---|---|
| `main` (`f31492c`) state read by the integration (upgrade) | compatible |
| integration state read by `main` (rollback) | compatible |
| `tests/quality/upgrade.test.ts` (fixture made by `f31492c`): failed sync writes nothing; partial failure keeps CGPA and fees; other Google user and preferences byte-identical | pass |

### Browser state (new: `tests/quality/upgrade/browser.mjs`)

P5's harness does not cover browser storage. The new check runs two production builds in turn against one
disposable MongoDB, the mock ERP behind a counting proxy and one set of secrets. `main` makes the state through
the UI: two Google users (one ERP account under both, a second account with a nickname, a semester pick, a
holiday, target 75 %, one decimal, light theme, Forecast marks) and a sign-in without Google.

Result (`main` `f31492c` ↔ integration `46c221e`'s code), every step passed:

| Step | Upgrade (integration reads main's state) | Rollback (main reads the integration's state) |
|---|---|---|
| nobody signed out; both accounts, nickname, picked semester, holiday, settings, theme, Forecast marks, local sign-in shown | pass | pass |
| this browser's storage (`attenly:settings:v2`, `attenly:theme`, `attenly-active-account`, `attenly:forecast:*`, `attenly:local:v1`) unchanged by loading | pass | pass |
| loading wrote nothing to the database (every document compared as extended JSON) | pass | pass |
| Sync now with the stored Google login and the stored sealed local login | synced, synced | synced, synced |
| only the syncing user's documents changed; the other Google user's byte-identical | pass | pass |
| every dataset failing (`erp_unreachable`): attendance, timetable, CGPA, fee orders, History kept | pass | — |
| CGPA and fees failing: both kept, attendance read | pass | — |
| switching accounts while a slow sync of the first is out: its answer not shown for the second | pass | pass |
| Sync now offline: message, data kept; back online: synced | pass | pass |
| three quick reloads | pass | pass |
| a session cookie that no longer verifies: gate shown, no course data | pass | pass |
| ERP requests of the same scripted Sync now | 9 (Google), 10 (local) | 9, 10, identical sequences |

Covered elsewhere: concurrent local sign-in answers (`audit-p0-local`: an old answer never overwrites a newer
session), older sync/load answers (`olderSnapshot` tests), the account-wide fallback (`audit-p0-sync`).
Several Google users on one ERP account and one Google user with several ERP accounts are in both harnesses.

Not changed by any branch (auth reviewer, `git diff f31492c` over `lib/auth*`, `lib/owner.ts`, `lib/site.ts`,
`lib/api.ts`, seals, `lib/db/password-seal.ts`, `lib/db/erp-session.ts`, `app/api/auth`, `next.config.ts`,
`vercel.json`): sign-in, cookie names, JWT, key derivation, `SESSION_SECRET` / `SESSION_SECRET_PREVIOUS`.
Widget tokens: new tokens carry `exactPct`/`pctDecimals`; `main` verifies the raw body and ignores the fields.

### Database

No collection, field, index, query, upsert filter or document shape changed (DB reviewer: indexes `{_id}`
and `{googleId:1, universityId:1, syncedAt:-1}`; database `skipwise`). Its differential run of `main`'s and
the integration's `saveFullSnapshot` on the same seeds (9 scenarios) gave byte-identical documents in 7, the
intended P0-20 difference in 1 (switching back to an older term keeps the newer account-wide CGPA and fees),
and a BSON field-order-only difference in 1 (all values equal). A document written by the integration reads
the same through `main`'s `toClientSnapshot`. No migration is introduced.

## Visual regression

Tools: P5's deterministic harness (`tests/quality/visual`, committed fixture, fixed clock, reduced motion) and
P3/P4's (`tests/perf/visual.mjs`, API recorded once from `main`'s mock stack and replayed). No masks,
thresholds or baselines were changed; comparison is exact.

| Comparison | Result |
|---|---|
| P5 full matrix (7 viewports × dark/light/OLED × 17 routes + gate + calculator state = 399), `main` ×2, integration ×2 | 399 of 399 identical in every pairing (main-main, int-int, main-int) |
| P5 smoke at the root (`--base-path ''`), `main` root build vs integration root build | 32 of 32 identical, no page errors |
| P3/P4 pages (399, HAR replay), `main` vs integration | 396 identical; 3 desktop Timetable differ (below) |
| P3/P4 interactive states (72), `main` ×6 runs, integration ×6 runs (four variable states re-shot) | 68 of 72 integration shots equal some `main` run; the 4 others below |

Classification of every difference:

| Shot | Difference | Class | Evidence |
|---|---|---|---|
| Timetable desktop pages (light 1920×1080, OLED 1366×768, OLED 1440×900) | rows inside the week grid | BASELINE_VARIABILITY | Investigated, not assumed: 32 loads per build with FillWindow's inline `min-height` removed gave identical DOM hashes on both builds in all 9 theme × width combinations; the `min-height` itself takes the same values on both (e.g. 884, 888.654, 889.957, 890 px at 1440×900; readings taken mid entrance animation) at similar frequencies |
| `timetable-next-day` light desktop | grid region | BASELINE_VARIABILITY | the same FillWindow height; `main` itself gives 2 different images over 6 runs |
| `course-planner` dark desktop, light phone | 80-82 px in 12×10 spots | BASELINE_VARIABILITY | the spots (786,126 and 1306,833 desktop; 322,126 phone) are exactly the regions that differ between `main` runs |
| `account-switch` dark phone | 16 px in the top bar (284,11-321,44) | BASELINE_VARIABILITY | the other themes of this state differ between `main` runs in the same spot |
| everything else | none | IDENTICAL | |

No REGRESSION and no INTENDED_DATA_CORRECTION appeared: P0's corrected values need data the fixtures don't hold
(lunch-split blocks, zero-padded registers, unknown balances, Sunday teaching). The P3/P4 replay uses `main`'s
recorded API answers, so server-side corrections (P0-19, P0-20) can't show there by design.

Stylesheet: after every merge the compiled CSS differs from `main`'s only by the rules P1 removes
(`.hair-b`, the `.btn-mark`/`.btn-line` aliases, `.print-sheet .no-print`, three hover utilities from
`dayToneClass`): 22 declarations, compared declaration by declaration. Root and subpath stylesheets are
byte-identical. Documentation still feeds Tailwind; see Known limitations.

Icons: `node scripts/gen-icons.mjs` regenerates `components/icons.tsx` byte-identically (twice); 58 icons; only
regular, bold and fill are used; no direct `@phosphor-icons/react` import remains; `tests/icons.test.ts`
checks each icon's SVG against Phosphor's own.

## Performance

Same machine, production builds, same replayed data. Distributions, not single numbers.

Initial JS per page, gzip (`tests/quality/bundle-size.mjs`), `main` → integration (`46c221e` build):

| Page | Chunks | KiB |
|---|---|---|
| `/` | 13 → 10 | 253.7 → 240.9 (−12.8) |
| `/timetable` | 13 → 10 | 253.4 → 240.7 (−12.7) |
| `/forecast` | 14 → 11 | 258.9 → 248.0 (−10.9) |
| `/settings` | 13 → 10 | 252.3 → 241.8 (−10.5) |
| `/cgpa` | 13 → 11 | 251.2 → 243.6 (−7.6) |
| other pages | 11-13 → 9-10 | −5.5 to −10.8 |
| `/sync` | 6 → 6 | 166.0 → 166.0 |

Against the P3/P4 tip alone, P0's fixes add 0.7-2.5 KiB per page (most on `/cgpa`). CSS 16.6 → 16.5 KiB.
One copy each of React 19.2.8, Next 16.3.8 and Phosphor 2.1.10 (`npm ls`).

Component renders per scripted interaction (`tests/perf/renders.mjs`, profiling builds of `main`, the P3/P4
tip and the integration, two runs each). The integration equals the P3/P4 tip in all 17 scenarios:

| Scenario | `main` | P3/P4 | integration |
|---|---|---|---|
| Sync now on Attendance, no new data | 406 | 30 | 30 |
| Sync now on Attendance, new snapshot | 404 | 216 | 216 |
| Sync now on Timetable, no new data | 332 | 30 | 30 |
| Sync now on Forecast, no new data | 464 | 30 | 30 |
| Sync now on Forecast, new snapshot | 462 | 247 | 247 |
| boot, nothing cached / cached | 424 / 450 | 424 / 450 | 424 / 450 |
| switch account | 504, 504 | 513, 513 | 393, 513 |

Switch account varies with when the network answer lands (P3/P4 measured 504-624 on one build). The sync
pill still re-renders on every sync-state change (the 30 renders), and the e2e sync-pill tests pass. All 17
scenarios made identical `/api` request lists on all six runs (2 on a first boot, 1 cached, 1 per Sync now,
3 on an account switch, none otherwise).

Load timing (`tests/perf/timing.mjs --pair`, 15 alternating runs each, 390×844, 4× CPU), first course card:

| | `main` (sorted) | integration (sorted) | median difference, bootstrap 95 % CI |
|---|---|---|---|
| cached dashboard | 284 … 376, median 339 ms | 293 … 408, median 344 ms | +5 ms (−39 … +55): no measurable difference |
| first visit | 650 … 843, median 782 ms | 638 … 832, median 736 ms | −46 ms (−107 … +32): no measurable difference |

CLS 0.007 on both in every timing run.

Lighthouse 12.8.2 (installed outside the project, mobile preset, median of 3): scores within run-to-run spread
on all six pages (`main` 91/95/92/83/91/94, integration 92/92/92/86/93/95 for `/`, `/timetable`, `/forecast`,
`/cgpa`, `/settings`, `/privacy`); accessibility 100 everywhere; transfer 31-42 KiB less and 6-8 fewer
requests per page, all script chunks. No improvement in score is claimed.

`/payments` layout shift (P5 runtime harness, 30 loads per build): 0.476 in 4 of 30 loads on `main` and 2 of
30 on the integration (otherwise 0.007). The shift is the fee ledger section moving when its record arrives;
it exists on `main` (see Known limitations).

ERP requests: identical sequences for the same Sync now on both builds (browser upgrade check), and no new
client `/api` endpoint (sync reviewer: the set of `/api/*` strings in client code is identical; timers,
freshness and cross-tab claim unchanged).

## Independent review

Six read-only reviewers worked on a pinned checkout of `86eafcf`. Findings, validated:

| Area | Result |
|---|---|
| Authentication and sessions | no blocker or major; one minor P0-21 issue (a tab kept "Syncing…" after another tab re-signed in the same ID) confirmed by reading and fixed in `46c221e` |
| Database and rollback | no integration-induced defect; differential run above |
| ERP sync and concurrency | port of P0 into the split store matches `9681d0d` hunk by hunk; no new automatic ERP request; render isolation intact |
| Calculations and payments | all 36 P0 IDs at their new locations; payments checks above |
| Frontend and visuals | no regression; the repair and add-account sheets of Settings now sit after the accounts section instead of at the end of the page (closed: no DOM; open: top-layer dialog), so P3/P4's "same DOM order" holds only while closed |
| Tests and CI | no test lost, renamed, skipped or weakened: 343 test titles in the integration = union of all branches + 2 new; the format gate fails on the integration PR (below) |

Pre-existing or branch-originated items, not changed (none introduced by the integration):

- `lib/erp/parsers.ts` fee-order amount `Number(text.replace(/[^0-9.]/g, ''))`: "Rs. 1,000" reads 0.1. Same on
  `main`; whether the ERP prints such a prefix in that column is unverified.
- Fee orders are deduplicated by order number alone (`main` too); one order printed on several rows would
  lose rows.
- `lib/gpa-display.ts` replaces the calculated CGPA/SGPA with fixed figures for the account named in
  `ATTENLY_SGPA_OVERRIDE_ACCOUNT` (`main` too). Worth a human look.
- P0-22: when a sync fails after the re-read under the lock, the answer carries the pre-lock snapshot (display
  only, nothing written). P0-22's guard compares server `syncedAt` values; servers with skewed clocks could keep
  a newer pull out until the next sync (no data lost). After an older copy is rejected the account's
  `lastSyncAt` still takes the rejected copy's time.
- The account-switch and term-switch guards cover the same term only (`main` too): a load answered before a
  semester switch's sync was saved can show the old term until the next load.
- P3/P4: a successful cloud sync that answers `fresh` still builds new `accounts` and snapshot objects, so
  `useStoreData` screens re-render then.
- `tests/quality/isolation.mjs` mentions a `test:guarded` script that doesn't exist (P5).
- `tests/perf/visual.mjs` and `tests/quality/visual` both default to port 3300.

## Known limitations

- **Format gate (CI `checks` job).** `scripts/quality/format-check.sh origin/main` checks files a change adds.
  30 files that P0, P1/P2 and P3/P4 added are in the repository's pre-formatter style (26 from P3/P4 including
  the generated `components/icons.tsx`, 3 from P0, 1 from P1/P2), so this step fails on a pull request from this
  branch into `main`. Not reformatted: that would rewrite 30 files unrelated to the integration and change the
  generator's output. After this branch lands, those files are no longer "added", and the gate works as P5
  intended. A reviewer can choose to reformat them or accept the one-time failure.
- **Runtime gate (CI `e2e` job).** `quality:runtime` fails when `/payments` CLS > 0.1, which happens
  intermittently on `main` too (above). Not relaxed, and the page's loading was not changed.
- **Tailwind reads documentation.** Any tracked file can add utilities to the production CSS. This report was
  checked to add none; a future edit could. A guard (`@source not` for `docs/` and `tests/`) would change the CSS
  configuration and was not added.
- P0-04 remainder and P0-28: deferred with proposals (above).
- The e2e stack serves only `/attenly`; the root layout is covered by builds, routes, stylesheet and the root
  smoke screenshots, not by e2e flows.
- The visual job in CI compares against the base branch: the first pull request from this branch shows no
  differences in its smoke matrix (measured here), and P0's corrections only where fixtures hold such data.

## Rollback procedure

The integration adds no migration and changes no stored shape, cookie, token, seal or key, so a rollback is a
redeploy of the previous build:

1. Redeploy the last `main` build on both Vercel projects (yoshik.xyz/attenly and attenly-kl), keeping the
   same `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `SESSION_SECRET` and `SESSION_SECRET_PREVIOUS`.
2. Nothing to undo in MongoDB: documents written by the integration read the same through `main`'s code
   (server harness and DB reviewer), and the browser rollback check shows `main` reading every account,
   setting and sealed login the integration left behind.
3. Expected differences after rolling back: P0's corrected figures return to `main`'s; widget links copied
   on the integration keep verifying and show rounded figures (`main` ignores `exactPct`); Clear this device
   no longer removes the Feedback answer.

Check a rollback before relying on it: `npm run quality:upgrade <base>` and
`npm run quality:upgrade:browser -- --base <old checkout> --head <new checkout>` (both builds made with
`NEXTAUTH_URL=http://localhost:3200/attenly/api/auth`).

## Commands

```
npm ci && npm ls --all
npm run typecheck && npm run lint && npm run quality:deadcode
npm run quality:format origin/main
NODE_OPTIONS=--import\ ./tests/quality/isolation.mjs npm test
npm run test:quality
npm run quality:upgrade origin/main
NEXTAUTH_URL=http://localhost:3200/api/auth npm run build            # root
NEXTAUTH_URL=http://localhost:3200/attenly/api/auth npm run build    # subpath
npm run quality:bundle
E2E_PROD=1 npm run test:e2e && npm run quality:runtime
npm run test:e2e                                                      # dev server
npm run quality:upgrade:browser -- --base <main checkout> --head .
node tests/quality/visual/visual.mjs shoot --matrix full --cwd <checkout> --out <dir> --port 3330
node tests/quality/visual/visual.mjs compare <base> <head> --diff <dir>
node tests/perf/visual.mjs record|shoot|compare …; node tests/perf/renders.mjs …; node tests/perf/timing.mjs --pair …
node scripts/gen-icons.mjs && git diff --exit-code components/icons.tsx
git diff --check origin/main...HEAD
```

with `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/opt/pw-browsers/chromium_headless_shell` where Playwright's own
browser isn't installed.

## Final verification

Run on `2464506a6c4841529065ac0a60ae7c0b2eca855c`, a fresh `git clone` of `integration/quality` from GitHub
(18 Dec 2026, 13:04-13:35 UTC), against a fresh worktree of `main` at `69871fb` as the baseline, sequentially,
nothing else running. The commit that adds this section changes only this file (no code, and the compiled
stylesheet was checked unchanged).

| Check | `main` `69871fb` | integration `2464506` |
|---|---|---|
| `npm ci` from the lockfile, `npm ls --all` | | exit 0, exit 0 |
| `npm run typecheck` / `npm run lint` | | exit 0 / exit 0, no warnings |
| `npm run quality:deadcode` (Knip) | | exit 0 (warnings only: 3 unused exports, 3 unused types, 1 duplicate export, all listed above or kept on purpose) |
| `npm run quality:format origin/main` | | exit 1: the 30 pre-formatter files (Known limitations) |
| `npm test` (under the isolation guard for the integration) | 255: 254 pass, 1 skipped | 339: 338 pass, 0 fail, 1 skipped (the same `.local` test) |
| `npm run test:quality` | | 4/4 |
| `npm run quality:upgrade origin/main` and `f31492c` (upgrade and rollback, each side its own code) | | compatible, compatible |
| build root (`http://localhost:3200/api/auth`) | exit 0, 49 routes | exit 0, the same 49 routes |
| build subpath (`http://localhost:3200/attenly/api/auth`) | exit 0, 49 routes | exit 0, the same 49 routes |
| stylesheet vs `main` | | only P1's removals (22 declarations), root = subpath byte for byte |
| `npm run quality:bundle` | | within the (tightened) budgets; `/` 240.9, `/forecast` 248.0, `/timetable` 240.7, `/cgpa` 243.6, `/settings` 241.8, `/privacy` 225.2 KiB (`main`: 253.7, 258.9, 253.4, 251.2, 252.3, 230.7) |
| `E2E_PROD=1 npm run test:e2e` | 57/59 (the two heading-locator failures from `69871fb`) | 59/59 |
| `npm run test:e2e` (dev server) | | 59/59 |
| `npm run quality:runtime` | | exit 0 (`/payments` CLS 0.007 this run; intermittent, see above) |
| visual, P5 full matrix (399) | | 399 of 399 identical to `main` |
| visual, P5 smoke at the root (32) | | 32 of 32 identical to `main`'s root build, no page errors |
| browser upgrade and rollback (`main` ↔ integration) | | every step passed; same ERP requests (9 Google, 10 local) |
| `node scripts/gen-icons.mjs` | | output identical to the committed file |
| `git diff --check origin/main...HEAD` | | clean |
| `.github/workflows/*.yml` | | parse (PyYAML); not run on GitHub Actions |
| working tree after the run | | only `next-env.d.ts`, which `next dev` rewrites (as on `main`); not committed |

Tests by exact name: every source tip's own suite was run (`fix/audit-p0` 291: 290 + 1 skipped,
`refactor/duet-p1-p2` 276: 275 + 1, `refactor/opus-p3-p4` 280: 279 + 1, `refactor/codex-p5` 255: 254 + 1 and its
`test:quality`, `main` 255: 254 + 1). Their executed test names form a union of 341; the final run executes all
341 plus the two added here (343), none missing, one skip. On its own unmodified tip, `refactor/codex-p5`'s
`test:quality` now fails 2 of 4 (the fixture clock above), which confirms that defect came with P5.

Earlier runs of this matrix, kept for the record: on `b5ec6ef`, prod e2e 57/59 and dev e2e 56/59 (the heading
locators and the preference-save race); on `7e49c6f`, `test:quality` 2/4 (the fixture clock). Each was traced,
fixed and the whole matrix run again; only the run above counts for the final commit.

Ancestry: `f31492c`, `38f8528`, `4937643`, `9681d0d`, `e4810a7` and `69871fb` are ancestors of `2464506`.

## Resume instructions

1. `git fetch origin integration/quality main fix/audit-p0 refactor/duet-p1-p2 refactor/opus-p3-p4 refactor/codex-p5`
2. `git checkout -B integration/quality origin/integration/quality`; confirm the pinned SHAs above.
3. If `main` moved again, merge it with `--no-ff` and repeat the matrix under Commands.
