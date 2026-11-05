# Appointment display and notification timezone fix

2026-11-05. Changes are local; no deployment, booking change, background-job setting
change, or external message send was performed.

## Confirmed findings

The supplied screenshots show 15:15 in WhatsApp and 14:15 on the customer website.
A narrowly scoped read-only MongoDB lookup of the supplied booking confirmed:

- Active appointment: `2026-11-10T13:15:00.000Z` through `13:40:00.000Z`.
- Barber timezone: `Asia/Jerusalem`.
- This is **15:15–15:40 Jerusalem time** on November 10. The booking's stored
  start, end, and 25-minute duration are correct and were not changed.
- The preceding cancelled booking has the same UTC start/end, matching the
  cancellation/rebooking shown in the screenshots.

The customer card used `toLocaleTimeString` without a timezone, so its output
depended on the phone/browser timezone. UTC+1 displays that saved instant as 14:15;
Jerusalem displays 15:15. The actual device timezone was not inspected, but the
device-dependent formatting is confirmed in source. WhatsApp already shows the
correct time in the supplied screenshot.

Additional confirmed paths with the same dependency:

- Customer edit forms used `getHours`/`setHours` and `toISOString`, allowing an
  incorrect device-local display to become a changed saved instant on editing.
- Admin timeline/list/edit/quick-create/quick-update forms used device-local clocks.
- Foreground admin push and the Firebase background service worker appended a
  date/time derived from `startAt` in the device timezone. It could contradict
  the server message body's time.
- Server creation/update/cancellation/deletion notification formatters used the
  server's default timezone. The current screenshot happens to show the correct
  WhatsApp time, but deployment timezone changes could alter this formatting.
- Admin API `date`/`time` convenience fields were UTC slices rather than salon clocks.

## Changes

Frontend `src/lib/business-time.ts` centralizes salon clock/date formatting and
conversion with explicit `Asia/Jerusalem`. It applies date-specific daylight saving
rules rather than adding a fixed two or three hours. Calendar Date objects are
date-only UI carriers; appointment instants remain UTC ISO timestamps.

Applied it to customer confirmation cards and edit submission, homepage/date-window
checks, `/book`, admin list/timeline placement and labels, admin form editing and
creation, date grouping, current-time indicators, and dashboard day counts.
The customer edit path preserves the same UTC start when the displayed 15:15 is saved
unchanged on a device in another timezone.

Foreground push and the standalone Firebase worker explicitly format Jerusalem time.
The worker is a classic script and uses the same explicit timezone directly.
Server WhatsApp/admin message/push formatting explicitly uses Jerusalem too, including
the message date and "today" label. Admin API convenience date/time fields now match
the salon clock, while `startAt` and `endAt` remain the original UTC timestamps.
Waitlist triggers use the salon's appointment date rather than the UTC date.

## Verification

- Backend `npm test`: **56 passing checks** (30 logic checks and 26 Node test cases).
- Frontend `npm test`: **30 passing tests**.
- Frontend production build: passed. Existing CSS import-order, browsers-list age,
  and chunk-size warnings remain.
- TypeScript: the same four existing errors remain (waitlist payload type in
  `BookingSection.tsx`; three `AdminService.nameHe` references in `ServicesTab.tsx`).
  No additional type errors were introduced.

New tests verify 15:15 conversion/display in summer, winter, immediately before/after
the October DST change, under UTC/Berlin/Los Angeles/Jerusalem host settings, and
around midnight. Invalid/nonexistent spring-forward times are rejected in client
wall-time conversion. Customer-card tests display 15:15 and save it back as the same
UTC instant. Admin duration editing preserves the original 15:15 start while changing
the end. Foreground/background push tests confirm both the body and appended date
use 15:15. All four server notification paths use the same Jerusalem time.

All notification tests use stubs; no customer or administrator received test messages.
No production data was updated. The only production data access was the targeted
read-only verification above; customer identity, phone, tokens and appointment IDs
are omitted from this report.

## Release and limits

Deploy the reviewed frontend and backend revisions only after approval. Refresh the
website/PWA after deployment so the revised JavaScript and messaging service worker
are loaded. Previously delivered notifications and WhatsApp messages cannot be
rewritten by this change. Do not shift this customer's stored appointment by an hour:
it is already correct. Current salon time is explicitly Jerusalem throughout these
paths; adding salons with different business timezones would require passing their
timezone consistently through the frontend as a separate change.
