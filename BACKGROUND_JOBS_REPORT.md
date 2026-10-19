# Frankfurt background-job isolation and WhatsApp reports

Investigation and local verification: 2026-10-19. No deployment, Render environment edit,
traffic switch, production database write, or WhatsApp message was performed.
The one live mutation was Frankfurt's existing report-stop control, described below.
Earlier performance changes in this working tree were preserved.

## Live instance status and immediate mitigation

At approximately 16:45 UTC, Frankfurt's `GET /api/reports/status` returned HTTP 200
with `dailyRunning`, `monthlyRunning`, and `retryRunning` all **true**.
Called **only Frankfurt** `GET /api/reports/stop`, which returned HTTP 200.
The subsequent status read returned all three flags **false**.

This stops that process's report timers only. The existing deployed stop control
does not cancel an in-progress catch-up pass or stop customer reminders. A restart
starts the old jobs again. Therefore Frankfurt is **not yet verified safe** for
unrestricted testing. The durable protection below requires a reviewed deployment
with the flag already configured. Oregon was not contacted or changed.

## Complete active business-worker inventory

| Entry point | Trigger | Behavior when flag is false |
| --- | --- | --- |
| `server.js` report startup | HTTP listener starts | No report scheduler or startup catch-up invocation |
| `reportScheduler.js` daily | 21:00 Asia/Jerusalem | No scheduler registration; direct worker also guarded |
| Report retry | Every five minutes | No registration, scans, retries, or sends |
| Startup report catch-up | Immediately after report scheduler registration | No scan or sends; normally scans rolling 14-day window and current due monthly report |
| Monthly report | 21:10 Asia/Jerusalem, last day of month | No registration or sends |
| Customer reminders | Every minute; appointments approaching two hours | No registration, appointment scan, or reminder sends |
| Automatic waitlist offer | Detached work after appointment/waitlist mutations | Worker returns before expiry scans, offer state changes, or notifications |
| Report HTTP controls | `/api/reports/start`, `/daily`, `/monthly`, including forced daily | HTTP 503 with `background_jobs_disabled`; cannot bypass flag |
| Report status/log/stop HTTP | Explicit request | Remain available; status adds effective flag and reminder timer status |

Searched active source and scripts for cron, timers, startup/catch-up, reminders and
notification calls. Commented legacy implementations are inactive. Request-bound
booking/waitlist lock backoff timers remain enabled. Socket.IO heartbeats and MongoDB
driver maintenance remain enabled. No other active application cron scheduler found.

HTTP-triggered booking confirmations/updates/cancellations, verification codes,
broadcasts, push notifications, and Socket.IO broadcasts retain their existing
behavior. **This flag does not make HTTP writes read-only or suppress transactional
messages.** Use isolated test data/credentials for booking-write tests against a
test instance; sharing production MongoDB still shares appointment mutations.

## Code changes

- `src/config/backgroundJobs.js`: shared dynamic setting. Unset defaults to enabled
  for compatibility with Oregon. Only trimmed, case-insensitive `true` explicitly
  enables; `false`, empty strings and invalid explicit values disable.
- `src/server.js`: starts HTTP and Socket.IO normally; skips both scheduler starters
  when disabled and logs that instance background work is disabled.
- Report scheduler, report-specific WhatsApp senders, reminder worker and automatic
  waitlist worker each independently check the setting. Catch-up/reminder loops and
  report page dispatch recheck before further work, including queued cron callbacks.
- `reports.routes.js`: guards manual send/start routes; removes debug logs and exposes
  reminder timer state. Normal booking/authentication/Socket.IO code is unchanged.
- `src/utils/reportTemplate.js`: pure daily seven-slot page builder and monthly
  four-slot builder, with tests. No template changes made in Meta.
- `ReportDispatchLog.delivery`: additive optional snapshot of daily report data,
  pages, and acknowledged page indexes. Retries resume the same snapshot and skip
  completed pages; existing successful legacy report rows retain existing behavior.
  `force=true` intentionally resets the delivery snapshot and resends.
- Daily report console errors no longer dump the phone, financial report data, or
  entire Meta response. Existing stored dispatch metadata remains unchanged.

## Confirmed Meta schema and error 132000

Used authenticated **read-only** Graph API v23 template lookups with the supplied
IDs. No tokens are recorded here, and no message-send API was called.

| Actual approved template | ID | Language | BODY parameters, in order |
| --- | --- | --- | --- |
| `month_report` (daily despite its name) | `26898708099800479` | `en` | date, barber 1 name, barber 1 customer count, barber 1 revenue, barber 2 name, barber 2 customer count, barber 2 revenue |
| `month_rep` (monthly) | `883483791439667` | `he` | month, all-barber revenue, Nor revenue, Tarak revenue |

Both returned `APPROVED`, `POSITIONAL`, with a static `Apex` header. The daily
sender previously constructed `1 + 3 * barbers.length` parameters, so three active
barbers generated **10** for the approved **7**-parameter template. Confirmed root
cause: variable data cardinality was incorrectly used to determine template arity.

New behavior: two barbers per message, seven text parameters per BODY. Three barbers
produce two messages labeled `date (1/2)` and `date (2/2)`; the absent second barber
on the last page uses `-`, `0`, `0`. All barber names, counts and revenues are retained,
including historical/inactive barbers present in the daily data. Zero barbers still
produces a valid seven-field report. Monthly template stays at four fields.

Successful page acknowledgements are saved before continuing. If page two fails,
retry skips page one. This is **not an exactly-once guarantee**: a transport timeout
after Meta accepts a message, failure to save its checkpoint, or two enabled instances
can still duplicate delivery. Existing dispatch checks are not a distributed leader
lock. Keep precisely one background-enabled production instance. Later changes to
appointments do not alter a partially delivered report snapshot; an explicit forced
report creates a fresh snapshot.

## Verification

`npm test`: **47 passing checks** (30 existing logic, 8 performance, 9 new background
and template tests). New tests use mocked cron, database, Axios and server startup;
they do not load `.env`, connect to Atlas, or send messages.

Verified: legacy toggle default, invalid values fail closed, false blocks forced/manual
and direct worker calls before database/network work, enabled startup registers exactly
four timers once and invokes catch-up, disabled queued callbacks do no work, HTTP and
Socket.IO initialization remain active, report HTTP controls cannot bypass false,
seven daily parameters for 0/1/2/3/4/9 barbers with no lost records, four monthly fields,
partial-failure resume, persistence/reuse of delivery snapshots, and transactional
booking messages still work with background jobs disabled. Existing booking conflict,
authentication and customer authorization checks also pass. No live booking write or
external message delivery was used for validation. Live before/after evidence is
limited to Frankfurt's three report timer flags above; there is no deployed flag test yet.

## Manual release procedure — no deployment performed

1. Review the code and run `npm test`. Keep production traffic on Oregon.
2. Configure **Frankfurt only** with `BACKGROUND_JOBS_ENABLED=false` for the reviewed
   revision. An env setting alone has no effect on an old revision without this guard.
   Do not share this false setting through an environment group used by Oregon.
3. Oregon stays enabled: keep its current environment unchanged; on a revision with
   this guard, either unset or `BACKGROUND_JOBS_ENABLED=true` preserves its workers.
4. After explicit deployment approval, deploy the reviewed code to Frankfurt with
   false already in its environment. Confirm the disabled startup log, and verify
   `/api/reports/status`: `backgroundJobsEnabled=false`, daily/monthly/retry/reminder
   running flags all false. Confirm normal HTTP and Socket.IO connectivity.
5. Test report controls return 503 on Frankfurt. Avoid testing daily/monthly send
   endpoints on Oregon. Validate test booking writes with isolated data and message
   credentials; do not assume disabling jobs isolates production data.
6. Keep Frankfurt false throughout testing, including restarts. No frontend backend-URL
   change, DNS change, production traffic switch, or automatic deployment is included.
   A future approved cutover must disable/drain the old job owner before enabling the
   new one, accounting for in-flight sends. Do not enable both simultaneously.

Existing separate issue: report control/log endpoints currently import `requireAuth`
but do not apply it. This change preserves that access behavior; authentication for
these administrative routes needs a separately reviewed fix rather than assuming
they are protected. The environment guard cannot be overridden through those routes.
