import { mkdir, mkdtemp, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { descriptor, assertDiskDirectory, requestJSON } from './common.mjs';

export async function acquireLease(owner, { signal, artifactRoot = process.env.CHISO_BROWSER_ARTIFACTS } = {}) {
  if (!artifactRoot || !artifactRoot.startsWith('/') || /^\/(dev\/shm|run)(\/|$)/.test(artifactRoot))
    throw new Error('Set CHISO_BROWSER_ARTIFACTS to an absolute task directory on disk');
  if (!/^[a-zA-Z0-9_.-]{1,80}$/.test(owner || '')) throw new Error('Supply a task owner');
  const info = await descriptor();
  const call = (path, options) => requestJSON(info, path, { allowMissing: path.startsWith('release?'), ...options });
  console.error(`Shared browser: queued ${owner}`);
  const lease = await call(`acquire?owner=${encodeURIComponent(owner)}`, { signal: signal || AbortSignal.timeout(300000) });
  let closed = false;
  let failure;
  const abort = new AbortController();
  const fail = error => { failure ||= error; abort.abort(error); };
  const heartbeat = setInterval(() => { void call(`heartbeat?id=${lease.id}`).catch(fail); }, Math.min(5000, lease.leaseMs / 3));
  const close = async () => {
    if (closed) return;
    closed = true; clearInterval(heartbeat);
    await call(`release?id=${lease.id}`).catch(error => { if (!failure) console.error(`Lease cleanup: ${error.message}`); });
  };
  try {
    await mkdir(artifactRoot, { recursive: true, mode: 0o700 });
    await assertDiskDirectory(artifactRoot);
    const artifactDir = await mkdtemp(join(resolve(artifactRoot), `${owner}-`));
    console.error(`Shared browser: admitted ${owner}; artifacts ${artifactDir}`);
    return { ...lease, artifactDir, signal: abort.signal, fail, close, assertHealthy: () => { if (failure) throw failure; } };
  } catch (error) { await close(); throw error; }
}

// Cooperative limits for trusted same-user clients; not a hostile-client sandbox.
export function guardContext(context, pageLimit, onFailure) {
  const guard = page => {
    if (context.pages().length <= pageLimit) return;
    const error = new Error(`Shared browser page limit ${pageLimit} exceeded`);
    onFailure(error);
    void page.close().catch(() => {});
  };
  context.on('page', guard);
  return () => context.off('page', guard);
}
export async function withSharedContext({ owner, contextOptions = {}, ...options }, run) {
  const lease = await acquireLease(owner, options);
  let browser;
  let context;
  const disconnected = () => lease.fail(new Error('Shared browser disconnected; verification failed, no replay'));
  const closeTransport = () => { void browser?.close().catch(() => {}); };
  const monitor = setInterval(() => { void artifactBytes(lease.artifactDir).then(bytes => {
    if (bytes > Number(process.env.CHISO_BROWSER_ARTIFACT_MIB || 256) * 1024 ** 2)
      lease.fail(new Error('Task artifact limit exceeded'));
  }).catch(lease.fail); }, 2000);
  const signalExit = () => { lease.fail(new Error('Client interrupted')); closeTransport(); };
  process.once('SIGTERM', signalExit); process.once('SIGINT', signalExit);
  lease.signal.addEventListener('abort', closeTransport);
  try {
    browser = await chromium.connect(lease.endpoint);
    browser.on('disconnected', disconnected);
    context = await browser.newContext({ acceptDownloads: false, ...contextOptions });
    browser.newContext = async () => { throw new Error('One fresh context per lease; acquire another case for a second context'); };
    guardContext(context, lease.pageLimit, lease.fail);
    const result = await run({ context, artifactDir: lease.artifactDir, signal: lease.signal });
    lease.assertHealthy();
    await context.close();
    context = undefined;
    lease.assertHealthy();
    return result;
  } finally {
    clearInterval(monitor);
    await context?.close().catch(() => {});
    browser?.off('disconnected', disconnected);
    await browser?.close().catch(() => {}); // Remote close disconnects this client only.
    await lease.close();
    process.off('SIGTERM', signalExit); process.off('SIGINT', signalExit);
    lease.signal.removeEventListener('abort', closeTransport);
  }
}

export async function artifactBytes(dir) {
  let bytes = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) bytes += await artifactBytes(path);
    else if (entry.isFile()) bytes += (await stat(path)).size;
  }
  return bytes;
}
