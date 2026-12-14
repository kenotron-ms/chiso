import { mkdir, mkdtemp, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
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
  let heartbeatWork = Promise.resolve();
  let pinging = false;
  const abort = new AbortController();
  const fail = error => { failure ||= error; abort.abort(error); };
  const heartbeat = setInterval(() => {
    if (pinging) return;
    pinging = true;
    heartbeatWork = call(`heartbeat?id=${lease.id}`).catch(fail).finally(() => { pinging = false; });
  }, Math.min(5000, lease.leaseMs / 3));
  const stopHeartbeat = async () => { clearInterval(heartbeat); await heartbeatWork; };
  const assertHealthy = () => { if (failure) throw failure; };
  const validate = async () => {
    assertHealthy();
    const receipt = await call(`validate?id=${lease.id}`);
    assertHealthy();
    return receipt;
  };
  const close = async () => {
    if (closed) return;
    closed = true; await stopHeartbeat();
    await call(`release?id=${lease.id}`).catch(error => { if (!failure) console.error(`Lease cleanup: ${error.message}`); });
  };
  try {
    await mkdir(artifactRoot, { recursive: true, mode: 0o700 });
    await assertDiskDirectory(artifactRoot);
    const artifactDir = await mkdtemp(join(resolve(artifactRoot), `${owner}-`));
    console.error(`Shared browser: admitted ${owner}; artifacts ${artifactDir}`);
    return { ...lease, artifactDir, signal: abort.signal, fail, close, stopHeartbeat, validate, assertHealthy };
  } catch (error) { await close(); throw error; }
}

export function artifactLimitBytes() {
  const value = Math.floor(Number(process.env.CHISO_BROWSER_ARTIFACT_MIB || 256) * 1024 ** 2);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('CHISO_BROWSER_ARTIFACT_MIB must be positive and finite');
  return value;
}
export async function checkArtifactBudget(dir, limit = artifactLimitBytes()) {
  const bytes = await artifactBytes(dir);
  if (bytes > limit) throw new Error(`Task artifact limit ${limit} bytes exceeded (${bytes})`);
  return bytes;
}
export async function artifactBytes(dir) {
  let bytes = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    try {
      if (entry.isDirectory()) bytes += await artifactBytes(path);
      else if (entry.isFile()) bytes += (await stat(path)).size;
    } catch (error) { if (error.code !== 'ENOENT') throw error; } // Atomic output renames may race a polling pass.
  }
  return bytes;
}
