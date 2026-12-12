<p align="center">
  <img src="public/icon-192.png" width="96" alt="Attenly icon">
</p>

<h1 align="center">Attenly</h1>

<p align="center">
  <img alt="Web and Android" src="https://img.shields.io/badge/platform-web%20%7C%20Android-f5f5f7?style=for-the-badge&labelColor=1c1c1e">
  <img alt="For KL University" src="https://img.shields.io/badge/for-KL%20University-f5f5f7?style=for-the-badge&labelColor=1c1c1e">
  <img alt="Syncs every 10 minutes" src="https://img.shields.io/badge/sync-every%2010%20min-f5f5f7?style=for-the-badge&labelColor=1c1c1e">
</p>

<p align="center">
  <a href="https://attenly-kl.vercel.app"><b>Open Attenly</b></a>
  &nbsp;·&nbsp;
  <a href="#get-started">Get started</a>
  &nbsp;·&nbsp;
  <a href="#features">Features</a>
  &nbsp;·&nbsp;
  <a href="#faq">FAQ</a>
  &nbsp;·&nbsp;
  <a href="#run-locally">Run locally</a>
</p>

**Attenly is your KL University attendance without the ERP.** It signs into `newerp.kluniversity.in` for you, keeps attendance, timetable and CGPA synced, and shows how many classes of each type you can still skip before 85%, or how many you must attend to get back above it.

The ERP's login captcha is read by a model that runs inside the app, so you never type it.

> Unofficial student project, not affiliated with KL University.

<table>
  <tr><td><b>Where</b></td><td>On the web at <a href="https://attenly-kl.vercel.app">attenly-kl.vercel.app</a> and <a href="https://yoshik.xyz/attenly">yoshik.xyz/attenly</a> (the same app), plus an Android build, <code>attenly.apk</code>, on the <a href="https://github.com/yoshik08/attenly/releases/tag/android-latest">android-latest release</a></td></tr>
  <tr><td><b>Price</b></td><td>Free. No ads</td></tr>
  <tr><td><b>Needs</b></td><td>A Google account to sign in, and your KL ERP University ID and password</td></tr>
  <tr><td><b>Sync</b></td><td>In the background every 10 minutes, whenever you open the app and the data is older than 3 minutes, or when you press sync. When the ERP is slow (30–45 seconds a page), <b>Force sync</b> waits for it, up to 4.5 minutes, without asking for anything twice</td></tr>
  <tr><td><b>Accounts</b></td><td>Link several ERP accounts to one Google sign-in, each with a nickname you can change in Settings</td></tr>
</table>

## Features

### Attendance you can plan with

Every course shows its attendance, weighted the way the ERP does it (lecture 100, tutorial 100, practical 50, skilling 25) and rounded up like the ERP. 85% is the cruise line and 75% the floor. Each class type tells you how many you can spare or how many you must attend, and every figure comes from the same rounded number the app shows.

### Everything else from the ERP

- **Marks** and **CGPA**
- **Timetable**: on a computer the whole week fits the window at full text size, also as a calendar feed you can subscribe to
- **Class timings** (Settings → Class timings): each period of your ERP timetable with its start and end. The Y25 B.Tech PBL (trimester) batch gets its bell schedule (P1 8:10 to P9 3:50) without asking; anyone else, until they add theirs, sees periods by number, and Up next moves on to the next class as each one's attendance is marked
- **Trimester students** (PBL, course codes ending in "E") are recognised from KL's programme-structure sites ([y25btech.klef.in](https://y25btech.klef.in/), [y26btech.klef.in](https://y26btech.klef.in/)): the branch and trimester (Year 2 · Trimester 2, T05) show under Settings → Semester, and the app moves on to the next trimester's semester by itself
- **Forecast** to the last instruction day, with **Estimate bunk days**: give it a target and it finds the most whole days you can skip and still finish every course at or above it. And an attendance **calculator**. For a trimester student it is estimated from the twelve teaching weeks a trimester has; everyone else is asked to add it
- **Holidays**: days off you add, left out of the forecast, Up next, Plan the day, History and the calendar feed
- **Room changes**: a class moved to another room for a few days, shown on the timetable and in Up next
- **History** of your attendance day by day
- **Dark, light and OLED** themes (Settings → Theme), and Settings → Up next → **Remove up next bar** to take the Up next card off Attendance
- **Circulars**, exam **booklets**, **fee receipts** and **feedback**
- An **iOS Scriptable widget**, fed by a signed link

## Get started

1. **Open** [attenly-kl.vercel.app](https://attenly-kl.vercel.app), or install `attenly.apk` from the [android-latest release](https://github.com/yoshik08/attenly/releases/tag/android-latest). Later Android builds install over it.
2. **Sign in with Google.**
3. **Link your ERP account** with your University ID and password. Add more accounts the same way.
4. **Done.** Attenly syncs straight away and keeps syncing in the background.

## FAQ

**Is this an official KL University app?**
No. It's an unofficial student project, not affiliated with KL University. It reads the same ERP pages you would.

**How is my ERP password stored?**
Encrypted. The server seals it with AES-256-GCM (a key derived from `SESSION_SECRET`, bound to the University ID) before writing it to MongoDB (`skipwise.users`), and opens it only to sign into the ERP for a sync. Anyone with the database alone can't read it.

**Who reads the captcha?**
A CRNN model that runs inside the app (`lib/erp/solve.ts`). A misread captcha is retried with a fresh one, up to three times.

**What happens if I change my ERP password?**
A rejected password pauses that account instead of retrying. Link the account again with your new password to resume syncing.

**What if the ERP is down?**
A failing ERP page keeps your previous data, and the next sync tries again.

**Why does Up next show "Period 3" instead of a time?**
Attenly doesn't know your section's class times. Add them under Settings → Class timings (one row per period on your ERP timetable). Until then, Up next moves on to the next period as each class's attendance is marked on the ERP, and rolls over to the next day at 5 pm.

**How does Attenly know my trimester and last instruction day?**
If your course codes end in "E" (the PBL trimester mode), Attenly matches them against your batch's programme structure on KL's site, which lists the trimester (T01–T12) each course is taught in. The site has no dates, so the last instruction day is an estimate: a trimester teaches for twelve weeks (every course plan runs week 1 to 12), counted from the weeks your registers show classes in. Pick the real day on Forecast whenever you know it.

## Privacy and safety

- Sign-in is Google (NextAuth v4). Your linked ERP accounts belong to your Google user.
- ERP passwords are encrypted (AES-256-GCM) before they reach the database; only the server, which holds `SESSION_SECRET`, can open them for the background sync.
- Unlinking an ERP account deletes its saved password and every synced snapshot of it.
- Attenly only reads from the ERP, with one exception: the feedback screen's force-submit button answers every pending course feedback form with the option you pick (one of the ERP's five, Excellent to Unsatisfactory; Good unless you change it) and posts it, and only when you press it.
- The app's own privacy page is at [/privacy](https://attenly-kl.vercel.app/privacy).

## How it works

- **Sync:** one routine (`lib/sync.ts`) behind the sync button, Force sync, the app's own refresh and the background job. Every ERP request in a sync may wait until the sync's own deadline (`withErpDeadline` in `lib/erp/client.ts`) rather than a fixed few seconds, so a slow ERP is waited for, not cut off and asked again: Sync now answers within 5 seconds, the app's refresh and the background job wait up to 2.5 minutes, and Force sync up to 4.5 (Vercel's 300-second limit). A login doesn't follow the ERP's redirect to its dashboard, and once attendance, timetable, CGPA and fees are in, the course registers (History) get 45 seconds more before they keep their last copy.
- **Background sync:** `.github/workflows/erp-sync.yml` runs every 10 minutes, because Vercel Hobby crons are daily-only. It calls `/attenly/api/cron/sync` and authenticates with a GitHub OIDC token. `CRON_SECRET` is for manual triggers. It syncs three accounts at a time and reuses an ERP login under half an hour old; an older one is renewed, which is how a password changed on the ERP is noticed.
- **Semester picks** (Change on Attendance, Timetable, History and Plan the day, or Settings → Semester) are saved on the account (`accounts[].term`, with `termChangedAt`), so they stay after a reload; Reset beside Change goes back to automatic. A snapshot older than the last pick is never served as fresh.
- **Two deployments:** attenly-kl.vercel.app and yoshik.xyz/attenly are the same app, built twice from `main` by two Vercel projects that share the database, the Google client and the secrets. Only `NEXTAUTH_URL` differs, and it sets where each build is served (`lib/site.ts`): at the root on attenly-kl, under `/attenly` for yoshik.xyz. The background sync calls the yoshik.xyz one only.
- **Sign-in hops:** Google only returns to each project's `NEXTAUTH_URL`, so sign-in started on another host of that deployment (a preview URL, attenly-pi.vercel.app) hops there first.
- **Storage:** ERP accounts live in MongoDB `skipwise.users`, as `erpUid` / `creds` for the primary account and `accounts[].creds` for each extra one. `creds` is the sealed password (`p1.` + base64url of IV, tag and ciphertext). A plaintext `erpPass` left by an older build is sealed on the next write to that user, and the background sync seals any it finds first. `/api/health` reports `passwords: "encrypted"` and a key fingerprint, so both deployments can be checked for the same `SESSION_SECRET`.
- **Holidays and room changes** live on the same user document (`holidays`, `roomChanges`), saved through `PATCH /api/prefs`. Signed in without Google, they stay in the browser.
- **Class timings** are per ERP account (`accounts[].timings`, 24-hour `HH:MM` per period), saved through `PATCH /api/erp/accounts`. A period's time is the saved one, else the one the ERP prints, else the programme's bell schedule (`lib/timings.ts`); with none, it has no time. Every screen and the calendar feed read the timetable with those applied.
- **Programme structures:** `lib/klef.ts` reads `https://y<batch>btech.klef.in/` (public pages, nothing about a student is sent), keeps a cut-down copy (course code → trimester per branch, and the plans' teaching weeks) in MongoDB `skipwise.programs` for a day, and the snapshot of a trimester student carries the match (`program`). Term detection then prefers the term holding the latest trimester's courses over the ERP's even/odd order, and once a trimester's teaching weeks are all behind it every sync looks for the next one. `PROGRAM_SITE_URL` (with `{batch}`) points it elsewhere: the local stack serves a copy from the mock ERP.

## Run locally

Copy `.env.example` to `.env.local`. It documents each variable: Google OAuth, `NEXTAUTH_SECRET` / `NEXTAUTH_URL`, `MONGODB_URI`, `SESSION_SECRET`, `CRON_SECRET` and an optional `ERP_BASE`.

| Command | What it does |
| --- | --- |
| `npm run dev` | Next dev server (needs a real `.env.local`) |
| `npm run stack` | Local stack with no real secrets: in-memory MongoDB, mock ERP (real captcha images), Next dev on :3100 |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm test` | Parsers, records, captcha solver, GPA, maths, insights, sync integration, local mode, calendar, programme-structure and class-timings tests |
| `npm run test:e2e` | Browser tests of every screen (headless Chromium, its own stack; `E2E_PROD=1` after `next build`) |

## Legal

Attenly is an unofficial student project. It isn't affiliated with or endorsed by KL University.
