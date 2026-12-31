<p align="center">
  <a href="https://attenly-kl.vercel.app"><img src="docs/readme/hero.svg" width="100%" alt="Attenly answers one question: can I skip this class? Data Structures, 92%: skippable, miss it and you'd still show 90%. Operating Systems, 85%: go to this one, missing it drops you to 84%"></a>
</p>

<h1 align="center">Attenly</h1>

<p align="center">
  <a href="https://attenly-kl.vercel.app"><b>Open Attenly</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/yoshik08/attenly/releases/tag/android-latest">Android app</a>
  &nbsp;·&nbsp;
  <a href="#what-it-does">What it does</a>
  &nbsp;·&nbsp;
  <a href="#your-password">Your password</a>
  &nbsp;·&nbsp;
  <a href="https://attenly-kl.vercel.app/privacy">Privacy</a>
</p>

**KL University attendance without opening the ERP.** You link your ERP account once. Attenly logs into newerp.kluniversity.in for you, keeps attendance, timetable and CGPA up to date, and tells you how many classes of each type you can still skip, or how many you need to attend to get back above your target.

Use it at [attenly-kl.vercel.app](https://attenly-kl.vercel.app) (also [yoshik.xyz/attenly](https://yoshik.xyz/attenly)). There's an Android build too: `attenly.apk` on the [android-latest release](https://github.com/yoshik08/attenly/releases/tag/android-latest).

It's a student project and has nothing to do with KL University officially.

## What it does

<p align="center">
  <img src="docs/readme/screens.svg" width="100%" alt="Attenly's screens with example data: Attendance with the next class and whether it can be skipped, Timetable, Plan the day, Forecast">
</p>

- Attendance per course: the same percentage the ERP gives each course (lecture 100, tutorial 100, practical 50, skilling 25, rounded up), checked course by course against the ERP's own figures.
- How many lectures, tutorials, practicals or skilling sessions you can miss before dropping under your target (85% by default, or any number you set, per course if you want).
- Up next: your next class and whether you can skip it.
- Timetable, also as a calendar feed for Apple or Google Calendar.
- Plan the day, Forecast up to the last instruction day, and Estimate bunk days: give it a target and it picks the days you can take off. On Forecast, right-click a day (press and hold on a phone) to mark its classes present or absent one by one.
- Hover (or tap) a teacher's name to see their photo from KL's staff pages, when the name fits one person there. Hover a course code for your section and the course's credits.
- History of every class, holidays, room changes and class timings.
- Marks, answer booklets, courses, CGPA, fee payments, circulars and your profile.
- CGPA as the ERP has it: each course's internal, external and total marks (from its View page on My CGPA, every field a tap away), and the ERP's own credit totals, CGPA and the courses it hasn't declared yet.
- Estimate CGPA: takes the internals already on the ERP and each course's handout (Courses › Handouts) for its credits and evaluation plan, then gives you a bar for every mark that isn't in yet (end exam, project, …) and shows the SGPA and CGPA they'd come to. Only courses without a declared result are estimated, earlier terms' undeclared ones included.
- Exact percentages (Settings): the ERP's whole number, or one or two decimals, cut and never rounded.
- Feedback: fills every pending feedback form with the answer you pick.
- Dark, light and OLED themes (a light/dark switch at the top right), and an iOS widget through Scriptable (temporarily unavailable).

<p align="center">
  <img src="docs/readme/captcha.svg" width="100%" alt="You never type the captcha: a small model on the server reads it, letter by letter">
</p>

The login captcha is read by a small model that runs on the server, so you never type it.

## Sync

Attenly syncs an account when you add it, and once each time you open the site if your data is more than 3 minutes old. On Render, an open tab also syncs every 3 minutes, and everyone signed in is synced every hour during the day. On Vercel neither runs. **Sync now** answers within 5 seconds. When the ERP is slow (30 to 45 seconds a page isn't unusual), **Force sync** waits for it for up to 4.5 minutes instead of giving up.

If a page fails, the last good copy stays. If the ERP rejects your password, syncing pauses until you enter the new one.

## Your password

Passwords are encrypted with AES-256-GCM before they go into the database, using a key only the server has. Unlinking an account deletes the password and everything synced for it. Attenly only reads from the ERP, except for the Feedback button, which submits forms when you press it.

There's a [privacy page](https://attenly-kl.vercel.app/privacy) in the app as well.

## Running it locally

You need Node.js 22, the version the checks on GitHub use. Copy `.env.example` to `.env.local` and fill it in (Google OAuth, `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `MONGODB_URI`, `SESSION_SECRET`, `CRON_SECRET`, optionally `ERP_BASE`).

```bash
npm install
npm run dev
```

`npm run stack` starts everything without real secrets: an in-memory MongoDB, a mock ERP that serves real captcha images, and the app on port 3100.

Checks:

```bash
npm run typecheck
npm run lint
npm run quality:deadcode
npm test
npm run test:quality
npm run test:e2e
```

`npm test` covers the parsers, maths, captcha reader and a full sync against the mock ERP. `npm run test:e2e` drives every screen in headless Chromium on its own stack.

`npm run quality:deadcode` finds unused files and dependencies, and `npm run test:quality` checks that tests stay off the network and that upgrades keep working. GitHub runs these on every pull request and every push to `main` (`.github/workflows/quality.yml`).

## Notes for maintainers

- **Deploys.** attenly-kl.vercel.app and yoshik.xyz/attenly are two Vercel projects built from `main`. They share the database, Google client and secrets; only `NEXTAUTH_URL` differs, and it decides the base path (`lib/site.ts`).
- **Render.** The free host that runs the hourly sync and the 3-minute sync in open tabs (`render.yaml`, `lib/schedule.ts`). Vercel's 4 free CPU-hours a month ran out with both on, so they are off there. To set it up:
  1. On render.com, sign in with GitHub and add no payment method: past a free limit the site then stops until next month instead of charging.
  2. New > Blueprint, pick this repository, and paste the values it asks for from Vercel's environment variables. `SESSION_SECRET` has to match, or saved ERP passwords don't open.
  3. In the Google Cloud console, add `https://<service>.onrender.com/api/auth/callback/google` to the sign-in client's redirect addresses.
  4. If the service's address isn't `attenly-kl.onrender.com`, put the right one in `workers/cron/wrangler.jsonc`. Then, in that folder: `npx wrangler@4 login`, `npx wrangler@4 secret put CRON_SECRET` (the same value as on Render) and `npx wrangler@4 deploy`.
- **Render's free limits.** 0.1 CPU, 512 MB of memory, 750 hours and 5 GB of outgoing data a month. After 15 minutes without a visit it sleeps, and the next visit waits about a minute. At that size, measured on the mock ERP, a sync takes 1 to 3 seconds and memory peaks near 220 MB.
- **Background sync.** The Cloudflare Worker in `workers/cron` calls `/api/cron/sync` on Render every hour from 06:30 to 22:30 in India, and tries once more if the service was still waking. Calls made with `CRON_SECRET` are answered without syncing unless `HOURLY_SYNC` is `on`: leave it unset on Vercel. The iPhone widget is still paused (`lib/paused.ts`).
  - **On GitHub Actions: off.** `.github/workflows/erp-sync.yml` is disabled in the repository's Actions tab: GitHub started its runs late or not at all. It would need `MONGODB_URI` and `SESSION_SECRET` as Actions secrets, which together open every saved ERP password.
  - **Signed-in people only.** `signedInUntil` on the user (`lib/db/sign-ins.ts`) is when their newest sign-in ends, saved when the app is opened and cleared on sign-out. Users from before it existed get 30 days from the first run. The widget and the calendar feed work without a sign-in, but show the last sync once it ends.
- **Sync code.** `lib/sync.ts` is the one routine behind every kind of sync. ERP requests wait until the sync's own deadline (`withErpDeadline` in `lib/erp/client.ts`) instead of a fixed timeout.
- **Storage.** MongoDB database `skipwise`: `users` (accounts, sealed passwords in `creds`, picked semester, timings, holidays, room changes), `snapshots`, `erpSessions`, `programs`, `courseCredits` (each course's credits from the batch sites, one document per course code; they don't expire), `staffPhotos` (teachers' names and photo addresses from KL's public staff pages, read again weekly), `locks`. `/api/health` reports a key fingerprint so both deployments can be checked for the same `SESSION_SECRET`, and the backend sync workflow fails if they differ. To change or unify the secret without anyone re-entering a password, put the old value in `SESSION_SECRET_PREVIOUS` (comma-separated). A deployment that can't open a saved password never pauses the account for the others: it only asks for the password on its own screen, and keeps the other site's copy.
- **Trimester (PBL) students.** Course codes ending in "E" are matched against the batch's programme site (`y25btech.klef.in`, `y26btech.klef.in`) in `lib/klef.ts`, which tells Attenly the trimester and estimates the last instruction day from twelve teaching weeks. The same sites give each course's credits: the ERP's grade list prints a failed course with 0 credits, and its CGPA still counts them (checked against the ERP's own totals above that list, `lib/gpa.ts`).

## License

This repository is closed source — see [LICENSE](LICENSE). This README is the exception: it may be freely read, copied, shared, and quoted.
