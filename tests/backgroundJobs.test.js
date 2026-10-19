const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
// No dotenv, live database, live scheduler, or external messages in these tests.
process.env.META_WA_TOKEN = 'test-token';
process.env.META_WA_PHONE_NUMBER_ID = 'test-phone-id';
process.env.BACKGROUND_JOBS_ENABLED = 'false';
const { backgroundJobsEnabled } = require('../src/config/backgroundJobs');
const { buildDailyReportPages, buildMonthlyReportParameters } = require('../src/utils/reportTemplate');
const cron = require('node-cron');
const axios = require('axios');
const Appointment = require('../src/models/Appointment');
const ReportDispatchLog = require('../src/models/ReportDispatchLog');
const report = require('../src/utils/reportScheduler');
const reminder = require('../src/utils/customerReminderScheduler');
const waitlist = require('../src/utils/processWaitlist');
const wa = require('../src/utils/sendMessageWa');

function enabled(t, value) {
  const previous = process.env.BACKGROUND_JOBS_ENABLED;
  process.env.BACKGROUND_JOBS_ENABLED = value;
  t.after(() => { process.env.BACKGROUND_JOBS_ENABLED = previous; });
}

test('toggle preserves legacy production default and fails closed for explicit invalid settings', () => {
  assert.equal(backgroundJobsEnabled({}), true);
  for (const value of ['true', 'TRUE', ' true ']) assert.equal(backgroundJobsEnabled({ BACKGROUND_JOBS_ENABLED: value }), true);
  for (const value of ['false', 'FALSE', ' false ', '', '0', 'yes']) assert.equal(backgroundJobsEnabled({ BACKGROUND_JOBS_ENABLED: value }), false);
});

test('disabled workers, forced reports and scheduler starts perform no database or network work', async t => {
  enabled(t, 'false');
  const forbidden = () => { assert.fail('disabled background work executed'); };
  t.mock.method(cron, 'schedule', forbidden);
  t.mock.method(axios, 'post', forbidden);
  t.mock.method(Appointment, 'find', forbidden);
  t.mock.method(ReportDispatchLog, 'findOne', forbidden);
  t.mock.method(require('../src/models/Waitlist'), 'find', forbidden);
  await report.startReportScheduler();
  reminder.startCustomerReminderScheduler();
  await report.sendDailyReport(new Date(), { force: true });
  await report.sendMonthlyReport(2026, 9);
  await reminder.sendDueCustomerReminders();
  await waitlist.processWaitlistForBarberDate('unused', '2026-10-19');
  await wa.sendDailyReportTemplate('invalid', {});
  await wa.sendMonthlyReportTemplate('invalid', {});
  assert.equal(report.getReportSchedulerStatus().backgroundJobsEnabled, false);
  assert.equal(report.getReportSchedulerStatus().dailyRunning, false);
});

test('enabled startup registers exactly four jobs once, runs catch-up, and disabled queued callbacks do no work', async t => {
  enabled(t, 'true');
  const jobs = [];
  t.mock.method(cron, 'schedule', (expression, callback, options) => {
    const job = { expression, callback, options, stopped: false, stop() { this.stopped = true; } };
    jobs.push(job); return job;
  });
  let reads = 0;
  t.mock.method(ReportDispatchLog, 'findOne', () => ({ lean: async () => { reads++; return { status: 'sent' }; } }));
  t.after(() => { report.stopReportScheduler(); reminder.stopCustomerReminderScheduler(); });
  await report.startReportScheduler();
  reminder.startCustomerReminderScheduler();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(reads > 0, 'startup catch-up inspected existing reports');
  await report.startReportScheduler();
  reminder.startCustomerReminderScheduler();
  assert.deepEqual(jobs.map(j => j.expression), ['0 21 * * *', '*/5 * * * *', '10 21 * * *', '* * * * *']);
  assert.equal(jobs[0].options.timezone, 'Asia/Jerusalem');
  process.env.BACKGROUND_JOBS_ENABLED = 'false';
  const before = reads;
  t.mock.method(Appointment, 'find', () => assert.fail('queued reminder ran'));
  for (const job of jobs) await job.callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, before);
  report.stopReportScheduler(); reminder.stopCustomerReminderScheduler();
  assert.ok(jobs.every(job => job.stopped));
});

test('disabled server still connects DB, listens for HTTP, and initializes Socket.IO', async () => {
  const calls = [];
  const modules = {
    './app': {},
    http: { createServer: () => ({ listen: (_port, callback) => { calls.push('http'); return callback(); } }) },
    './config/db': { connectDB: async () => calls.push('db') },
    './config/backgroundJobs': { backgroundJobsEnabled: () => false },
    './utils/realtime': { initializeRealtime: () => calls.push('socket') },
    './utils/reportScheduler': { startReportScheduler: () => assert.fail('report start') },
    './utils/customerReminderScheduler': { startCustomerReminderScheduler: () => assert.fail('reminder start') },
  };
  const boot = vm.runInNewContext(fs.readFileSync(require.resolve('../src/server'), 'utf8'), {
    require: id => { assert.ok(id in modules, id); return modules[id]; }, process: { env: {} }, console: { log() {} },
  });
  await boot;
  assert.deepEqual(calls, ['socket', 'db', 'http']);
});

test('daily template always has seven text parameters and preserves all barber data across pages', () => {
  for (const count of [0, 1, 2, 3, 4, 9]) {
    const barbers = Array.from({ length: count }, (_, index) => ({ name: `Barber ${index}`, count: index + 2, revenue: index * 110 }));
    const pages = buildDailyReportPages({ date: '19.10.26', barbers });
    assert.equal(pages.length, Math.max(1, Math.ceil(count / 2)));
    for (const page of pages) { assert.equal(page.length, 7); assert.ok(page.every(p => p.type === 'text' && typeof p.text === 'string')); }
    const actual = pages.flatMap(page => [page.slice(1, 4), page.slice(4, 7)]).slice(0, count).map(triple => triple.map(p => p.text));
    assert.deepEqual(actual, barbers.map(b => [b.name, String(b.count), String(b.revenue)]));
    assert.equal(pages[0][0].text, pages.length > 1 ? `19.10.26 (1/${pages.length})` : '19.10.26');
  }
  assert.deepEqual(buildMonthlyReportParameters({ month: 'October', totalRevenue: 100, norRevenue: 60, tarakRevenue: 40 }), ['October', '100', '60', '40']);
  assert.throws(() => buildDailyReportPages({ date: 'today', barbers: [{ name: 'A', count: 1, revenue: NaN }] }));
});

test('partial daily delivery checkpoints successful pages and resumes without resending them', async t => {
  enabled(t, 'true');
  const payloads = [], saved = [];
  const data = { date: '19.10.26', barbers: ['A', 'B', 'C'].map(name => ({ name, count: 1, revenue: 40 })) };
  t.mock.method(axios, 'post', async (_url, payload, config) => {
    payloads.push(payload);
    assert.equal(config.timeout, 15000);
    assert.equal(payload.template.name, 'month_report');
    assert.equal(payload.template.language.code, 'en');
    assert.equal(payload.template.components[0].parameters.length, 7);
    if (payloads.length === 2) throw new Error('simulated failure');
    return { data: { messages: [{ id: 'test-message' }] } };
  });
  const options = { sentPages: saved, onPageSent: async index => saved.push(index) };
  await assert.rejects(wa.sendDailyReportTemplate('0501234567', data, options), /simulated failure/);
  assert.deepEqual(saved, [0]);
  const result = await wa.sendDailyReportTemplate('0501234567', data, options);
  assert.deepEqual(saved, [0, 1]);
  assert.equal(payloads.length, 3);
  assert.equal(result.pageCount, 2);
  assert.equal(payloads[2].template.components[0].parameters[0].text, '19.10.26 (2/2)');
});

test('transactional booking messages remain functional with background jobs disabled', async t => {
  enabled(t, 'false');
  const payloads = [];
  t.mock.method(axios, 'post', async (_url, payload) => {
    payloads.push(payload);
    return { data: { messages: [{ id: 'transactional-test' }] } };
  });
  const response = await wa.sendAppointmentSuccessTemplate('0501234567', {
    customerName: 'Test', barberName: 'Barber', service: 'Haircut', date: '19.10.26', time: '12:00',
  });
  assert.equal(response.messages[0].id, 'transactional-test');
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].template.components[0].parameters.length, 5);
});

test('daily dispatcher persists page checkpoints and reuses the snapshot on retry', async t => {
  enabled(t, 'true');
  const reportData = { date: '19.10.26', barbers: ['A', 'B', 'C'].map(name => ({ name, count: 1, revenue: 40 })) };
  const row = { status: 'failed', delivery: { reportData, pages: buildDailyReportPages(reportData), sentPages: [0] } };
  t.mock.method(ReportDispatchLog, 'findOne', query => ({ lean: async () => query.$or ? null : structuredClone(row) }));
  t.mock.method(ReportDispatchLog, 'findOneAndUpdate', async (_query, update) => Object.assign(row, update.$set));
  t.mock.method(ReportDispatchLog, 'updateOne', async (_query, update) => {
    assert.deepEqual(update, { $addToSet: { 'delivery.sentPages': 1 } });
    row.delivery.sentPages.push(1);
  });
  t.mock.method(Appointment, 'find', () => assert.fail('retry rebuilt financial snapshot'));
  let sends = 0;
  t.mock.method(axios, 'post', async (_url, payload) => {
    sends++;
    assert.equal(payload.template.components[0].parameters[1].text, 'C');
    return { data: { messages: [{ id: 'resumed' }] } };
  });
  const response = await report.sendDailyReport(new Date('2026-10-19T12:00:00Z'));
  assert.equal(response.sent, true);
  assert.equal(sends, 1);
  assert.deepEqual(row.delivery.sentPages, [0, 1]);
  assert.equal(row.status, 'sent');
  assert.deepEqual(row.meta.reportData, reportData);
});

test('report HTTP controls cannot bypass false, while status and unrelated HTTP endpoints work', async t => {
  enabled(t, 'false');
  const express = require('express');
  const app = express();
  app.use('/reports', require('../src/routes/reports.routes'));
  app.get('/health', (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const path of ['/start', '/daily?force=true', '/monthly']) {
    const response = await fetch(`${base}/reports${path}`);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).reason, 'background_jobs_disabled');
  }
  assert.equal((await fetch(`${base}/health`)).status, 200);
  const status = await (await fetch(`${base}/reports/status`)).json();
  assert.equal(status.scheduler.backgroundJobsEnabled, false);
  assert.equal(status.scheduler.customerReminderRunning, false);
});
