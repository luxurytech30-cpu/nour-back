const { AsyncLocalStorage } = require("node:async_hooks");
const { performance } = require("node:perf_hooks");
const requestContext = new AsyncLocalStorage();
const monitoredClients = new WeakSet();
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
    pending.set(event.requestId, { context, start: performance.now() });
  });
  const finish = event => {
    const entry = pending.get(event.requestId);
    if (!entry) return;
    pending.delete(event.requestId);
    entry.context.dbMs += performance.now() - entry.start;
    if (event.failure) {
      entry.context.dbErrors++;
      if (event.failure.code === 50 || /Timeout/.test(event.failure.name || "")) {
        entry.context.dbTimeouts++;
      }
    }
  };
  client.on("commandSucceeded", finish);
  client.on("commandFailed", finish);
}

function requestPerformance(req, res, next) {
  const context = { dbOperations: 0, dbMs: 0, dbErrors: 0, dbTimeouts: 0 };
  const start = performance.now();
  // Only route templates and fixed mount names are logged; never URLs,
  // parameters, headers, bodies, Mongo commands, or exception messages.
  const candidate = /^\/api\/([a-z-]+)(?:\/|$)/.exec(req.path)?.[1];
  const mount = allowedMounts.has(candidate) ? "/api/" + candidate : "other";
  const originalWriteHead = res.writeHead;
  res.writeHead = function (...args) {
    res.setHeader("Server-Timing", 
      'app;dur=' + (performance.now() - start).toFixed(1) +
      ', db;dur=' + context.dbMs.toFixed(1) + ', dbops;desc="' + context.dbOperations + '"');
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
        dbTimeouts: context.dbTimeouts, aborted }));
    }
  };
  res.once("finish", () => report(false));
  res.once("close", () => report(!res.writableFinished));
  requestContext.run(context, next);
}
module.exports = { requestPerformance, monitorMongo };
