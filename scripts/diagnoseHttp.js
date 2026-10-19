// Anonymous public reads only; never print the configured URL or response body.
const fs = require('node:fs');
const http2 = require('node:http2');
const { performance } = require('node:perf_hooks');
const envPath = require('node:path').join(__dirname, '../../barberbook-pro/.env');
const env = fs.existsSync(envPath) ? require('dotenv').parse(fs.readFileSync(envPath)) : {};
const configuredURL = process.env.DIAGNOSTIC_API_URL || env.VITE_API_URL;
if (!configuredURL) { console.error('Set DIAGNOSTIC_API_URL to the public API origin.'); process.exit(1); }
const origin = new URL(configuredURL).origin;
const start = performance.now();
const client = http2.connect(origin);
client.setTimeout(15000, () => client.destroy());
client.on('error', error => { console.error(JSON.stringify({ type: 'http-probe-error', code: error.code || 'unknown' })); process.exitCode = 1; });
client.once('remoteSettings', settings => console.log(JSON.stringify({ type: 'http2-settings', maxConcurrentStreams: settings.maxConcurrentStreams })));
client.once('connect', async () => {
  console.log(JSON.stringify({ type: 'http-connection', origin: 'local-workstation', alpn: client.socket.alpnProtocol, connectionMs: Math.round(performance.now() - start) }));
  async function read(path, label) {
    const at = performance.now();
    return new Promise((resolve, reject) => {
      const req = client.request({ ':path': path }); let headers, bytes = 0;
      req.on('response', value => { headers = value; }); req.on('data', chunk => { bytes += chunk.length; });
      req.on('error', reject); req.on('end', () => {
        console.log(JSON.stringify({ type: 'http-probe', endpoint: label, ms: Math.round(performance.now() - at), status: headers?.[':status'],
          serverTiming: headers?.['server-timing'], bytes, reusedConnection: true })); resolve();
      }); req.end();
    });
  }
  try { await read('/health', 'health'); await read('/api/barbers?activeOnly=true', 'public-barbers');
    await Promise.all([read('/health', 'parallel-health'), read('/api/barbers?activeOnly=true', 'parallel-barbers')]);
  } catch (error) { console.error(JSON.stringify({ type: 'http-probe-error', code: error.code || 'unknown' })); process.exitCode = 1; }
  finally { client.close(); }
});
