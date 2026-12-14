// Trusted, same-user verification tooling. Playwright owns protocol and context cleanup.
import http from 'node:http';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { runtimeDir, descriptorPath, version, assertDiskDirectory } from './common.mjs';

const positive = (name, fallback) => {
  const value = Number(process.env[name] || fallback);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${name}`);
  return value;
};
const capacity = positive('CHISO_BROWSER_CONTEXTS', 4);
const pageLimit = positive('CHISO_BROWSER_PAGES', 2);
const idleMs = positive('CHISO_BROWSER_IDLE_MS', 60000);
const leaseMs = positive('CHISO_BROWSER_LEASE_MS', 30000);
const token = randomUUID();
await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
await assertDiskDirectory(runtimeDir);
const lockPath = join(runtimeDir, 'owner.lock');
const lock = await open(lockPath, 'wx', 0o600); // Never guess whether another owner's lock is stale.
await lock.writeFile(String(process.pid));
await lock.close();
await mkdir(join(runtimeDir, 'tmp'), { recursive: true, mode: 0o700 });
// Playwright's ephemeral profiles, downloads and videos live on disk, not /dev/shm.
process.env.TMPDIR = join(runtimeDir, 'tmp');
const leases = new Map();
const queue = [];
let browserServer;
let starting;
let recycling;
let probing;
let admitting;
let draining = false;
let stopping = false;
let idleTimer;
let generation = 0;
const log = (event, detail = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...detail }));
const reply = (res, status, value) => {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value));
};
function release(lease, reason) {
  if (!leases.delete(lease.id)) return;
  // Destroy ONLY this lease's transport. launchServer closes its connection-owned contexts.
  lease.client?.destroy();
  lease.upstream?.destroy();
  log('released', { owner: lease.owner, reason });
  pump();
}
async function ensureBrowser() {
  await recycling;
  if (browserServer) return;
  if (starting) return starting;
  starting = (async () => {
    const current = await chromium.launchServer({ headless: true, handleSIGTERM: false, args: ['--disk-cache-size=33554432', '--media-cache-size=8388608'], host: '127.0.0.1', port: 0,
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
    browserServer = current;
    generation++;
    log('browser-started', { pid: current.process().pid, generation });
    current.on('close', () => {
      if (browserServer !== current) return;
      browserServer = undefined;
      log('browser-stopped', { generation });
      for (const lease of [...leases.values()]) release(lease, 'browser-disconnected; run failed, no replay');
    });
  })().finally(() => { starting = undefined; });
  return starting;
}
async function validateBrowser(lease) {
  const current = browserServer;
  const valid = () => current && browserServer === current && leases.get(lease.id) === lease &&
    lease.generation === generation && lease.expires >= Date.now() && lease.connected &&
    !lease.client?.destroyed && !lease.upstream?.destroyed;
  if (!valid()) throw new Error('Browser lease is no longer live');
  if (probing?.browser !== current) {
    const check = { browser: current };
    check.promise = (async () => {
      const probe = await chromium.connect(current.wsEndpoint(), { timeout: 3000 });
      let timer;
      try {
        await Promise.race([
          (async () => {
            const cdp = await probe.newBrowserCDPSession();
            await cdp.send('Browser.getVersion');
            await cdp.detach();
          })(),
          new Promise((_, reject) => { timer = setTimeout(() => {
            void probe.close().catch(() => {});
            reject(new Error('Browser health check timed out'));
          }, 3000); }),
        ]);
      } finally { clearTimeout(timer); await probe.close(); }
    })().finally(() => { if (probing === check) probing = undefined; });
    probing = check;
  }
  await probing.promise;
  if (!valid()) throw new Error('Browser lease changed during validation');
}
function scheduleIdle() {
  clearTimeout(idleTimer);
  if (leases.size || queue.length || stopping) return;
  idleTimer = setTimeout(async () => {
    if (leases.size || queue.length) return;
    // Recycling closes the owned browser only when every lease has gone.
    const current = browserServer;
    if (current) {
      recycling = current.close().catch(error => log('close-error', { error: String(error) }));
      await recycling; recycling = undefined;
    }
    if (draining && !leases.size) await stop();
  }, draining ? 0 : idleMs);
}
let pumping = false;
async function pump() {
  if (pumping || stopping) return;
  pumping = true;
  clearTimeout(idleTimer);
  try {
    while (queue.length && leases.size < capacity && !draining) {
      const pending = queue.shift();
      if (pending.res.destroyed) continue;
      admitting = pending.owner;
      try {
        await ensureBrowser();
        if (pending.res.destroyed) continue;
        if (draining) { reply(pending.res, 503, { error: 'Service draining' }); continue; }
        const lease = { id: randomUUID(), owner: pending.owner, expires: Date.now() + leaseMs, connected: false, generation };
        leases.set(lease.id, lease);
        reply(pending.res, 200, { id: lease.id, endpoint: `ws://127.0.0.1:${server.address().port}/browser/${lease.id}`, pageLimit, leaseMs, generation });
        log('admitted', { owner: lease.owner, generation });
      } catch (error) { reply(pending.res, 503, { error: String(error) }); }
      finally { admitting = undefined; }
    }
  } finally { pumping = false; scheduleIdle(); }
}
const server = http.createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${token}`) return reply(res, 403, { error: 'Private verification service' });
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/status') return reply(res, 200, {
    pid: process.pid, version, browserPid: browserServer?.process().pid, generation, draining, capacity, pageLimit,
    starting: Boolean(starting), admitting,
    active: [...leases.values()].map(({ owner, expires, connected }) => ({ owner, expires, connected })),
    queued: queue.map(({ owner }) => owner),
  });
  if (req.method === 'POST' && url.pathname === '/acquire') {
    const owner = url.searchParams.get('owner');
    if (draining) return reply(res, 503, { error: 'Service draining' });
    if (!owner || !/^[a-zA-Z0-9_.-]{1,80}$/.test(owner)) return reply(res, 400, { error: 'Supply a task owner (letters, numbers, dots, dashes)' });
    if (queue.length >= 32) return reply(res, 429, { error: 'Verification queue full' });
    queue.push({ owner, res });
    log('queued', { owner });
    res.on('close', () => {
      const index = queue.findIndex(item => item.res === res);
      if (index >= 0) queue.splice(index, 1);
      scheduleIdle();
    });
    void pump();
    return;
  }
  const lease = leases.get(url.searchParams.get('id'));
  if (req.method === 'POST' && url.pathname === '/validate' && lease) {
    void validateBrowser(lease).then(
      () => reply(res, 200, { alive: true, generation: lease.generation, checkedAt: Date.now() }),
      error => reply(res, 409, { error: String(error) }),
    );
    return;
  }
  if (req.method === 'POST' && url.pathname === '/heartbeat' && lease) {
    lease.expires = Date.now() + leaseMs;
    return reply(res, 200, { alive: true });
  }
  if (req.method === 'POST' && url.pathname === '/release' && lease) {
    release(lease, 'owner released'); return reply(res, 200, { released: true });
  }
  if (req.method === 'POST' && url.pathname === '/drain') {
    draining = true;
    for (const item of queue.splice(0)) reply(item.res, 503, { error: 'Service draining' });
    reply(res, 200, { draining: true, active: leases.size });
    scheduleIdle(); return;
  }
  reply(res, 404, { error: 'Unknown or expired lease' });
});
server.on('upgrade', (req, client, head) => {
  const lease = leases.get(req.url.replace(/^\/browser\//, ''));
  if (!lease || lease.connected || !browserServer) { client.destroy(); return; }
  lease.connected = true;
  lease.client = client;
  const upstreamURL = new URL(browserServer.wsEndpoint());
  const upstream = net.connect(Number(upstreamURL.port), '127.0.0.1');
  lease.upstream = upstream;
  upstream.on('connect', () => {
    const headers = Object.entries(req.headers).filter(([name]) => name !== 'host').map(([name, value]) => `${name}: ${value}`).join('\r\n');
    upstream.write(`GET ${upstreamURL.pathname} HTTP/1.1\r\nHost: ${upstreamURL.host}\r\n${headers}\r\n\r\n`);
    if (head.length) upstream.write(head);
    client.pipe(upstream).pipe(client);
  });
  for (const socket of [client, upstream]) {
    socket.on('error', () => release(lease, 'transport error'));
    socket.on('close', () => release(lease, 'transport closed'));
  }
});
const reaper = setInterval(() => {
  for (const lease of leases.values()) if (lease.expires < Date.now()) release(lease, 'heartbeat expired');
}, Math.min(1000, leaseMs / 3));
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(reaper); clearTimeout(idleTimer);
  for (const item of queue.splice(0)) reply(item.res, 503, { error: 'Service stopped' });
  for (const lease of [...leases.values()]) release(lease, 'service stopped');
  await starting?.catch(() => {});
  await browserServer?.close().catch(() => {});
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  const info = JSON.parse(await readFile(descriptorPath, 'utf8').catch(() => '{}'));
  if (info.token === token) await rm(descriptorPath, { force: true });
  await rm(lockPath, { force: true });
  log('service-stopped');
}
process.once('SIGINT', () => void stop());
process.on('SIGTERM', () => {
  // Signals drain active owners too; normal operators use /drain instead.
  draining = true;
  for (const item of queue.splice(0)) reply(item.res, 503, { error: 'Service draining' });
  scheduleIdle();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
await writeFile(descriptorPath, JSON.stringify({ pid: process.pid, url: `http://127.0.0.1:${server.address().port}`, token, version }), { mode: 0o600 });
log('service-ready', { pid: process.pid, version, capacity, pageLimit });
scheduleIdle();
