const { AsyncLocalStorage } = require("node:async_hooks");
const { performance } = require("node:perf_hooks");
const requestContext = new AsyncLocalStorage();
const monitoredClients = new WeakSet();
const safeCollections = new Set(["barbers", "users", "services", "customers", "appointments", "barberbookinglocks"]);
const safeCommands = new Set(["find", "aggregate", "insert", "update", "delete", "findAndModify", "getMore"]);
const safeStages = new Set(["booking_prepare", "booking_lock_wait", "booking_critical"]);
function recordStage(name, ms) {
  const context = requestContext.getStore();
  if (context && safeStages.has(name)) context.stages[name] = (context.stages[name] || 0) + ms;
}
const allowedMounts = new Set(["auth", "products", "cart", "orders", "barbers", "queues", "courses",
  "barbers-schedule", "appointments", "availability", "services", "waitlist", "verify", "reports", "admin-devices", "gallery", "customers"]);

function monitorMongo(client) {
  if (monitoredClients.has(client)) return;
  monitoredClients.add(client);
  const pending = new Map();
  client.on("commandStarted", event => {
    const context = requestContext.getStore();
    if (!context) return;
    context.dbOperations++;
    const collection = event.command?.[event.commandName] || event.command?.collection;
    const label = (safeCollections.has(collection) ? collection : "other") + ":" +
      (safeCommands.has(event.commandName) ? event.commandName : "other");
    pending.set(event.requestId, { context, label, start: performance.now() });
  });
  const finish = event => {
    const entry = pending.get(event.requestId);
    if (!entry) return;
    pending.delete(event.requestId);
    const elapsed = performance.now() - entry.start;
    entry.context.dbMs += elapsed;
    const metric = entry.context.dbBreakdown[entry.label] ||= { count: 0, ms: 0, maxMs: 0 };
    metric.count++;
    metric.ms += elapsed;
    metric.maxMs = Math.max(metric.maxMs, elapsed);
    if (event.failure) {
      entry.context.dbErrors++;
      if (event.failure.code === 50 || /Timeout/.test(event.failure.name || "")) {
        entry.context.dbTimeouts++;
      }
    }
  };
  client.on("commandSucceeded", finish);
  client.on("commandFailed", finish);
  client.on("connectionCheckedOut", event => {
    const context = requestContext.getStore();
    if (context && Number.isFinite(event.durationMS)) context.poolWaitMs += event.durationMS;
  });
  client.on("connectionCheckOutFailed", event => {
    const context = requestContext.getStore();
    if (context) {
      context.poolErrors++;
      if (Number.isFinite(event.durationMS)) context.poolWaitMs += event.durationMS;
    }
  });
}

function requestPerformance(req, res, next) {
  const context = { dbOperations: 0, dbMs: 0, dbErrors: 0, dbTimeouts: 0,
    dbBreakdown: {}, stages: {}, poolWaitMs: 0, poolErrors: 0 };
  const start = performance.now();
  // Only route templates and fixed mount names are logged; never URLs,
  // parameters, headers, bodies, Mongo commands, or exception messages.
  const candidate = /^\/api\/([a-z-]+)(?:\/|$)/.exec(req.path)?.[1];
  const mount = allowedMounts.has(candidate) ? "/api/" + candidate : "other";
  const originalWriteHead = res.writeHead;
  res.writeHead = function (...args) {
    const commands = Object.entries(context.dbBreakdown).map(([label, metric]) =>
      ', mongo_' + label.replace(':', '_') + ';dur=' + metric.ms.toFixed(1) + ';desc="' + metric.count + '"').join('');
    res.setHeader("Server-Timing", 
      'app;dur=' + (performance.now() - start).toFixed(1) +
      ', db;dur=' + context.dbMs.toFixed(1) + ', dbops;desc="' + context.dbOperations + '"' +
      ', pool;dur=' + context.poolWaitMs.toFixed(1) + commands +
      Object.entries(context.stages).map(([name, ms]) => ', ' + name + ';dur=' + ms.toFixed(1)).join(''));
    return originalWriteHead.apply(this, args);
  };
  let logged = false;
  const report = aborted => {
    if (logged) return;
    logged = true;
    const durationMs = performance.now() - start;
    const threshold = Number(process.env.SLOW_REQUEST_MS) || 500;
    if (process.env.PERF_LOG_ALL === "true" || durationMs >= threshold || res.statusCode >= 400 || aborted) {
      console.info(JSON.stringify({ type: "request-performance", method: req.method,
        route: mount + ":" + (req.route?.path || "unmatched"), status: res.statusCode,
        durationMs: Math.round(durationMs), dbMs: Math.round(context.dbMs),
        dbOperations: context.dbOperations, dbErrors: context.dbErrors,
        dbTimeouts: context.dbTimeouts, poolWaitMs: Math.round(context.poolWaitMs), poolErrors: context.poolErrors,
        stages: Object.fromEntries(Object.entries(context.stages).map(([key, ms]) => [key, Math.round(ms)])),
        dbBreakdown: Object.fromEntries(Object.entries(context.dbBreakdown).map(([key, m]) =>
          [key, { count: m.count, ms: Math.round(m.ms), maxMs: Math.round(m.maxMs) }])), aborted }));
    }
  };
  res.once("finish", () => report(false));
  res.once("close", () => report(!res.writableFinished));
  requestContext.run(context, next);
}
module.exports = { requestPerformance, monitorMongo, recordStage };
