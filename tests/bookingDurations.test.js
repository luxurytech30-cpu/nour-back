const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const express = require('express');
const Barber = require('../src/models/Barber');
const Service = require('../src/models/Service');
const Appointment = require('../src/models/Appointment');
const Customer = require('../src/models/Customer');
const Lock = require('../src/models/BarberBookingLock');
const availability = require('../src/routes/availability.routes');
const { zonedDateTimeToUtc } = require('../src/utils/timeZone');
const ids = { barber: '507f1f77bcf86cd799439011', other: '507f1f77bcf86cd799439012', short: '507f1f77bcf86cd799439013', long: '507f1f77bcf86cd799439014' };
const date = '2030-11-05';
const at = time => zonedDateTimeToUtc(date, time, 'Asia/Jerusalem');
const chain = value => ({ select() { return this; }, lean: async () => value });
function barber(id = ids.barber) {
  return { _id: id, name: 'Fixture', timezone: 'Asia/Jerusalem', isActive: true, slotMinutes: 30, bookingDaysAhead: 10000,
    weeklyHours: Object.fromEntries(Array.from({ length: 7 }, (_, day) => [day, [{ start: '09:00', end: '13:00' }]])),
    weeklyBreaks: {}, barberServices: [
      { serviceId: ids.short, price: 50, durationMin: 25 }, { serviceId: ids.long, price: 80, durationMin: 40 },
    ] };
}
function catalog(t) {
  t.mock.method(Service, 'find', () => chain([
    { _id: ids.short, name: 'Short', durationMin: 30 }, { _id: ids.long, name: 'Long', durationMin: 30 },
  ]));
}
async function serve(t) {
  const app = express(); app.use('/availability', availability);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return async (id, service) => (await (await fetch(`http://127.0.0.1:${server.address().port}/availability/${id}?date=${date}&serviceId=${service}`)).json()).data;
}

test('customer API steps follow the selected barber service, update after edits, and fit mixed appointments', async t => {
  catalog(t);
  const b = barber(); let booked = [];
  t.mock.method(Barber, 'findById', () => chain(b));
  t.mock.method(Appointment, 'find', () => chain(booked));
  const get = await serve(t);
  let result = await get(ids.barber, ids.short);
  assert.deepEqual(result.slots.slice(0, 3), [
    { start: '09:00', end: '09:25' }, { start: '09:25', end: '09:50' }, { start: '09:50', end: '10:15' },
  ]);
  assert.equal(result.reservationMinutes, 25);
  result = await get(ids.barber, ids.long);
  assert.deepEqual(result.slots.slice(0, 2), [{ start: '09:00', end: '09:40' }, { start: '09:40', end: '10:20' }]);
  booked = [{ startAt: at('09:00'), endAt: at('09:25') }, { startAt: at('10:05'), endAt: at('10:45') }];
  result = await get(ids.barber, ids.long);
  assert.equal(result.slots[0].start, '09:25');
  assert.equal(result.slots[0].end, '10:05');
  assert.ok(result.slots.some(slot => slot.start === '10:45'));
  for (const slot of result.slots) for (const appointment of booked) {
    assert.ok(at(slot.end) <= appointment.startAt || at(slot.start) >= appointment.endAt);
  }
  // A manual extension blocks its actual end, independent of the service default.
  booked[0].endAt = at('09:35');
  result = await get(ids.barber, ids.long);
  assert.ok(!result.slots.some(slot => slot.start === '09:25' || slot.start === '09:35'));
  b.barberServices[0].durationMin = 40;
  booked = [];
  result = await get(ids.barber, ids.short);
  assert.equal(result.reservationMinutes, 40);
  assert.equal(result.slots[1].start, '09:40');
});

test('any-barber availability respects individual durations, breaks, and previous-day appointments', async t => {
  catalog(t);
  const first = barber(), second = barber(ids.other);
  second.barberServices[0].durationMin = 40;
  first.weeklyBreaks = Object.fromEntries(Array.from({ length: 7 }, (_, day) => [day, [{ start: '10:05', end: '10:30' }]]));
  t.mock.method(Barber, 'find', () => chain([first, second]));
  t.mock.method(Appointment, 'find', query => {
    assert.ok(query.endAt.$gt, 'include appointments crossing the start of the requested day');
    return chain(String(query.barberId) === ids.barber ? [{ startAt: new Date(at('09:00').getTime() - 12 * 3600000), endAt: at('09:15') }] : []);
  });
  const get = await serve(t);
  const result = await get('any/all', ids.short);
  assert.ok(result.slots.some(slot => slot.start === '09:15' && slot.end === '09:40' && slot.barbers[0]._id === ids.barber));
  assert.ok(result.slots.some(slot => slot.start === '09:00' && slot.end === '09:40' && slot.barbers[0]._id === ids.other));
  for (const slot of result.slots.filter(slot => slot.barbers.some(b => b._id === ids.barber))) {
    assert.ok(at(slot.end) <= at('10:05') || at(slot.start) >= at('10:30'));
    assert.ok(at(slot.end) <= at('13:00'));
  }
});

// Execute actual handlers and lock implementation with external notifications stubbed.
function appointmentRoutes() {
  const filename = require.resolve('../src/routes/appointments');
  const realRequire = createRequire(filename), module = { exports: {} };
  const noop = async () => {};
  const overrides = {
    '../utils/sendMessageWa': new Proxy({}, { get: (_target, key) => key === 'normalizeIsraeliPhone' ? value => value : noop }),
    '../utils/processWaitlist': { processWaitlistForBarberDate: noop },
    '../utils/sendPushToAdmins': { sendPushToRelevantAdmins: noop },
    '../utils/customerStore': { ...realRequire('../utils/customerStore'), upsertCustomer: noop },
    '../middleware/admin': { getMainAdminStatusForUser: async () => true, getAuthorizedBarberId: async () => ids.barber },
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { require: id => overrides[id] || realRequire(id), module, process,
    console: { log() {}, error() {} }, setTimeout, Date, Buffer });
  return module.exports;
}
function handler(routes, method, path) { return routes.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route.stack.at(-1).handle; }
async function invoke(fn, body, user, id) {
  const result = { status: 200, data: null };
  const res = { status(code) { result.status = code; return this; }, json(data) { result.data = data; return this; } };
  await fn({ body, user, params: { id }, headers: {} }, res);
  return result;
}
function locks(t) {
  const active = new Set();
  t.mock.method(Lock, 'create', async row => { if (active.has(String(row.barberId))) throw Object.assign(new Error('duplicate'), { code: 11000 }); active.add(String(row.barberId)); });
  t.mock.method(Lock, 'deleteOne', async query => { if (!query.expiresAt) active.delete(String(query.barberId)); });
  return active;
}

test('concurrent mixed-duration customer bookings serialize and reject overlaps; touching endpoints succeed', async t => {
  catalog(t); const b = barber(), rows = []; locks(t);
  t.mock.method(Barber, 'findById', () => chain(b));
  t.mock.method(Appointment, 'find', () => chain(rows));
  t.mock.method(Customer, 'findOne', () => chain(null));
  t.mock.method(Appointment, 'findOne', query => chain(query.barberId ? rows.find(row => row.startAt < query.startAt.$lt && row.endAt > query.endAt.$gt) : null));
  t.mock.method(Appointment, 'create', async row => { await new Promise(resolve => setTimeout(resolve, 10)); const saved = { ...row, _id: String(rows.length) }; rows.push(saved); return saved; });
  const post = handler(appointmentRoutes(), 'post', '/');
  const book = (serviceId, time, phone) => invoke(post, { barberId: ids.barber, serviceId, date, time, phone, customerName: 'Test', endAt: at('09:01') });
  const results = await Promise.all([book(ids.short, '09:00', '0501234567'), book(ids.long, '09:00', '0501234568')]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  assert.equal(rows.length, 1);
  const adminConflict = await invoke(post, { barberId: ids.barber, serviceId: ids.long, date, time: '09:10', customerName: 'Admin booking', phone: '0501234570' }, { _id: 'admin', role: 'admin' });
  assert.equal(adminConflict.status, 409, 'admin creation cannot bypass the overlap check');
  assert.equal((rows[0].endAt - rows[0].startAt) / 60000, 25, 'client endAt cannot shorten the service');
  assert.equal((await book(ids.long, '09:25', '0501234569')).status, 201);
  assert.equal((rows[1].endAt - rows[1].startAt) / 60000, 40);
});

test('barber duration extensions and moves cannot overlap, and metadata edits preserve manual durations', async t => {
  catalog(t); locks(t); const b = barber();
  t.mock.method(Barber, 'findById', () => chain(b));
  let saved = 0;
  let appointment = { _id: 'existing', barberId: ids.barber, startAt: at('09:00'), endAt: at('09:25'), status: 'booked', serviceId: ids.short, service: 'Short', save: async () => { saved++; } };
  t.mock.method(Appointment, 'findById', async () => appointment);
  t.mock.method(Appointment, 'find', () => chain([{ startAt: at('09:25'), endAt: at('10:05') }]));
  t.mock.method(Appointment, 'findOne', query => chain(at('09:25') < query.startAt.$lt && at('10:05') > query.endAt.$gt ? { _id: 'other' } : null));
  const patch = handler(appointmentRoutes(), 'patch', '/:id');
  const admin = { _id: 'admin', role: 'admin' };
  assert.equal((await invoke(patch, { endAt: at('09:40') }, admin, 'existing')).status, 409);
  assert.equal(saved, 0);
  appointment = { ...appointment, startAt: at('10:05'), endAt: at('10:40') };
  assert.equal((await invoke(patch, { notes: 'metadata only' }, admin, 'existing')).status, 200);
  assert.equal((appointment.endAt - appointment.startAt) / 60000, 35);
  assert.equal((await invoke(patch, { startAt: at('09:20') }, admin, 'existing')).status, 409);
  const gapMove = await invoke(patch, { startAt: at('10:10') }, admin, 'existing');
  assert.equal(gapMove.status, 200, 'a non-overlapping move is permitted when its full duration fits');
  assert.equal(saved, 2);
});

test('public booking notifications contain only invalidation flags and retain root admin authentication', () => {
  const filename = require.resolve('../src/utils/realtime'), module = { exports: {} };
  const realRequire = createRequire(filename), emitted = [], namespaces = new Map();
  let auth;
  class Server {
    use(callback) { auth = callback; }
    on() {}
    to(room) { return { emit: (event, payload) => emitted.push({ room, event, payload }) }; }
    of(name) { if (!namespaces.has(name)) namespaces.set(name, { emit: (event, payload) => emitted.push({ name, event, payload }) }); return namespaces.get(name); }
  }
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { require: id => id === 'socket.io' ? { Server } : realRequire(id), module, process, Date });
  module.exports.initializeRealtime({});
  let error;
  auth({ handshake: { auth: {} } }, value => { error = value; });
  assert.equal(error.message, 'Unauthorized');
  module.exports.broadcastAdminChange(['barbers', 'appointments', 'customers']);
  const publicEvent = emitted.find(row => row.name === '/booking');
  assert.equal(publicEvent.event, 'booking:changed');
  assert.deepEqual(Object.keys(publicEvent.payload), ['catalog']);
  assert.equal(publicEvent.payload.catalog, true);
  module.exports.broadcastAdminChange(['customers']);
  assert.equal(emitted.filter(row => row.name === '/booking').length, 1);
});

test('all 24 orders of 20/25/40/60-minute services continue from actual booking ends without overlap', async t => {
  const durations = [20, 25, 40, 60];
  const services = durations.map((durationMin, index) => ({
    _id: `507f1f77bcf86cd79943902${index}`, name: `Service ${durationMin}`, durationMin,
  }));
  const b = barber();
  b.slotMinutes = 20; // Deliberately different from three of the services.
  b.barberServices = services.map(s => ({ serviceId: s._id, durationMin: s.durationMin, price: 50 }));
  let rows = [];
  locks(t);
  t.mock.method(Service, 'find', () => chain(services));
  t.mock.method(Barber, 'findById', () => chain(b));
  t.mock.method(Customer, 'findOne', () => chain(null));
  t.mock.method(Appointment, 'find', () => chain(rows.filter(row => row.status !== 'cancelled')));
  t.mock.method(Appointment, 'findOne', query => chain(query.barberId
    ? rows.find(row => row.status !== 'cancelled' && row.startAt < query.startAt.$lt && row.endAt > query.endAt.$gt)
    : null));
  t.mock.method(Appointment, 'create', async row => {
    const saved = { ...row, _id: String(rows.length) }; rows.push(saved); return saved;
  });
  const get = await serve(t), post = handler(appointmentRoutes(), 'post', '/');
  const permutations = values => values.length === 0 ? [[]] : values.flatMap(value =>
    permutations(values.filter(other => other !== value)).map(rest => [value, ...rest]));
  let requests = 0;
  for (const order of permutations(services)) {
    rows = [];
    let nextStart = at('09:00');
    for (const service of order) {
      // Switching service must recompute from the same occupied timeline, not
      // from the grid belonging to the previously selected service.
      for (const choice of services) {
        const available = await get(ids.barber, choice._id);
        assert.equal(at(available.slots[0].start).getTime(), nextStart.getTime());
        for (const slot of available.slots) {
          assert.equal((at(slot.end) - at(slot.start)) / 60000, choice.durationMin);
          assert.ok(at(slot.end) <= at('13:00'));
          for (const existing of rows) assert.ok(at(slot.end) <= existing.startAt || at(slot.start) >= existing.endAt);
        }
        requests++;
      }
      const result = await invoke(post, {
        barberId: ids.barber, serviceId: service._id, startAt: nextStart,
        customerName: 'Mixed service fixture', phone: '0501234567',
      });
      assert.equal(result.status, 201);
      assert.equal((new Date(result.data.endAt) - nextStart) / 60000, service.durationMin);
      nextStart = new Date(result.data.endAt);
    }
    assert.equal(nextStart.getTime(), at('11:25').getTime());
  }
  assert.equal(requests, 384);
});

test('cancellations reopen gaps only for services that fit, and duration edits do not resize existing bookings', async t => {
  catalog(t);
  const b = barber();
  const first = { startAt: at('09:00'), endAt: at('09:25'), status: 'booked' };
  const middle = { startAt: at('09:25'), endAt: at('10:05'), status: 'booked' };
  const last = { startAt: at('10:05'), endAt: at('10:30'), status: 'booked' };
  const rows = [last, first, middle]; // Query order must not change the result.
  t.mock.method(Barber, 'findById', () => chain(b));
  t.mock.method(Appointment, 'find', () => chain(rows.filter(row => row.status !== 'cancelled')));
  const get = await serve(t);
  middle.status = 'cancelled';
  let result = await get(ids.barber, ids.long);
  assert.deepEqual(result.slots[0], { start: '09:25', end: '10:05' });
  result = await get(ids.barber, ids.short);
  assert.deepEqual(result.slots[0], { start: '09:25', end: '09:50' }, 'a fitting service stays bookable even if a shorter remainder is left');
  assert.ok(!result.slots.some(slot => slot.start === '09:50'), 'a 25-minute service cannot fit a remaining 15-minute gap');
  // A barber extends the earlier booking. The old 09:25 start disappears.
  first.endAt = at('09:35');
  result = await get(ids.barber, ids.long);
  assert.equal(result.slots[0].start, '10:30', 'skip the 30-minute hole for a 40-minute service, then start exactly at the next free boundary');
  result = await get(ids.barber, ids.short);
  assert.deepEqual(result.slots[0], { start: '09:35', end: '10:00' }, 'a 25-minute service fits the 30-minute gap starting at the actual preceding end');
  b.barberServices[0].durationMin = 35;
  result = await get(ids.barber, ids.short);
  assert.deepEqual(result.slots[0], { start: '10:30', end: '11:05' });
  assert.equal(first.endAt.getTime(), at('09:35').getTime());
  assert.equal(last.endAt.getTime(), at('10:30').getTime());
});

test('every fitting service starts at 18:05 through the actual API, including short remainders before a fixed booking', async t => {
  const durations = [20, 25, 40, 60];
  const services = durations.map((durationMin, index) => ({ _id: `507f1f77bcf86cd79943903${index}`, name: `Fixture ${durationMin}`, durationMin }));
  const b = barber(); b.slotMinutes = 20;
  b.weeklyHours = Object.fromEntries(Array.from({ length: 7 }, (_, day) => [day, [{ start: '17:30', end: '19:30' }]]));
  b.barberServices = services.map(s => ({ serviceId: s._id, durationMin: s.durationMin, price: 80 }));
  let booked = [{ startAt: at('17:30'), endAt: at('18:05') }, { startAt: at('19:15'), endAt: at('19:30') }];
  t.mock.method(Service, 'find', () => chain(services));
  t.mock.method(Barber, 'findById', () => chain(b));
  t.mock.method(Appointment, 'find', () => chain(booked));
  const get = await serve(t);
  for (const service of services) {
    const available = await get(ids.barber, service._id);
    assert.equal(available.slots[0].start, '18:05');
    assert.equal((at(available.slots[0].end) - at('18:05')) / 60000, service.durationMin);
  }
  // A real appointment extension shifts the anchor for every service immediately.
  booked[0].endAt = at('18:10');
  for (const service of services) assert.equal((await get(ids.barber, service._id)).slots[0].start, '18:10');
  // Restore the 18:05 end; a new fixed booking leaves only a 30-minute hole.
  booked = [{ startAt: at('17:30'), endAt: at('18:05') }, { startAt: at('18:35'), endAt: at('19:30') }];
  for (const service of services) {
    const slots = (await get(ids.barber, service._id)).slots;
    if (service.durationMin <= 30) assert.equal(slots[0].start, '18:05');
    else assert.deepEqual(slots, []);
  }
});

test('a 25-minute booking in a free 30-minute window succeeds; only an actual overlap is rejected', async t => {
  catalog(t); locks(t);
  const b = barber(), rows = [{ _id: 'next', startAt: at('09:30'), endAt: at('10:00'), status: 'booked' }];
  t.mock.method(Barber, 'findById', () => chain(b));
  t.mock.method(Customer, 'findOne', () => chain(null));
  t.mock.method(Appointment, 'findOne', query => chain(query.barberId
    ? rows.find(row => row.startAt < query.startAt.$lt && row.endAt > query.endAt.$gt) : null));
  t.mock.method(Appointment, 'create', async row => { const saved = { ...row, _id: 'new' }; rows.push(saved); return saved; });
  const post = handler(appointmentRoutes(), 'post', '/');
  const result = await invoke(post, { barberId: ids.barber, serviceId: ids.short, date, time: '09:00', phone: '0501234567', customerName: 'Fixture' });
  assert.equal(result.status, 201);
  assert.equal(new Date(result.data.endAt).getTime(), at('09:25').getTime());
  const conflict = await invoke(post, { barberId: ids.barber, serviceId: ids.long, date, time: '09:25', phone: '0501234568', customerName: 'Other fixture' });
  assert.equal(conflict.status, 409);
});

test('availability replaces a five-minute gap before the next booking with a bookable adjacent slot', async t => {
  const child = { _id: '507f1f77bcf86cd799439015', name: 'Child', isActive: true };
  const quick = { _id: '507f1f77bcf86cd799439016', name: 'Quick', isActive: false };
  const services = [{ _id: ids.short, name: 'Haircut' }, child, quick];
  const b = barber();
  b.weeklyHours = Object.fromEntries(Array.from({ length: 7 }, (_, day) => [day, [{ start: '12:20', end: '16:10' }]]));
  b.barberServices = [
    { serviceId: ids.short, durationMin: 25, price: 80 },
    { serviceId: child._id, durationMin: 20, price: 50 },
    { serviceId: quick._id, durationMin: 5, price: 10 },
  ];
  const previous = { startAt: at('12:20'), endAt: at('12:45'), status: 'booked' };
  const next = { startAt: at('14:55'), endAt: at('15:15'), status: 'booked' };
  const rows = [previous, next];
  locks(t);
  t.mock.method(Service, 'find', () => chain(services));
  t.mock.method(Barber, 'findById', () => chain(b));
  t.mock.method(Barber, 'find', () => chain([b]));
  t.mock.method(Customer, 'findOne', () => chain(null));
  t.mock.method(Appointment, 'find', () => chain(rows.filter(row => row.status !== 'cancelled')));
  t.mock.method(Appointment, 'findOne', query => chain(query.barberId
    ? rows.find(row => row.status !== 'cancelled' && row.startAt < query.startAt.$lt && row.endAt > query.endAt.$gt)
    : null));
  t.mock.method(Appointment, 'create', async row => {
    const saved = { ...row, _id: 'new' };
    rows.push(saved);
    return saved;
  });

  const get = await serve(t);
  const beforeNext = slots => slots.filter(slot => slot.end <= '14:55');
  for (const route of [ids.barber, 'any/all']) {
    const { slots } = await get(route, ids.short);
    assert.deepEqual(beforeNext(slots).map(({ start, end }) => [start, end]), [
      ['12:45', '13:10'], ['13:10', '13:35'], ['13:35', '14:00'],
      ['14:00', '14:25'], ['14:30', '14:55'],
    ]);
    assert.equal(slots.at(-1).start, '15:40', 'closing time is not a booked appointment');
  }

  quick.isActive = true;
  assert.deepEqual(beforeNext((await get(ids.barber, ids.short)).slots).at(-1), { start: '14:25', end: '14:50' });
  b.barberServices[2].isActive = false;
  previous.endAt = at('14:25');
  assert.deepEqual(beforeNext((await get(ids.barber, ids.short)).slots), [{ start: '14:25', end: '14:50' }]);

  previous.endAt = at('12:45');
  next.status = 'cancelled';
  assert.deepEqual(beforeNext((await get(ids.barber, ids.short)).slots).at(-1), { start: '14:25', end: '14:50' });
  next.status = 'booked';
  const post = handler(appointmentRoutes(), 'post', '/');
  const result = await invoke(post, {
    barberId: ids.barber, serviceId: ids.short, date, time: '14:30',
    phone: '0501234567', customerName: 'Fixture',
  });
  assert.equal(result.status, 201);
  assert.equal(new Date(result.data.endAt).getTime(), next.startAt.getTime());
});

test('availability checks the active catalog for barbers without service assignments', async t => {
  const b = barber();
  b.barberServices = [];
  const selected = { _id: ids.short, durationMin: 25, isActive: true };
  const quicker = { _id: ids.long, durationMin: 5, isActive: true };
  t.mock.method(Barber, 'findById', () => chain(b));
  t.mock.method(Service, 'findById', () => chain(selected));
  t.mock.method(Service, 'find', query => {
    assert.deepEqual(query.isActive, { $ne: false });
    return chain([selected, quicker].filter(service => service.isActive));
  });
  t.mock.method(Appointment, 'find', () => chain([{ startAt: at('09:55'), endAt: at('10:15') }]));
  const get = await serve(t);
  assert.deepEqual((await get(ids.barber, ids.short)).slots[1], { start: '09:25', end: '09:50' });
  quicker.isActive = false;
  assert.deepEqual((await get(ids.barber, ids.short)).slots[1], { start: '09:30', end: '09:55' });
});
