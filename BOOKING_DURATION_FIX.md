# Customer slots and barber-specific durations

Implemented locally, 2026-11-03. No deployment, production traffic switch, live
appointment edits, database writes, or WhatsApp sends were performed.

## Confirmed causes

1. `/api/availability/:barberId` and `/any/all` resolved the correct service duration
   but advanced slot starts using `barber.slotMinutes`. For a 25-minute service and
   30-minute barber interval, displayed starts still advanced by 30 minutes.
2. `/book` rendered a hard-coded 09:00–19:00 half-hour list and merely disabled
   entries absent from availability. Valid starts such as 09:25 were never rendered.
   Its any-barber path skipped availability and supplied no resolved barber on booking.
   Request failures left that static list enabled.
3. Homepage availability requests had no cancellation/stale-response protection and
   included `selectedTime` as a request dependency. Selecting a time caused a redundant
   fetch, and a late response could replace another service/barber's slots.
4. Customer pages did not subscribe to duration/schedule/appointment changes. Their
   barber catalog and availability could remain stale while the page stayed open.
5. Admin creation and authenticated admin/barber edits skipped overlap checks, even
   though those writes already acquired barber locks. Extending a booking could cover
   the next booking. Customer-supplied end times could also override service duration.

## Behavior after the fix

- A selected service uses that barber's active service assignment for both its reserved
  duration and customer slot step. The barber's general interval remains the fallback
  when no service is selected. The global catalog duration does not override an explicit
  barber-specific duration. Customer service cards show the selected barber's duration.
- Start at each free interval's beginning and advance by the selected duration. Remove
  appointments and breaks first, and require the complete duration to fit before closing
  time. This packs mixed-duration bookings without rounding an existing end time.
- Example: a 25-minute booking occupies 09:00–09:25. A 40-minute booking can follow at
  09:25–10:05, and the next booking can begin at 10:05. No candidate crosses an occupied
  interval. Times visible before a booking are alternatives, not reservations.
- An existing booking's actual saved `startAt`/`endAt`, including a barber's manual
  extension, determines occupancy. A service-default edit affects subsequent availability
  and bookings; it does not rewrite existing appointments automatically.
- Any-barber mode resolves availability separately for each barber/service assignment.
  `/book` now chooses an eligible barber returned for the selected start, and displays
  that barber's effective service price/duration in confirmation data.
- All creation and edit overlap checks run within existing per-barber locks, including
  admin/barber requests. Conflicts return 409; touching endpoints are permitted. A barber
  may still override working hours on the timeline, but cannot override a booking conflict.
- Public customer creation/rescheduling derives duration on the server, ignoring supplied
  end-time overrides. Authenticated customer metadata-only edits preserve their saved
  interval. Barber moves preserve the saved manual duration unless a different service
  is selected or an explicit new end time is supplied. Every resulting interval is checked.
- Automatic waitlist slot steps follow the selected service duration too. Background-job
  isolation settings from the earlier task remain unchanged.
- Both customer creation flows use live server slots. Failed requests close the slot list;
  obsolete requests are cancelled and ignored. Confirmation is blocked while loading.
  Booking success/conflict refreshes availability. Selecting a time no longer refetches
  homepage availability.
- A separate public Socket.IO `/booking` namespace emits only `{catalog: boolean}`
  invalidation events on successful appointment/catalog/schedule writes. Existing admin
  authentication and admin-room events are preserved. No customer identity, appointment
  content, phone, appointment ID, or financial data is exposed in public events.
  Clients coalesce event bursts, refresh availability, and reload catalog data only for
  catalog/schedule changes. Reconnect and tab focus refresh both. Initial connection
  does not duplicate initial catalog requests. No persistent availability cache added.

## Validation

Backend `npm test`: 54 passing checks (30 logic, 24 Node test cases). Seven new cases use
actual availability HTTP routes and booking handlers with stubbed MongoDB/notifications:

- 25/40-minute slot steps, changing an assignment from 25 to 40, manual extensions,
  exact boundary fits and non-overlap across every returned slot.
- Individual any-barber durations, breaks/closing times, and an appointment crossing
  from the previous day into the requested day's opening.
- Concurrent customer requests using the actual lock implementation: one accepted,
  one 409; subsequent exact-end booking succeeds; client end times cannot shorten
  a service; admin creation cannot bypass conflicts.
- Barber duration extensions/moves return 409 on conflict; metadata edits preserve
  manual duration.
- Public realtime event shape and continued rejection of unauthenticated root admin
  connections. Existing booking/auth/background-job tests still run.
- All 24 orderings of 20/25/40/60-minute services: 384 availability HTTP reads plus
  96 booking-handler calls against the same simulated timeline. Switching services
  always starts at the actual end of the preceding booking, each offered interval
  has the selected duration, and no offered interval overlaps any saved booking.
- Cancellation and manual-extension scenarios with unsorted appointment query results.
  A reopened 40-minute gap permits a 40-minute service; a 25-minute booking in it
  leaves 15 minutes, which cannot fit another 25-minute service. Such unusable gaps
  are preserved rather than extending into another customer's booking. Changing a
  service assignment to 35 minutes leaves existing booked ends untouched.

Frontend `npm test`: 23 tests. Five new tests cover real 25-minute starts in `/book`,
closed slots after errors, stale-response rejection, an eligible any-barber booking,
homepage barber duration display/no refetch on selection, and coalesced event/reconnect/
focus refresh behavior (the first Book test covers both rendering and request failure).
`npm run build` passes. TypeScript checking still reports the four existing errors:
the `joinWaitlist` payload type in `BookingSection.tsx` and three `AdminService.nameHe`
references in `ServicesTab.tsx`; this work introduces no additional type errors.

These are controlled local tests, not live production booking or cross-process MongoDB
load tests. Deploy the reviewed backend and frontend revisions together to enable the
new realtime refresh behavior. Existing double-booked records are not automatically
rewritten; new changes reject further conflicts. The existing lock lease and the
single-backend notification delivery architecture are unchanged.
