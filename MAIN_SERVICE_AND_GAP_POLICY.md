# Main-service defaults and dynamic appointment boundaries

Updated 2026-11-12 after the user's clarification. This replaces the earlier
unusable-gap policy. No deployment, production writes, appointment movements,
external messages or background-job setting changes were performed.

## Final requirement

If an appointment ends at 18:05, every service that fits in the following free
period must offer 18:05. A fixed general interval must not round it to 18:10.
The selected service determines its duration, but an unused remainder must not
hide a service that otherwise fits. For example, a 25-minute service is bookable
at 18:05 in a free 18:05-18:35 interval. A 40-minute service is not.

## Final implementation

- Main service remains 69cfd289552958c7c5878a5f. Each barber's assigned duration
  supplies the default for new breaks and availability without a selected service.
  The frontend break defaults from the earlier change remain in place.
- Customer availability and waitlist offers subtract actual appointments and breaks
  from working hours, then generate slots from the beginning of each free interval.
- Each interval starts a fresh grid. All fitting services offer its exact start,
  even when it is 18:05, 09:35, or another off-grid time. Subsequent choices advance
  by the selected duration within that interval and require the whole service to fit.
- Booking, cancellation, manual extension and break changes are reflected by the
  next availability calculation. Neither a static day grid nor a fixed barber
  interval controls the phase of the next free period.
- Removed the dynamic-programming fillability filter and final-write gap rejection.
  They incorrectly rejected fitting services based on hypothetical future bookings.
  The extra database scan on booking/edit writes was removed too.
- Existing booking locks, overlap checks, authentication, booking policy and customer
  restrictions remain. A stale request overlapping another booking still returns 409.
  Explicit admin edits that fit and do not overlap are not rejected for leftover time.
- Existing appointment times are not shifted. No persistent availability cache added.

## Verification

Backend npm test: 63 passing checks (30 logic checks and 33 Node tests).

New/updated checks verify:

- Through the actual availability HTTP route, 20/25/40/60-minute services all begin
  at 18:05 after a saved appointment ending at 18:05.
- Extending that booking to 18:10 shifts the start to 18:10 for every fitting service.
- In a 30-minute free interval, 20/25-minute services are offered at its start;
  40/60-minute services are excluded because they overlap the next booking.
- A real booking handler accepts 25 minutes inside a 30-minute window and still
  rejects a subsequent overlapping request.
- All 24 orders of mixed 20/25/40/60-minute bookings remain continuous from actual
  saved ends. All 384 availability reads verify the first free boundary for every
  fitting service, rather than allowing the old packing filter to hide choices.
- Cancellations, extensions, break ends and narrow gaps reset slot anchors without
  rounding, independently of the other service durations in the catalog.
- Main-service defaults, booking conflicts, concurrency, authentication, timezone
  and background-job isolation checks remain included.

No frontend source changed during this correction: the existing customer flows
already render the server-provided slots. The pending frontend break-default changes
were previously verified with 34 passing frontend tests and a successful build.
Those earlier checks are not new deployment or live-production verification.

Release only after approval. Existing bookings and breaks were not compacted or
rescheduled. This correction offers valid fitting intervals; it does not guarantee
that customers will fill every available period of the day.
