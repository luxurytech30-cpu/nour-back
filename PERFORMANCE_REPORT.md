# Apex Nine performance investigation

Date: 2026-10-18. Changes are local; no production deployment, infrastructure changes, secret changes, or production database writes were performed.

## Confirmed causes

- The initial admin screen fetched the entire appointment history. The backend already supported a single date, but the frontend did not send it. Both network payload and calendar filtering grew with the full collection.
- Admin loaded appointments, barbers and services on mount, then immediately fetched all three again on the initial Socket.IO connection. The socket effect also depended on the selected tab and the whole user object, causing reconnections and more refetches.
- Push registration made an additional `/auth/me` request. Its new user object triggered another startup load and socket setup. The device registration endpoint already reads the authenticated user from MongoDB, so this extra authentication round trip was unnecessary.
- Parent renders allocated a new barber-options array. The appointments tab depended on that array and reloaded every barber's schedule. Switching barber filters also reloaded metadata already present for all visible barbers.
- The calendar eagerly loaded up to 1,000 customers, even when no booking form was open.
- Barber serialization performed one service-catalog query per barber (N+1). Main admin checks add authorization reads before the list query; those checks were preserved.
- `/me` reread the user document during main-admin resolution after already reading it. It can now reuse the freshly loaded authoritative document and resolved barber ID.
- Availability fetching depended on the selected start time, producing another request on time selection, and did not reject obsolete responses. It omitted service ID from its effect dependencies.
- React Strict Mode is not enabled in `src/main.tsx`; it does not explain these duplicates.
- A 304 response is not evidence that a route was cheap. Express still executes the database reads and serialization before checking response freshness.

These findings establish unnecessary work, not the exact cause of the reported production seconds. MongoDB geography, proxy latency, server selection, actual data volume, query plans, and production browser timings remain unmeasured.

## Architecture and request lifecycle

Frontend: Vite, React 18, React Router, Axios, existing TanStack Query 5, Socket.IO, Firebase push. `/admin` is already a lazy route. Supabase integration files exist, but these application API routes use Express and Mongoose/MongoDB.

Backend: one HTTP server, Express 5, Mongoose 9, shared MongoDB driver connection pool, Socket.IO admin notifications, asynchronous report and reminder jobs. `connectDB` runs once before the server listens, rather than per request. No pool-size increase was needed or made. No blocking password-hashing operation was identified in the inspected authentication routes.

| Trigger | Request path and backend work |
| --- | --- |
| AuthProvider initialization | GET `/api/auth/me`: JWT verification, user read, barber resolution, main-admin resolution; sensitive fields omitted from response |
| Authorized admin mount | GET `/api/appointments?from=...&to=...`: JWT check, existing admin/customer scoping, bounded indexed appointment query, batched barber-name population, projection and serialization |
| Authorized admin mount | GET `/api/barbers?all=true`: auth/admin scoping, sorted barber list, linked-user and shared service-catalog queries in parallel, serialization |
| Authorized admin mount | GET `/api/services/admin/all`: auth/admin check, barber assignment counts and service catalog |
| Timeline metadata | GET `/api/barbers-schedule/:barberId` once per visible barber; shared in-flight requests and explicit schedule invalidation |
| Socket connection | Initial connection does not repeat startup datasets. Reconnect invalidates appointments/barbers/services and refreshes schedule/gallery revisions |
| Successful writes | Existing server finish handler broadcasts resource changes; the client coalesces them for 150 ms and invalidates affected data |
| Opening a booking form | GET `/api/customers?q=&limit=1000`; no longer runs on calendar startup |
| Form barber/date/service changes | GET `/api/availability/:barberId`; form owns an AbortSignal and ignores obsolete responses |
| Granted push permission | Firebase registration/service worker requests, then POST `/api/admin-devices/register`; no additional `/me` |
| Secondary tab selection | Tab code and its own data load on demand. Existing list view and dashboard can still request full appointment history |

Header, Footer and PWA navigation do not independently fetch these admin datasets. Network captures also include assets, Firebase requests, preflight and possible Socket.IO transport traffic; the reported 60-71 entries cannot be equated with 60-71 application data reads.

## Implemented changes and files

Frontend (`../barberbook-pro/`):

- `src/pages/Admin.tsx`: query ownership and per-user/per-permission date-range keys; 10-second freshness; cancellation; all-date invalidation after writes; stable socket lifecycle; reconnect recovery; 30-second foreground appointment fallback refresh; stable barber/service props; lazy secondary tabs; refresh error and retry state.
- `src/components/admin/AppointmentsTab.tsx`: lazy customer picker query; shared schedule requests; no schedule refetch for column filtering; schedule event handling; protection against obsolete metadata responses; cancellable availability effect without start-time refetches; preserved selected date and view across admin tabs.
- `src/components/admin/AppointmentsCalendarView.tsx`: reports the visible day/month-grid range and requests customers when the booking sheet opens.
- `src/lib/admin.ts`, `src/lib/customers.ts`, `src/lib/availability.js`: range and AbortSignal plumbing. Shared availability reads without a signal remain in-flight-only deduplicated; independently cancellable consumers do not share an abort lifecycle.
- `src/lib/auth.tsx`: cancels and clears query data at logout.
- `src/pages/Admin.performance.test.tsx`, `src/components/admin/AppointmentsTab.performance.test.tsx`, `src/lib/availability.test.ts`: focused lifecycle, caching, mutation and cancellation tests.

Backend:

- `src/routes/appointments.js`: validated bounded date-range filtering (up to 62 days between endpoints), Jerusalem day boundaries, response-field projection, removal of raw-body/query/appointment debug dumps. Existing creation, update, cancellation, conflict rules and booking locks were preserved.
- `src/routes/barber.routes.js`, `src/utils/barberServices.js`: one service-catalog read shared across all barber serialization; linked-user and catalog reads run in parallel; output preserved.
- `src/routes/customers.routes.js`: literal, escaped name search; finite limit constrained to 1-1,000; response-field projection. Substring searches still need query-plan measurements at larger scale; a text index cannot automatically accelerate these regex queries.
- `src/models/Customer.js`: one new `{ updatedAt: -1 }` index matching the empty-query customer list sort. Appointment day-range and barber-range queries already have supporting `startAt` and `barberId/startAt` indexes; no duplicate appointment index was added or removed.
- `src/middleware/admin.js`, `src/routes/auth.routes.js`: reuse freshly read authentication data inside `/me`; no cross-request permission cache or trust in client-supplied permission flags.
- `src/middleware/performance.js`, `src/config/db.js`, `src/app.js`: request and driver-command telemetry; Server-Timing response headers; slow/error/abort logging; database error and timeout counts; ten-minute CORS preflight max-age; private no-store API responses.
- `src/routes/adminDevices.js`: removed username/device/token-fragment debug logs.
- `tests/performance.test.js`, `package.json`: focused backend tests included in `npm test`.

## Correctness and freshness

Appointment cache keys include authenticated identity, barber scope and main-admin state. Each date range has independent data; previous-date data is not used as a loading placeholder for another date. A recently visited unchanged date can reuse fresh data. Successful mutations invalidate every cached appointment range for that identity, covering moves between dates and barbers, not just the currently displayed date.

Socket events invalidate live data; reconnects recover missed events. Window focus revalidates appointments, and a 30-second foreground refresh provides a fallback while appointments or the dashboard is open. Open booking forms also refresh availability when appointment or schedule data changes. Availability is not persistently cached. Booking writes continue to use existing server-side schedule/conflict/identity checks and MongoDB barber locks. Existing deliberate admin overlap behavior was not changed. Client caches are never treated as authorization or booking authority.

## Verified results and limits

| Metric | Before | After | Evidence |
| --- | --- | --- | --- |
| Initial appointments/barbers/services calls | At least 6, from mount plus initial socket connect | 3, one per resource | Before: source trace; after: mounted Admin test with mocked API/socket. Not a production HAR |
| Calendar startup customer calls | 1 eager list request | 0 until needed | Before: source; after: mounted appointments-tab test |
| Service-catalog reads for five assigned barbers | 5 | 1 | Controlled test executes both helper paths against the same stubbed catalog and asserts identical output |
| Revisit a fresh date | No query cache | No new request | Mounted Admin cache test |
| `/me` user reads for a main admin with a stored barber | 2 in original source | 1 | New route test counts authoritative user reads; barber lookup remains |
| Initial Admin chunk | 209.32 KB / 55.56 KB gzip | Approximately 166 KB / 49 KB gzip | Local Vite production builds of original HEAD and changed source, same dependencies. Secondary tab chunks load later |
| Shared entry chunk | 561.36 KB / 179.33 KB gzip | Approximately 562 KB / 180 KB gzip | Local builds; no meaningful reduction in the shared entry bundle |
| Appointments/barbers/customers latency | User supplied production observations | Not yet measured in production | No live database benchmark or authenticated production session was used |
| Calendar interaction/frame time | Not measured | Not measured | Smaller loaded datasets and memoized props are implemented, but no browser profiler timing claim is made |

Validation: 30 existing backend logic tests plus 4 new backend tests passed; 10 frontend tests passed. Backend changed-file syntax checks and frontend production build passed. Tests cover query scoping, timezone/date boundaries, malformed ranges, projection, service output parity, telemetry privacy, authentication reads, startup deduplication, lazy customers, schedule refreshes, date-cache reuse/invalidation, obsolete-request cancellation, creation/edit/cancellation callbacks and conflict propagation.

The original frontend revision was separately extracted and checked using the same installed dependencies. It had 9 TypeScript errors and 85 ESLint errors / 17 warnings. The final tree retains the six existing TypeScript errors in `BookingSection.tsx`, `ServicesTab.tsx` and `LastAppointmentCard.tsx`; project-wide type-check and lint are therefore not clean. Final lint reports 81 errors / 13 warnings. The final type-check reported no errors in modified implementation or test files. The build also retains existing CSS @import ordering, old Browserslist data and shared-chunk-size warnings.

Route tests use stubbed database methods, and frontend tests mock the network. They do not establish real MongoDB query plans, a production sub-500-ms response, real concurrent booking behavior, complete browser visual parity or end-to-end push delivery. Those require a controlled staging session.

## Production measurement and rollout checklist

1. Review and deploy backend changes before the frontend date-range client. An older backend ignores the new range parameters and returns full history rather than corrupting bookings, but does not provide the intended optimization.
2. Confirm the new customer sort index exists after rollout. Mongoose declares it, but deployment-specific index settings were not inspected. Use a controlled index migration if automatic index creation is disabled; do not run `syncIndexes` to drop existing indexes.
3. In staging, capture a cold and warm authenticated `/admin` HAR, then navigate dates rapidly, return to a recent date, filter barbers, switch tabs and open a customer picker. Record initiator, query range, status, response bytes, waiting time and request count. Keep HAR files private because they can contain customer data and credentials.
4. Temporarily set `PERF_LOG_ALL=true` in a controlled environment if all-request sampling is needed. Default logging records requests slower than 500 ms, HTTP errors and aborted responses; `SLOW_REQUEST_MS` changes that threshold. No production environment variable was changed here.
5. Inspect `Server-Timing` fields `app`, `db`, and `dbops`. Logs additionally contain `dbErrors`, `dbTimeouts`, and `aborted`. `db` sums command durations and can exceed request wall time for parallel operations. It excludes pool checkout/server-selection wait and is not a query execution plan. Verify real-driver attribution under representative staging load.
6. Compare p50/p95/p99 for appointments, barbers, customers and `/me` with representative records and concurrency. Inspect MongoDB `explain('executionStats')` for date and barber ranges and customer sort/search; inspect documents/keys examined, blocking sorts and actual indexes. Do not export customer query contents into logs.
7. Check Render region, MongoDB region and measured round-trip time from the backend. Neither region is declared in the inspected source. Verify Vercel's production `VITE_API_URL` points directly to the intended HTTPS backend; the code's development fallback is localhost. The Vercel file only supplies SPA rewrites; no Render infrastructure declaration was found.
8. Check browser OPTIONS reuse, effective Cache-Control/ETag behavior, Content-Encoding, connection reuse and timing before the request reaches Express. No Express compression middleware is configured; whether a production proxy compresses JSON must be checked from actual response headers. Do not assume that Vercel hosting implies the frontend's API calls traverse a Vercel function.
9. With two controlled staging clients, verify public creation, same-barber simultaneous conflicts, different-barber simultaneous bookings, edits across dates/barbers, cancellation and subsequent availability, barber-admin scoping, main-admin access, logout, reconnect and background/foreground transitions. Use staging notification destinations. Existing mutation logic was not rewritten, but this end-to-end validation is still required.

## Hosting recommendation

Keep the existing plan for the controlled comparison. The supplied low CPU and 20-30% memory readings do not establish a compute or RAM bottleneck, and a larger instance would not remove the confirmed duplicate requests, N+1 catalog reads or full-history transfers. This is a recommendation based on the supplied utilization and code findings, not a capacity guarantee.

An upgrade becomes justified if representative concurrent-load measurements show sustained CPU saturation, memory pressure/restarts, event-loop lag or backend queueing after these fixes. If database/network time dominates, first address query plans and backend/database geography. No infrastructure or paid-plan changes were made.
