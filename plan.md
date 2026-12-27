# Plan: background sync every 10 minutes from a Cloudflare Worker

> **Built** in `workers/cron` (see README, *Background sync*). Four things differ from the plan below: it runs every 15 minutes in the daytime, to stay inside Vercel Hobby's 4 CPU-hours a month; it calls attenly-kl directly, because the yoshik.xyz rewrite gives up after 120 seconds; it has no public URL, so it needs no `fetch` handler; and the GitHub job runs every 6 hours, not hourly.

## Why

The background sync (`POST /attenly/api/cron/sync`) is started by `.github/workflows/erp-sync.yml` on `*/10 * * * *`. GitHub doesn't promise that timing:

- Scheduled workflow runs can be delayed when GitHub is under high load, and if the load is high enough, queued runs can be dropped. The start of every hour is one of the busiest times. A dropped run doesn't fail; it just never happens. (This is what secondary sources quote from GitHub's `schedule` docs; I didn't read the docs page itself.)
- GitHub's own status page has recorded incidents of delayed scheduled runs, for example one where about 23% of workflow runs were affected, with an average delay of 11 minutes.
- Users report much worse in community threads (one reports runs "consistently delayed 8-14 hours"). That's one person's experience, not documented behaviour.
- GitHub turns off scheduled workflows in a repository with no activity for 60 days. *(From memory, not checked this session.)*

The result is attendance that's sometimes 20–60 minutes old even though the app says it syncs every 10 minutes.

A Cloudflare Worker with a Cron Trigger runs on Cloudflare's scheduler, which isn't tied to a shared CI queue, and it costs nothing on the Free plan for one trigger.

## What changes

```
Cloudflare Worker "attenly-cron" (cron: */10 * * * *)
   └─ POST https://yoshik.xyz/attenly/api/cron/sync
        Authorization: Bearer <CRON_SECRET>      ← already accepted by the route
        (waits for the answer, logs the counts)
```

Nothing in the sync itself changes. `app/api/cron/sync/route.ts` already:

- accepts `CRON_SECRET` as well as the GitHub OIDC token,
- starts no new syncs after 230 s and stops waiting on the ERP at 285 s, inside Vercel's `maxDuration = 300`,
- holds a per-account lock (`lib/db/locks`), so two runs that overlap don't sync the same account twice,
- masks account ids in its response.

## Steps

1. **Worker** in a new folder, `workers/cron/`, kept out of the Next.js build:
   - `wrangler.toml` with `name = "attenly-cron"`, `main = "src/index.ts"`, `compatibility_date`, and `[triggers] crons = ["*/10 * * * *"]`.
   - `src/index.ts`: a `scheduled(event, env, ctx)` handler that calls `ctx.waitUntil(run(env))`. `run` POSTs to `env.SYNC_URL` with `Authorization: Bearer ${env.CRON_SECRET}`, uses an `AbortSignal.timeout(295_000)`, and logs the HTTP status and the response's counts (no account ids).
   - A `fetch` handler that returns 404, so the Worker's public URL does nothing.
   - `SYNC_URL` set as a `[vars]` entry (`https://yoshik.xyz/attenly/api/cron/sync`); `CRON_SECRET` set with `wrangler secret put CRON_SECRET`, never committed.
2. **Secret.** Generate a long random `CRON_SECRET` (`openssl rand -base64 48`). Set the same value in both Vercel projects (attenly-kl and yoshik.xyz/attenly), redeploy, then put it in the Worker.
3. **Deploy.** Run `npx wrangler deploy` from `workers/cron/`, either from a laptop or from a `workers-deploy.yml` workflow that runs only on pushes touching `workers/**`, using a `CLOUDFLARE_API_TOKEN` repository secret scoped to *Workers Scripts: Edit*.
4. **Check it.** Use `wrangler tail` or the dashboard's Cron Events / logs for a few runs: a 200 every 10 minutes. Compare `lastSyncAt` on a few accounts in `users` to confirm none goes stale for more than about 10 minutes.
5. **Hand over from GitHub.** Once the Worker has run cleanly for a day:
   - change `erp-sync.yml`'s schedule to a safety net (`17 * * * *`, hourly, off the top of the hour). The lock and the route's "older than three minutes" check make an extra run harmless.
   - keep the "both deployments use the same password key" check in that workflow, since it has nothing to do with timing.
6. **Docs.** Update README's *Background sync* note: the Worker is the 10-minute trigger, and GitHub Actions runs hourly as a fallback.

## Limits to confirm before building

I couldn't open developers.cloudflare.com from this session, so these come from search results and need checking on the [Workers limits page](https://developers.cloudflare.com/workers/platform/limits/) and the [Cron Triggers page](https://developers.cloudflare.com/workers/configuration/cron-triggers/):

- **Number of triggers.** The limits page reportedly lists 5 Cron Triggers per account on Free and 250 on Paid. Older material (the launch blog post, a DEV post) says 3 per Worker, and a docs issue points out that the two pages disagree. We need only one.
- **CPU time.** Free is listed at 10 ms CPU per invocation and Paid at 5 min; the pricing page mentions up to 15 minutes of CPU time per Cron Trigger. Waiting on `fetch()` is I/O, not CPU, so one POST and a log line should fit inside 10 ms. Confirm that this holds for scheduled events.
- **Wall-clock time.** I didn't find a confirmed wall-clock limit for a `scheduled` handler. The Worker waits up to about 290 s for Vercel's answer. If the limit turns out to be shorter, the Worker can stop waiting early: the sync keeps going on Vercel, and we lose only the log line. Test this before relying on it.
- **Time zone.** Cron Triggers run on UTC, which doesn't matter for `*/10`.

## Risks

- **Vercel stops the function when the caller hangs up.** If the Worker can't wait the whole run, check on Vercel that the function still finishes. If it doesn't, keep the wait inside the Worker's limit, or move to a Durable Object alarm (Paid plan).
- **Leaked `CRON_SECRET`.** Anyone holding it can start syncs, though not read data. Rotate it in Vercel and the Worker together. The GitHub OIDC path stays as it is.
- **Cloudflare outage.** The hourly GitHub run still covers it.

## Sources

- GitHub `schedule` delays/drops (quoted secondhand): [crontap: GitHub Actions cron drift](https://crontap.com/blog/github-actions-cron-drift-problem), [HackerNoon: your cron job can disappear without failing](https://hackernoon.com/your-github-actions-cron-job-can-disappear-without-failing), [DEV: schedule not triggering](https://dev.to/quietpulse-social/github-actions-schedule-not-triggering-common-causes-and-a-practical-fix-32ae)
- GitHub incidents: [githubstatus.com incident](https://www.githubstatus.com/incidents/fw294tth5m8y); user report: [community discussion #185355](https://github.com/orgs/community/discussions/185355), [#27130](https://github.com/orgs/community/discussions/27130)
- Cloudflare: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/), [pricing](https://developers.cloudflare.com/workers/platform/pricing/), [launch blog post](https://blog.cloudflare.com/introducing-cron-triggers-for-cloudflare-workers/), [docs issue #29326](https://github.com/cloudflare/cloudflare-docs/issues/29326), [DEV: beyond cron triggers](https://dev.to/ronency/scheduling-cloudflare-workers-beyond-cron-triggers-1gd7)
