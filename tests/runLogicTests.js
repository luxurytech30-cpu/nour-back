const assert = require("node:assert/strict");

const {
  BLOCKING_BARBER_STATUSES,
  BLOCKING_CUSTOMER_STATUSES,
  buildBarberOverlapQuery,
  buildCustomerFutureAppointmentQuery,
} = require("../src/utils/appointmentRules");
const {
  normalizeCustomerPhone,
  toLocalCustomerPhone,
} = require("../src/utils/customerStore");
const {
  shouldSendCustomerReminder,
} = require("../src/utils/customerReminderScheduler");
const { validateAppointmentAgainstSchedule } = require("../src/utils/schedule");
const { zonedDateTimeToUtc } = require("../src/utils/timeZone");
const availabilityRoutes = require("../src/routes/availability.routes");
const appointmentRoutes = require("../src/routes/appointments");
const { buildAdminPushPayload } = require("../src/utils/sendPushToAdmins");
const Customer = require("../src/models/Customer");
const ReportDispatchLog = require("../src/models/ReportDispatchLog");

function run(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}

function buildBarberSchedule() {
  return {
    weeklyHours: {
      5: [{ start: "09:00", end: "18:00" }],
    },
    weeklyBreaks: {
      5: [{ start: "13:00", end: "13:30" }],
    },
    overrides: [],
  };
}

function jerusalemDateTime(date, time) {
  return zonedDateTimeToUtc(date, `${time}:00`, "Asia/Jerusalem");
}

run("buildBarberOverlapQuery blocks overlapping bookings for the same barber", () => {
  const startAt = new Date("2026-04-24T10:00:00.000Z");
  const endAt = new Date("2026-04-24T10:30:00.000Z");

  const query = buildBarberOverlapQuery({
    barberId: "barber-1",
    startAt,
    endAt,
  });

  assert.deepEqual(query, {
    barberId: "barber-1",
    status: { $in: BLOCKING_BARBER_STATUSES },
    startAt: { $lt: endAt },
    endAt: { $gt: startAt },
  });
});

run("buildBarberOverlapQuery excludes the current appointment when editing", () => {
  const query = buildBarberOverlapQuery({
    barberId: "barber-1",
    startAt: new Date("2026-04-24T10:00:00.000Z"),
    endAt: new Date("2026-04-24T10:30:00.000Z"),
    excludeId: "appointment-123",
  });

  assert.deepEqual(query._id, { $ne: "appointment-123" });
});

run("buildCustomerFutureAppointmentQuery only blocks future active appointments", () => {
  const now = new Date("2026-04-24T09:00:00.000Z");
  const query = buildCustomerFutureAppointmentQuery({
    customerId: "user-1",
    phone: "0501234567",
    normalizedPhone: "972501234567",
    now,
  });

  assert.deepEqual(query.status, { $in: BLOCKING_CUSTOMER_STATUSES });
  assert.deepEqual(query.startAt, { $gte: now });
  assert.deepEqual(query.$or, [
    { createdByUserId: "user-1" },
    { phone: "0501234567" },
    { normalizedPhone: "972501234567" },
  ]);
});

run("buildCustomerFutureAppointmentQuery does not add empty identities", () => {
  const query = buildCustomerFutureAppointmentQuery({
    customerId: "",
    phone: "",
    normalizedPhone: "",
    now: new Date("2026-04-24T09:00:00.000Z"),
  });

  assert.deepEqual(query.$or, []);
});

run("customer phone normalization keeps WhatsApp format and local display format", () => {
  assert.equal(normalizeCustomerPhone("0501000224"), "972501000224");
  assert.equal(normalizeCustomerPhone("+972 50-100-0224"), "972501000224");
  assert.equal(toLocalCustomerPhone("972501000224"), "0501000224");
  assert.equal(toLocalCustomerPhone("+972 50-100-0224"), "0501000224");
});

run("customer reminder is skipped when appointment was booked less than two hours ahead", () => {
  const now = new Date("2026-05-19T10:30:00.000Z");
  const appointment = {
    startAt: new Date("2026-05-19T11:00:00.000Z"),
    createdAt: new Date("2026-05-19T10:00:00.000Z"),
  };

  assert.equal(shouldSendCustomerReminder(appointment, now), false);
});

run("customer reminder is allowed for appointments that existed two hours before start", () => {
  const now = new Date("2026-05-19T10:00:00.000Z");
  const appointment = {
    startAt: new Date("2026-05-19T12:00:00.000Z"),
    createdAt: new Date("2026-05-19T09:59:00.000Z"),
  };

  assert.equal(shouldSendCustomerReminder(appointment, now), true);
});

run("validateAppointmentAgainstSchedule accepts an appointment inside working hours", () => {
  const barber = buildBarberSchedule();

  const result = validateAppointmentAgainstSchedule(
    barber,
    jerusalemDateTime("2026-04-24", "10:00"),
    jerusalemDateTime("2026-04-24", "10:30"),
  );

  assert.deepEqual(result, { ok: true });
});

run("validateAppointmentAgainstSchedule blocks an appointment overlapping a break", () => {
  const barber = buildBarberSchedule();

  const result = validateAppointmentAgainstSchedule(
    barber,
    jerusalemDateTime("2026-04-24", "13:10"),
    jerusalemDateTime("2026-04-24", "13:40"),
  );

  assert.equal(result.ok, false);
  assert.equal(result.message, "Appointment overlaps a break");
});

run("validateAppointmentAgainstSchedule blocks an appointment containing a whole break", () => {
  const barber = buildBarberSchedule();

  const result = validateAppointmentAgainstSchedule(
    barber,
    jerusalemDateTime("2026-04-24", "12:45"),
    jerusalemDateTime("2026-04-24", "13:45"),
  );

  assert.equal(result.ok, false);
  assert.equal(result.message, "Appointment overlaps a break");
});

run("validateAppointmentAgainstSchedule blocks an appointment starting inside a break", () => {
  const barber = buildBarberSchedule();

  const result = validateAppointmentAgainstSchedule(
    barber,
    jerusalemDateTime("2026-04-24", "13:15"),
    jerusalemDateTime("2026-04-24", "13:30"),
  );

  assert.equal(result.ok, false);
  assert.equal(result.message, "Appointment overlaps a break");
});

run("validateAppointmentAgainstSchedule accepts break fields from timeline format", () => {
  const barber = buildBarberSchedule();
  barber.weeklyBreaks = {
    5: [{ startTime: "13:00", endTime: "13:30" }],
  };

  const result = validateAppointmentAgainstSchedule(
    barber,
    jerusalemDateTime("2026-04-24", "13:10"),
    jerusalemDateTime("2026-04-24", "13:30"),
  );

  assert.equal(result.ok, false);
  assert.equal(result.message, "Appointment overlaps a break");
});

run("validateAppointmentAgainstSchedule checks breaks in the barber timezone", () => {
  const barber = {
    ...buildBarberSchedule(),
    timezone: "Asia/Jerusalem",
  };

  const result = validateAppointmentAgainstSchedule(
    barber,
    new Date("2026-04-24T10:10:00.000Z"),
    new Date("2026-04-24T10:30:00.000Z"),
  );

  assert.equal(result.ok, false);
  assert.equal(result.message, "Appointment overlaps a break");
});

run("validateAppointmentAgainstSchedule allows an appointment ending exactly at break start", () => {
  const barber = buildBarberSchedule();

  const result = validateAppointmentAgainstSchedule(
    barber,
    jerusalemDateTime("2026-04-24", "12:40"),
    jerusalemDateTime("2026-04-24", "13:00"),
  );

  assert.deepEqual(result, { ok: true });
});

run("validateAppointmentAgainstSchedule allows an appointment starting exactly at break end", () => {
  const barber = buildBarberSchedule();

  const result = validateAppointmentAgainstSchedule(
    barber,
    jerusalemDateTime("2026-04-24", "13:30"),
    jerusalemDateTime("2026-04-24", "14:00"),
  );

  assert.deepEqual(result, { ok: true });
});

run("validateAppointmentAgainstSchedule blocks a closed override date", () => {
  const barber = buildBarberSchedule();
  barber.overrides = [{ date: "2026-04-24", isClosed: true, hours: [], breaks: [] }];

  const result = validateAppointmentAgainstSchedule(
    barber,
    jerusalemDateTime("2026-04-24", "10:00"),
    jerusalemDateTime("2026-04-24", "10:30"),
  );

  assert.equal(result.ok, false);
  assert.equal(result.message, "This day is closed");
});

run("validateAppointmentAgainstSchedule uses one local calendar date for overrides and times", () => {
  const barber = {
    weeklyHours: {},
    weeklyBreaks: {},
    overrides: [
      {
        date: "2026-04-24",
        isClosed: false,
        hours: [{ start: "00:00", end: "02:00" }],
        breaks: [{ start: "00:30", end: "01:00" }],
      },
    ],
  };

  const result = validateAppointmentAgainstSchedule(
    barber,
    jerusalemDateTime("2026-04-24", "01:00"),
    jerusalemDateTime("2026-04-24", "01:30"),
  );

  assert.deepEqual(result, { ok: true });
});

run("availability slots use barber interval as the reserved duration", () => {
  const slots = availabilityRoutes._private.makeSlots(
    [[14 * 60 + 10, 16 * 60]],
    20,
  );

  assert.deepEqual(
    slots.map((slot) => slot.start),
    ["14:10", "14:30", "14:50", "15:10", "15:30"],
  );
  assert.equal(slots.at(-1).end, "15:50");
});

run("availability break ranges accept timeline field names", () => {
  const ranges = availabilityRoutes._private.rangesToMinutes([
    { startTime: "13:00", endTime: "13:40" },
  ]);

  const freeRanges = availabilityRoutes._private.subtractRanges(
    [[12 * 60 + 40, 14 * 60 + 20]],
    ranges,
  );
  const slots = availabilityRoutes._private.makeSlots(freeRanges, 20);

  assert.deepEqual(
    slots.map((slot) => slot.start),
    ["12:40", "13:40", "14:00"],
  );
});

run("availability never creates a slot that crosses a break", () => {
  const freeRanges = availabilityRoutes._private.subtractRanges(
    [[12 * 60 + 30, 14 * 60]],
    [[13 * 60, 13 * 60 + 30]],
  );
  const slots = availabilityRoutes._private.makeSlots(freeRanges, 30);

  assert.deepEqual(slots, [
    { start: "12:30", end: "13:00" },
    { start: "13:30", end: "14:00" },
  ]);
});

run("appointment reservation duration uses the barber-specific service duration", () => {
  const minutes =
    appointmentRoutes._private.getReservationMinutesForResolvedService({
      barber: { slotMinutes: 20 },
      durationMin: 25,
    });

  assert.equal(minutes, 25);
});

run("availability uses service duration while keeping the barber slot interval", () => {
  const slots = availabilityRoutes._private.makeSlots(
    [[10 * 60, 11 * 60 + 10]],
    40,
    20,
  );

  assert.deepEqual(slots, [
    { start: "10:00", end: "10:40" },
    { start: "10:20", end: "11:00" },
  ]);
});

run("WhatsApp appointment time contains only the start time", () => {
  const formatted = appointmentRoutes._private.formatAppointmentDateTime(
    new Date("2026-04-24T10:00:00.000Z"),
  );

  assert.ok(formatted.time);
  assert.equal(formatted.time.includes(" - "), false);
});

run("admin push payload produces one controlled app notification", () => {
  const payload = buildAdminPushPayload({
    tokens: ["device-token"],
    title: "New appointment",
    body: "Customer at 12:00",
    data: { type: "appointment_created", appointmentId: "appointment-1" },
    barberId: "barber-1",
  });

  assert.equal(payload.notification, undefined);
  assert.equal(payload.webpush.notification, undefined);
  assert.equal(payload.data.title, "New appointment");
  assert.equal(payload.data.body, "Customer at 12:00");
  assert.equal(payload.data.appointmentId, "appointment-1");
});

run("customer blocking fields are persistent database fields", () => {
  assert.ok(Customer.schema.path("isBlocked"));
  assert.ok(Customer.schema.path("blockReason"));
  assert.ok(Customer.schema.path("blockedAt"));
  assert.ok(Customer.schema.path("blockedByUserId"));
});

run("daily report failures retain status and error details", () => {
  assert.ok(ReportDispatchLog.schema.path("status"));
  assert.ok(ReportDispatchLog.schema.path("attemptCount"));
  assert.ok(ReportDispatchLog.schema.path("lastAttemptAt"));
  assert.ok(ReportDispatchLog.schema.path("lastError"));
});

run("availability starts at custom manual appointment end time", () => {
  const freeRanges = availabilityRoutes._private.subtractRanges(
    [[10 * 60, 12 * 60]],
    [[10 * 60, 10 * 60 + 35]],
  );
  const slots = availabilityRoutes._private.makeSlots(freeRanges, 20);

  assert.deepEqual(
    slots.map((slot) => slot.start),
    ["10:35", "10:55", "11:15", "11:35"],
  );
  assert.equal(slots[0].end, "10:55");
});

if (process.exitCode) {
  process.exit(process.exitCode);
}

const { validateBookingPolicy } = require('../src/utils/bookingPolicy');
run('booking notice accepts exact boundary and rejects earlier slots', () => {
 const barber = {minimumBookingNoticeHours:4,bookingDaysAhead:7,timezone:'Asia/Jerusalem'}, now=new Date('2026-10-12T08:00:00Z');
 assert.equal(validateBookingPolicy(barber,'2026-10-12T11:59:59Z',now).ok,false);
 assert.equal(validateBookingPolicy(barber,'2026-10-12T12:00:00Z',now).ok,true);
});
run('each barber has an independent booking horizon in local calendar days', () => {
 const now=new Date('2026-10-12T08:00:00Z'), start='2026-10-18T08:00:00Z';
 assert.equal(validateBookingPolicy({bookingDaysAhead:5},start,now).ok,false);
 assert.equal(validateBookingPolicy({bookingDaysAhead:7},start,now).ok,true);
 assert.equal(validateBookingPolicy({bookingDaysAhead:5},'2026-10-17T20:59:59Z',now).ok,true);
 assert.equal(validateBookingPolicy({bookingDaysAhead:5},'2026-10-17T21:00:00Z',now).ok,false);
});
run('booking defaults retain five days and reject past times', () => {
 const now=new Date('2026-10-12T08:00:00Z');
 assert.equal(validateBookingPolicy({},'2026-10-12T07:00:00Z',now).ok,false);
 assert.equal(validateBookingPolicy({},'2026-10-17T08:00:00Z',now).ok,true);
 assert.equal(validateBookingPolicy({},'2026-10-18T08:00:00Z',now).ok,false);
});
