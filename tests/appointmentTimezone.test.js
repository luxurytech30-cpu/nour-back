const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { zonedDateTimeToUtc } = require("../src/utils/timeZone");
const appointments = require("../src/routes/appointments");

test("15:15 bookings format as Jerusalem time through summer/winter independently of server timezone", (t) => {
  const previous = process.env.TZ;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  for (const hostZone of [
    "UTC",
    "Europe/Berlin",
    "America/Los_Angeles",
    "Asia/Jerusalem",
  ]) {
    process.env.TZ = hostZone;
    for (const [date, expectedUtc] of [
      ["2026-07-10", "2026-07-10T12:15:00.000Z"],
      ["2026-10-24", "2026-10-24T12:15:00.000Z"],
      ["2026-10-26", "2026-10-26T13:15:00.000Z"],
      ["2026-11-10", "2026-11-10T13:15:00.000Z"],
    ]) {
      const instant = zonedDateTimeToUtc(date, "15:15");
      assert.equal(instant.toISOString(), expectedUtc);
      assert.equal(
        appointments._private.formatAppointmentDateTime(instant).time,
        "15:15",
      );
    }
    const midnight = appointments._private.formatAppointmentDateTime(
      "2026-11-09T22:15:00Z",
    );
    assert.equal(midnight.time, "00:15");
    assert.equal(midnight.date, "10.11.2026");
  }
});

test("creation/update/cancellation/deletion send the same Jerusalem time to customer templates and admin messages/push", async (t) => {
  const previous = process.env.TZ;
  process.env.TZ = "UTC";
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const filename = require.resolve("../src/routes/appointments");
  const realRequire = createRequire(filename),
    module = { exports: {} };
  const templates = [],
    messages = [],
    pushes = [];
  const overrides = {
    "../models/Barber": {
      findById: () => ({
        select() {
          return this;
        },
        lean: async () => ({ name: "Fixture", phone: "" }),
      }),
    },
    "../utils/sendMessageWa": {
      normalizeIsraeliPhone: (value) => value,
      sendWhatsAppToPhone: async (_phone, message) => messages.push(message),
      sendAppointmentSuccessTemplate: async (_phone, data) =>
        templates.push(data),
      sendAppointmentEditTemplate: async (_phone, data) => templates.push(data),
      sendAppointmentCancelTemplate: async (_phone, data) =>
        templates.push(data),
    },
    "../utils/sendPushToAdmins": {
      sendPushToRelevantAdmins: async (payload) => pushes.push(payload),
    },
  };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    require: (id) => overrides[id] || realRequire(id),
    module,
    process,
    Date,
    Buffer,
    setTimeout,
    console,
  });
  const appointment = {
    _id: "fixture",
    barberId: "fixture-barber",
    customerName: "Test",
    phone: "0500000000",
    service: "Haircut",
    startAt: "2026-11-10T13:15:00.000Z",
  };
  for (const name of [
    "notifyAppointmentCreated",
    "notifyAppointmentUpdated",
    "notifyAppointmentCancelled",
    "notifyAppointmentDeleted",
  ]) {
    await module.exports._private[name](appointment);
  }
  assert.ok(templates.length >= 3);
  assert.equal(pushes.length, 4);
  for (const template of templates) {
    assert.equal(template.time, "15:15");
    assert.equal(template.date, "10.11.2026");
  }
  for (const push of pushes) {
    assert.equal(push.data.time, "15:15");
    assert.ok(push.body.includes("15:15"));
  }
  for (const message of messages) assert.ok(message.includes("15:15"));
});
