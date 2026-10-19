# Apex Nine follow-up: measured latency and remaining request duplication

2026-10-19. This report supersedes the open production questions in the first report where new evidence is available. Changes remain local: no deployment, infrastructure/plan change, secret change, production index change, or live booking/customer write was performed. Live database work was read-only.

## What the supplied Chrome timing establishes

| Supplied measurement | Value | Interpretation |
| --- | ---: | --- |
| Browser total | 3,120 ms | Entire browser request lifecycle |
| Chrome Stalled | 2,390 ms | About 77% of total; not Express processing time |
| Waiting/TTFB | 728.87 ms | Transport/proxy/server waiting; not equivalent to application duration |
| Application duration | 438.90 ms | Instrumented Express request wall time |
| Cumulative Mongo command duration | 576.60 ms | Can exceed application duration because commands overlap; includes driver/network time, not just database execution |
| Mongo commands | 3 | Matches barber find, linked-account find, and service-catalog find in the previous public route |

TTFB minus instrumented application time is about 290 ms. This arithmetic does not isolate network latency: proxy/edge queues and uninstrumented work can contribute. Adding `db` to `app`, or attributing the 2.39-second stall to Render CPU, would be incorrect.

Chrome documents queueing/stalling causes including request priorities, connection availability and proxy negotiation. Its six-connection example applies to HTTP/1.x, not a general six-stream HTTP/2 limit. The supplied sample lacks protocol, Connection ID, initiator/waterfall, proxy/VPN, throttling and overlapping-request evidence, so the exact stall cause remains unconfirmed. [Chrome network timing reference](https://developer.chrome.com/docs/devtools/network/reference/#timing-explanation).

## Confirmed request initiators and fixes

| Caller | Previous trigger | Implemented behavior |
| --- | --- | --- |
| `pages/Index.tsx` | Home-page mount loads active barbers for the team section | Concurrent calls share a single in-flight public catalog request |
| `BookingSection.tsx` | Mount, remount when the last-appointment state changes, or explicit retry (`reloadSeed`) | Shares the same in-flight request; intentional retry still reads fresh data |
| `pages/Book.tsx` | Its public catalog effect depended on the whole auth user object, navigation function and toast | Catalog loads no longer rerun when `/me` changes the user object; shared concurrent read |
| `LastAppointmentCard.tsx` | `loadLastAppointment` fetched barbers on mount and every appointment/profile/storage event, before checking for a phone | Barber catalog loads once per card mount; events refresh appointment information only. Nearby events coalesce for 100 ms; unrelated storage keys are ignored |
| Admin appointment picker | Full 1,000-customer query stayed enabled after the quick sheet closed; zero freshness and focus refetch could repeat it | Sheet reports both open and closed state. Query is disabled when no form needs it; short contact-only freshness and no focus refetch |
| `CustomersTab.tsx` | Independent debounced/manual customer reads, with no shared cache or obsolete-query cancellation | Uses the same per-user query keys as the picker; debounced search and AbortSignal cancellation remain |
| `CustomersBroadcastTab.tsx` | Downloaded 1,000 customers to calculate `.length` on mount | Requests an exact authenticated `/api/customers/count`; no customer records transferred for counting |
| Admin Socket.IO | Customer resource events invalidate the picker; reconnect previously omitted customers | Invalidation now covers shared customer queries and reconnect recovery. Closed picker queries are marked stale without fetching |
| Appointment mutations | Full-form save explicitly refetched 1,000 customers even as the form closed | Marks contact queries stale without forcing a fetch; next use revalidates. Successful creation/edit events also notify clients that contacts may have changed |

Contact queries use 15-second in-memory freshness and authenticated user scope. They do not cache available slots or decide whether a booking is allowed. Customer blocking is still read on the server for booking requests. Public barber requests retain no completed response cache; simultaneous reads only are shared, and failed entries are removed for retry. Admin `all=true` catalogs are never shared with anonymous catalogs.

Explicitly public barber requests omit the Authorization header, even if an admin token is stored in the browser. That endpoint is public and does not personalize results. This removes an unnecessary preflight trigger for these reads; it does not guarantee there are no preflights from other headers/requests. Protected endpoints retain bearer authentication.

## Backend implementation

The previous public barber path did:

1. `Barber.find({isActive:true}).sort(...)`.
2. After the barber list, `User.find({barberId:{$in:...}})` and `Service.find(...)` in parallel.
3. Serialize hydrated barber services and linked account metadata.

The linked-account lookup is unnecessary for public booking screens. Public requests now run one aggregation: active-barber match, existing sort and a service `$lookup` on `barberServices.serviceId` to the service `_id`. Existing hydration preserves assigned prices, durations and service metadata. Temporary joined documents are removed from the response. Public responses omit linked login-account metadata. The protected `all=true` admin path retains its authorization and linked-account behavior.

Appointment creation now overlaps two independent read-only preparation tasks: service resolution and customer-block checking. Both finish before lock acquisition and writing. Customer-denial error precedence is preserved if both tasks fail. Schedule validation under the barber lock, overlap checking, future-customer checks, insertion and lock release retain their order. No cached availability or previously loaded schedule is substituted for these checks.

No new index was added in this follow-up. The measured barber collection has three documents and its scan/sort executes in 0 ms; adding an index does not address the observed hundreds of milliseconds of round-trip time. Existing customer/appointment indexes were verified in the configured live database. The count endpoint uses the existing `_id_` index rather than loading documents.

## Verified live database evidence

Read-only commands used the configured MongoDB connection, without loading application models in the plan probe. The contacted Atlas node reports **AWS / EU_CENTRAL_1**. This verifies that node's region, not an inventory of all nodes in a multi-region cluster.

Across three diagnostic runs from this workstation, warm ping samples were 55-62 ms. Initial connection/authentication took 732-800 ms. These are **workstation-to-Atlas**, not Render-to-Atlas, measurements.

| Query plan | Execution time | Keys / documents examined | Plan evidence |
| --- | ---: | --- | --- |
| Existing public barber find | 0 ms | 0 / 3 | COLLSCAN + SORT, returns 3 |
| Joined public barber aggregation | 1 ms | 11 / 14 | EQ_LOOKUP + small scan/sort, returns 3; service `_id` index exists |
| Empty customer list, newest 1,000 | 1 ms | 1,000 / 1,000 | `{updatedAt:-1}` IXSCAN, FETCH, LIMIT |
| Appointment day range | 0 ms | 26 / 26 | `{startAt:1}` IXSCAN |
| Barber appointment day range | 0 ms | 26 / 26 | `{barberId:1,startAt:1}` IXSCAN |

`executionStats` values are server execution estimates, unlike driver command wall time. They support reducing round trips here; they do not prove all production queries or customer substring searches are fast. Existing unique `barberId` locking and normalized-phone indexes were also inspected without alteration. [MongoDB explain reference](https://www.mongodb.com/docs/v8.0/reference/explain-results/), [MongoDB lookup/index guidance](https://www.mongodb.com/docs/manual/reference/operator/aggregation/lookup/).

## Controlled before/after comparisons

Two independent controlled comparisons were run, each alternating five old/new reads against the same configured live database. They are small local samples, not a production load test or a production improvement guarantee. Cold first samples and pool warm-up are included; order/warm-up bias and latency variance matter.

| Comparison | Before samples (ms) | After samples (ms) | Median before / after |
| --- | --- | --- | --- |
| Native-driver database read phase | 632, 123, 123, 123, 123 | 189, 69, 65, 64, 172 | **123 / 69 ms** |
| Local HTTP route including serialization | 685, 190, 132, 136, 135 | 202, 196, 78, 72, 95 | **136 / 95 ms** |

The local HTTP test used the original `HEAD` barber route versus the working-tree route, one shared Mongoose pool, a loopback Express server, and live reads. Automatic collection/index creation and schedulers were disabled. Both routes returned three barbers. The final recorded Server-Timing sample was:

- Before: app 132.7 ms, cumulative db 185.6 ms, **3 commands**, cumulative pool checkout 1.0 ms.
- After: app 93.4 ms, cumulative db 90.8 ms, **1 command**, pool checkout 0.0 ms.

The first local baseline request exposed 383 ms of cumulative pool checkout and a 655-ms app duration. This confirms connection establishment/pool checkout can contribute to application time on a cold pool. It does not explain Chrome's separate stalled phase. The process continues to reuse one Mongoose client/pool; no pool-size, keep-alive, memory or hosting-plan setting was changed.

Frontend tests verify three simultaneous public catalog consumers generate one HTTP read, and a later call still performs a fresh read. The last-appointment card test verifies profile/appointment events do not fetch barbers again. Customer tests verify sharing, closed-picker behavior, cache invalidation, and non-admin gating. These are controlled tests, not a captured production page request count.

The reported **1.62-second production creation latency** has no verified after-measurement yet. The parallel preparation change and new phase timing are implemented, but no live booking was created to manufacture a benchmark.

## Measurements added and connection/stall investigation

`src/middleware/performance.js` now reports fixed-label per-collection/command totals, counts and maximums in slow/all-request logs, plus pool checkout duration/errors. Server-Timing adds `pool` and `mongo_<collection>_<command>` metrics, so the three original operations can be distinguished on a single request. Booking logs include `booking_prepare`, `booking_lock_wait` and `booking_critical` spans.

Labels are allowlisted. No query filters, tokens, phone numbers, customer names, raw URLs, database addresses, bodies or headers are logged. Durations are cumulative where operations overlap; nested booking spans and driver command sums must not be added to application wall time. Pool metrics are attributed where the driver preserves the request's async context and do not include all server-selection waits. [MongoDB command/pool monitoring](https://www.mongodb.com/docs/drivers/node/v6.x/monitoring-and-logging/monitoring/).

Browser diagnostics are opt-in for the current browser session:

```javascript
sessionStorage.setItem("apex:performance", "1");
location.reload();
// Stop diagnostics:
sessionStorage.removeItem("apex:performance");
```

They log fixed endpoint names, allowlisted catalog initiators, whether a read shared another in-flight request, negotiated protocol where exposed, transfer bytes, and Resource Timing phases. They do not log full URLs or query values. `preRequestMs` includes more than queueing/stalling and is explicitly not Chrome's exact Stalled field. Restricted cross-origin timings are reported as unavailable, not as measured zero. The backend adds Timing-Allow-Origin only for its existing known frontend origins.

To resolve the 2.39-second stall, capture the same browser session with Preserve log and no throttling. Inspect Protocol, Connection ID, Priority, Initiator, Timing and overlapping rows. Compare cold versus warm navigation; identify HTTP/1.x connection contention only if the protocol and occupied connections support it. For HTTP/2, inspect stream/priority/proxy behavior instead. Check OPTIONS, DNS/TLS/proxy phases, Socket.IO polling fallback, service-worker involvement, VPN/extensions and other tabs. Retain timing summaries rather than sharing credentials or customer-bearing HAR contents.

## Region and runtime access still required

The repository/workstation does not establish the running Render service region. An available Render integration was discovered, but its latest confirmed state is not installed/connected. It must be installed and connected, or the service region must be supplied from the Render dashboard, to verify this account-specific setting. No account connection or infrastructure change was claimed or performed. [Render region documentation](https://render.com/docs/regions).

The workstation's frontend API configuration targets a local endpoint. An anonymous HTTP/2 probe was refused there; this is not a production Render failure and establishes no production ALPN/protocol result. The actual public API origin and browser connection details are still needed for that comparison.

Repeat the read-only region/ping probe **inside the existing Render runtime** to measure Render-to-Atlas latency. A local 55-62-ms ping must not be substituted for that measurement. Do not infer physical region from a service name or frontend hosting location.

Reproducible scripts (run from `backend2`):

```text
node scripts/diagnosePerformance.js
node scripts/diagnosePerformance.js --compare-barbers
node scripts/benchmarkPublicBarbers.js
```

`benchmarkPublicBarbers.js` compares the original route in the current Git HEAD with the working tree; keep that baseline distinction when reproducing after committing. To probe the actual deployed public API, set `DIAGNOSTIC_API_URL` to its origin and run `node scripts/diagnoseHttp.js`. This uses anonymous public reads over one attempted HTTP/2 connection, reports ALPN and connection reuse, and discards response bodies. It does not reproduce Chrome's internal queueing.

## Changed files and validation

Backend changes: `src/routes/barber.routes.js`, `src/routes/customers.routes.js`, `src/routes/appointments.js`, `src/middleware/performance.js`, `src/app.js`, `tests/performance.test.js`; new read-only scripts listed above plus this report.

Frontend changes: `src/lib/barbers.js`, `src/lib/api.js`, new `src/lib/network-performance.js`; caller labels in `src/pages/Index.tsx`, `src/BookingSection.tsx`, `src/pages/Book.tsx`; lifecycle changes in `src/components/LastAppointmentCard.tsx`; new `src/hooks/use-customers.ts`; shared customer loading in `CustomersTab.tsx` and `AppointmentsTab.tsx`; open/close signal in `AppointmentsCalendarView.tsx`; count request in `CustomersBroadcastTab.tsx`; customer reconnect invalidation in `pages/Admin.tsx`; related new/extended tests. The existing response `manageToken` field was also added to the last-appointment TypeScript type.

Backend tests cover public one-command behavior, protected admin access, exact count authorization (401/403), query/date/barber scoping, telemetry privacy, service output, blocked-customer denial before any lock/write, the actual barber-lock/overlap functions under simulated unique-index contention, concurrent different-barber work and reversed cross-barber lock order. They supplement the existing schedule, availability, booking horizon, reminder and overlap tests. Concurrency tests use an in-memory database substitute; no production concurrency test or live fixture booking was performed.

Frontend tests cover sharing/retry, public versus protected Authorization behavior, contact query sharing/authorization/invalidation, closing/reopening a picker, event coalescing, request cancellation, appointment mutation callbacks, conflict propagation, and diagnostic privacy.

Latest completed checks before final handoff: 38 backend tests and 18 frontend tests pass; production build succeeds. Type-check retains four pre-existing errors in `BookingSection.tsx` and `ServicesTab.tsx`. Project-wide lint still has existing failures (79 errors / 13 warnings in the completed check); it is not reported as clean. Existing CSS import-order, Browserslist age and shared-bundle warnings remain. No heavy dependency was added.

## Recommendation and limits

Do not upgrade Render based on this sample. The largest observed phase is Chrome Stalled, and the measured database plans execute in 0-1 ms for the sampled queries. The fixes reduce redundant reads and network round trips without caching availability. A larger instance would not by itself eliminate browser connection scheduling or a geographical round trip.

The production stall's exact cause, Render region, Render-to-Atlas RTT, production after-latencies and real-client concurrent booking behavior remain unverified. Validate these with the actual Render connection/browser session after reviewing the changes. Backend changes should precede the count-endpoint frontend change. No deployment was performed.
