// Controlled local HTTP comparison using live reads only. Never starts the
// application server/schedulers or creates collections/indexes/documents.
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
mongoose.set('autoIndex', false); mongoose.set('autoCreate', false);
const express = require('express');
const { execFileSync } = require('node:child_process');
const Module = require('node:module');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { requestPerformance, monitorMongo } = require('../src/middleware/performance');
const after = require('../src/routes/barber.routes');
async function main() {
  const original = execFileSync('git', ['show', 'HEAD:src/routes/barber.routes.js'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  const filename = path.join(__dirname, '../src/routes/__benchmarkBaseline.js');
  const baseline = new Module(filename, module);
  baseline.filename = filename; baseline.paths = Module._nodeModulePaths(path.dirname(filename));
  baseline._compile(original, filename);
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false, monitorCommands: true, serverSelectionTimeoutMS: 8000 });
  monitorMongo(mongoose.connection.getClient());
  const app = express(); app.use(requestPerformance);
  app.use('/before', baseline.exports); app.use('/after', after);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const samples = { before: [], after: [] }, details = {};
  try {
    for (let i = 0; i < 5; i++) for (const phase of ['before', 'after']) {
      const at = performance.now();
      const res = await fetch(`http://127.0.0.1:${server.address().port}/${phase}?activeOnly=true`);
      const data = await res.json();
      if (res.status !== 200 || !Array.isArray(data)) throw new Error('Unexpected benchmark response');
      samples[phase].push(Math.round(performance.now() - at));
      details[phase] = { serverTiming: res.headers.get('Server-Timing'), records: data.length };
    }
    console.log(JSON.stringify({ type: 'local-http-live-db-comparison', origin: 'local-workstation', samplesMs: samples, lastSample: details,
      note: 'HEAD baseline versus working tree; same live database, no writes, not Render HTTP latency' }));
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await mongoose.disconnect();
  }
}
main().catch(error => { console.error(JSON.stringify({ type: 'benchmark-failed', name: error.name, code: error.code || null })); process.exitCode = 1; });
