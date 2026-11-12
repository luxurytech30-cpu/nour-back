const test = require('node:test');
const assert = require('node:assert/strict');
const { dynamicSlots, subtractRanges, mainServiceDuration, MAIN_SERVICE_ID } = require('../src/utils/slotPacking');

test('main service duration is per barber and overrides a stale general slot duration', () => {
  for (const duration of [20, 25, 40]) {
    assert.equal(mainServiceDuration({ slotMinutes: 30, barberServices: [
      { serviceId: MAIN_SERVICE_ID, durationMin: duration, isActive: true },
    ] }), duration);
  }
  assert.equal(mainServiceDuration({ slotMinutes: 25, barberServices: [] }), 25);
});
test('all fitting services offer the exact preceding appointment end, independent of a static grid', () => {
  const start = 15 * 60 + 35, end = 19 * 60 + 30;
  for (const duration of [20, 25, 40, 60]) {
    const slots = dynamicSlots([[start, end]], duration);
    assert.deepEqual(slots[0], { start, end: start + duration });
    assert.equal(slots[1].start, start + duration);
  }
  for (const duration of [20, 25, 40, 60]) {
    const slots = dynamicSlots([[18 * 60 + 5, end]], duration);
    assert.equal(slots[0].start, 18 * 60 + 5);
  }
});
test('unused remainder never hides a fitting service, including between two bookings', () => {
  const start = 18 * 60 + 5;
  assert.deepEqual(dynamicSlots([[start, start + 30]], 25), [{ start, end: start + 25 }]);
  assert.deepEqual(dynamicSlots([[start, start + 30]], 40), []);
  assert.deepEqual(dynamicSlots([[0, 60]], 25), [{ start: 0, end: 25 }, { start: 25, end: 50 }]);
  assert.deepEqual(dynamicSlots([[0, 150]], 40), [{ start: 0, end: 40 }, { start: 40, end: 80 }, { start: 80, end: 120 }]);
});
test('booking/cancellation/extension and break boundaries dynamically re-anchor every service', () => {
  const open = [[9 * 60, 13 * 60]];
  for (const duration of [20, 25, 40, 60]) {
    const booked = [[9 * 60, 9 * 60 + 25], [10 * 60 + 5, 10 * 60 + 30]];
    let slots = dynamicSlots(subtractRanges(open, booked), duration);
    assert.equal(slots[0].start, duration <= 40 ? 9 * 60 + 25 : 10 * 60 + 30);
    // Cancelling the later booking reopens one continuous free range.
    slots = dynamicSlots(subtractRanges(open, booked.slice(0, 1)), duration);
    assert.equal(slots[0].start, 9 * 60 + 25);
    // Extending the first appointment moves the anchor, without rounding.
    slots = dynamicSlots(subtractRanges(open, [[9 * 60, 9 * 60 + 35]]), duration);
    assert.equal(slots[0].start, 9 * 60 + 35);
    // A break ending at 10:05 is the next free boundary for every fitting service.
    slots = dynamicSlots(subtractRanges(open, [[9 * 60, 10 * 60 + 5]]), duration);
    assert.equal(slots[0].start, 10 * 60 + 5);
  }
});

test('availability without a selected service defaults to the barber main assignment, not slotMinutes', async t => {
  const Barber = require('../src/models/Barber'), Service = require('../src/models/Service'), Appointment = require('../src/models/Appointment');
  const chain = value => ({ select() { return this; }, lean: async () => value });
  const barber = { _id: '507f1f77bcf86cd799439011', slotMinutes: 20, timezone: 'Asia/Jerusalem', bookingDaysAhead: 10000,
    barberServices: [{ serviceId: MAIN_SERVICE_ID, durationMin: 25, price: 80 }],
    weeklyHours: Object.fromEntries(Array.from({ length: 7 }, (_, day) => [day, [{ start: '09:00', end: '11:00' }]])),
  };
  t.mock.method(Barber, 'findById', () => chain(barber));
  t.mock.method(Service, 'find', () => chain([{ _id: MAIN_SERVICE_ID, name: 'Main', isActive: true }]));
  t.mock.method(Appointment, 'find', () => chain([]));
  const route = require('../src/routes/availability.routes').stack.find(layer => layer.route?.path === '/:barberId').route.stack.at(-1).handle;
  let payload;
  const res = { json(value) { payload = value; return this; }, status() { return this; } };
  await route({ params: { barberId: String(barber._id) }, query: { date: '2030-11-05' } }, res);
  assert.equal(payload.data.reservationMinutes, 25);
  assert.deepEqual(payload.data.slots.slice(0, 2), [{ start: '09:00', end: '09:25' }, { start: '09:25', end: '09:50' }]);
});
