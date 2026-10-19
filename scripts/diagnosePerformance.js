// Read-only: no Mongoose models, automatic indexes, or application writes.
require('dotenv').config({ quiet: true });
const { MongoClient } = require('mongoose').mongo;
const { performance } = require('node:perf_hooks');
const { buildZonedDayRange, dateToZonedDateString } = require('../src/utils/timeZone');
function summarize(explain) {
  const stages = new Set(), indexKeys = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (typeof node.stage === 'string') stages.add(node.stage);
    if (node.keyPattern) indexKeys.push(node.keyPattern);
    if (node.indexKeyPattern) indexKeys.push(node.indexKeyPattern);
    Object.values(node).forEach(visit);
  }
  const cursor = explain.stages?.find(stage => stage.$cursor)?.$cursor;
  const lookup = explain.stages?.find(stage => stage.$lookup);
  visit(explain.queryPlanner?.winningPlan || cursor?.queryPlanner?.winningPlan);
  const s = explain.executionStats || cursor?.executionStats || {};
  return { stages: [...stages], indexKeys, executionMs: s.executionTimeMillis,
    returned: s.nReturned, keysExamined: s.totalKeysExamined, documentsExamined: s.totalDocsExamined,
    lookup: lookup ? { usesIdIndex: lookup.indexesUsed?.includes('_id_'), collectionScans: lookup.collectionScans,
      keysExamined: lookup.totalKeysExamined, documentsExamined: lookup.totalDocsExamined } : undefined };
}
async function main() {
  const client = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000 });
  try {
    const start = performance.now(); await client.connect();
    console.log(JSON.stringify({ type: 'origin', origin: process.env.RENDER ? 'render-runtime' : 'local-workstation',
      renderRegion: process.env.RENDER_REGION || 'not-available', connectionMs: Math.round(performance.now() - start) }));
    const db = client.db(), pings = [];
    for (let i = 0; i < 5; i++) { const at = performance.now(); await db.command({ ping: 1 }); pings.push(Math.round(performance.now() - at)); }
    const hello = await db.admin().command({ hello: 1 });
    console.log(JSON.stringify({ type: 'mongo-roundtrip', pingMs: pings, region: hello.tags?.region || 'not-exposed', provider: hello.tags?.provider || 'not-exposed' }));
    const barber = await db.collection('barbers').findOne({ isActive: true }, { projection: { _id: 1 } });
    const day = buildZonedDayRange(dateToZonedDateString(new Date()));
    const probes = [
      ['public-barbers', db.collection('barbers').find({ isActive: true }).sort({ sortOrder: 1, createdAt: 1 }).limit(100)],
      ['public-barbers-joined', db.collection('barbers').aggregate([
        { $match: { isActive: true } }, { $sort: { sortOrder: 1, createdAt: 1 } },
        { $lookup: { from: 'services', localField: 'barberServices.serviceId', foreignField: '_id', as: 'serviceCatalog' } },
      ])],
      ['customer-list', db.collection('customers').find({}).sort({ updatedAt: -1 }).limit(1000)],
      ['appointments-day', db.collection('appointments').find({ startAt: { $gte: day.dayStart, $lte: day.dayEnd } }).sort({ startAt: 1 }).limit(1000)],
    ];
    if (barber) probes.push(['appointments-barber', db.collection('appointments').find({ barberId: barber._id,
      startAt: { $gte: day.dayStart, $lte: day.dayEnd } }).sort({ startAt: 1 }).limit(1000)]);
    for (const [name, cursor] of probes) {
      const at = performance.now(); const plan = await cursor.maxTimeMS(5000).explain('executionStats');
      console.log(JSON.stringify({ type: 'query-plan', name, roundtripMs: Math.round(performance.now() - at), ...summarize(plan) }));
    }
    for (const name of ['barbers', 'users', 'services', 'customers', 'appointments', 'barberbookinglocks']) {
      const indexes = await db.collection(name).listIndexes().toArray();
      console.log(JSON.stringify({ type: 'indexes', collection: name,
        indexes: indexes.map(i => ({ key: i.key, unique: !!i.unique, ttlSeconds: i.expireAfterSeconds })) }));
    }
    if (process.argv.includes('--compare-barbers')) {
      const before = [], after = [];
      for (let i = 0; i < 5; i++) {
        let at = performance.now();
        const list = await db.collection('barbers').find({ isActive: true }).sort({ sortOrder: 1, createdAt: 1 }).toArray();
        const serviceIds = list.flatMap(b => (b.barberServices || []).map(s => s.serviceId));
        await Promise.all([
          db.collection('users').find({ barberId: { $in: list.map(b => b._id) } }).project({ _id: 1, username: 1, phone: 1, role: 1, barberId: 1, isMainAdmin: 1 }).toArray(),
          db.collection('services').find({ _id: { $in: serviceIds } }).toArray(),
        ]);
        before.push(Math.round(performance.now() - at)); at = performance.now();
        await db.collection('barbers').aggregate([
          { $match: { isActive: true } }, { $sort: { sortOrder: 1, createdAt: 1 } },
          { $lookup: { from: 'services', localField: 'barberServices.serviceId', foreignField: '_id', as: 'serviceCatalog' } },
        ], { maxTimeMS: 5000 }).toArray();
        after.push(Math.round(performance.now() - at));
      }
      console.log(JSON.stringify({ type: 'controlled-live-read-comparison', origin: 'local-workstation', beforeMs: before, afterMs: after,
        beforeCommandsPerRead: 3, afterCommandsPerRead: 1, note: 'Database read phase only; not production HTTP latency' }));
    }
  } finally { await client.close(); }
}
main().catch(error => { console.error(JSON.stringify({ type: 'diagnostics-failed', name: error.name, code: error.code || null })); process.exitCode = 1; });
