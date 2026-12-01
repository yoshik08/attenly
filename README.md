# Attenly

Your KL University attendance without the ERP. Attenly signs into `newerp.kluniversity.in` for you (the captcha is
read by a CRNN model that runs inside the app, `lib/erp/solve.ts`, so there is no separate service to host), keeps attendance, timetable and CGPA synced, and shows how many classes of each type you can
still skip before 85% (or must attend to get back above it).

> Unofficial student project, not affiliated with KL University.

Live at [attenly-kl.vercel.app](https://attenly-kl.vercel.app) and [yoshik.xyz/attenly](https://yoshik.xyz/attenly): the same
app, built twice from `main` by two Vercel projects that share the database, the Google client and the secrets.
Only `NEXTAUTH_URL` differs, and it sets where each build is served (`lib/site.ts`): at the root on attenly-kl,
under `/attenly` for yoshik.xyz. The backend sync (GitHub Actions) calls the yoshik.xyz one only.

Beyond attendance there are screens for marks, CGPA, the timetable (also as a subscribable calendar feed), a forecast to the last instruction day, an attendance calculator, day-by-day history, circulars, exam booklets, fee receipts and feedback. A signed link feeds an iOS Scriptable widget.

## How it works

- **Sign-in:** Google (NextAuth v4). Google only returns to each project's `NEXTAUTH_URL`, so sign-in started on
  another host of that deployment (a preview URL, attenly-pi.vercel.app) hops there first.
- **ERP accounts:** linked once per Google user (several allowed). University ID and password are stored as typed —
  `erpUid` / `erpPass` for the primary account and `accounts[].erpPass` for each — in MongoDB `skipwise.users`.
- **Sync:** one routine (`lib/sync.ts`) behind the sync button, the app's own refresh (whenever the cloud copy is older
  than ~5.5 minutes and the app is open) and the GitHub Actions job. A rejected password pauses that account instead of
  retrying; a misread captcha is retried with a fresh one (up to three); a failing ERP page keeps the previous data.
- **Maths:** weighted LTPS (lecture 100, tutorial 100, practical 50, skilling 25), rounded up like the ERP; 85% cruise
  line, 75% floor. Every "spare" or "attend N" figure is derived from the same rounded number the app shows.
- **Background sync:** `.github/workflows/erp-sync.yml` runs every 10 minutes, because Vercel Hobby crons are daily-only. It
  calls `/attenly/api/cron/sync` and authenticates with a GitHub OIDC token. `CRON_SECRET` is for manual triggers.

## Env

Copy `.env.example` to `.env.local`. It documents each variable: Google OAuth, `NEXTAUTH_SECRET` / `NEXTAUTH_URL`,
`MONGODB_URI`, `SESSION_SECRET`, `CRON_SECRET` and an optional `ERP_BASE`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Next dev server (needs a real `.env.local`) |
| `npm run stack` | Local stack with no real secrets: in-memory MongoDB, mock ERP (real captcha images), Next dev on :3100 |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm test` | Parsers, records, captcha solver, GPA, maths, insights, sync integration, local mode and calendar tests |
| `npm run test:e2e` | Browser tests of every screen (headless Chromium, its own stack; `E2E_PROD=1` after `next build`) |
