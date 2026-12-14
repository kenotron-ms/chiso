import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { acquireLease, artifactLimitBytes, checkArtifactBudget } from './lease.mjs';
export { acquireLease, artifactLimitBytes, checkArtifactBudget, artifactBytes } from './lease.mjs';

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
  const limit = artifactLimitBytes();
  const lease = await acquireLease(owner, options);
  let browser;
  let context;
  let result;
  let failure;
  const videos = [];
  let savedVideos = false;
  const saveVideos = async () => {
    if (savedVideos || !videos.length) return;
    savedVideos = true;
    const directory = join(lease.artifactDir, 'video');
    await mkdir(directory, { recursive: true });
    for (const [index, video] of videos.entries()) {
      await video.saveAs(join(directory, `${index + 1}.webm`));
      await video.delete(); // Remove the server-side temporary copy after delivery.
    }
  };
  let monitorWork = Promise.resolve();
  let polling = false;
  const disconnected = () => lease.fail(new Error('Shared browser disconnected; verification failed, no replay'));
  const closeTransport = () => { void browser?.close().catch(() => {}); };
  const monitor = setInterval(() => {
    if (polling) return;
    polling = true;
    monitorWork = checkArtifactBudget(lease.artifactDir, limit).catch(lease.fail).finally(() => { polling = false; });
  }, 2000);
  const signalExit = () => { lease.fail(new Error('Client interrupted')); closeTransport(); };
  process.once('SIGTERM', signalExit); process.once('SIGINT', signalExit);
  lease.signal.addEventListener('abort', closeTransport);
  try {
    browser = await chromium.connect(lease.endpoint);
    browser.on('disconnected', disconnected);
    lease.assertHealthy();
    const ownedOptions = { acceptDownloads: false, ...contextOptions };
    if (ownedOptions.recordVideo) ownedOptions.recordVideo = { ...ownedOptions.recordVideo, dir: join(lease.artifactDir, 'video') };
    if (ownedOptions.recordHar) ownedOptions.recordHar = { ...ownedOptions.recordHar, path: join(lease.artifactDir, 'network.har') };
    context = await browser.newContext(ownedOptions);
    lease.assertHealthy();
    if (ownedOptions.recordVideo) context.on('page', page => { if (page.video()) videos.push(page.video()); });
    browser.newContext = async () => { throw new Error('One fresh context per lease; acquire another case for a second context'); };
    guardContext(context, lease.pageLimit, lease.fail);
    lease.assertHealthy();
    result = await run({ context, artifactDir: lease.artifactDir, signal: lease.signal });
    lease.assertHealthy();
    await context.close();
    context = undefined;
    await saveVideos(); // Remote videos require an explicit local save after closure.
    await lease.validate();
  } catch (error) { failure = error; }
  finally {
    try { await context?.close(); } catch (error) { failure ||= error; }
    try { await saveVideos(); } catch (error) { failure ||= error; }
    await lease.stopHeartbeat();
    browser?.off('disconnected', disconnected);
    try { await browser?.close(); } catch (error) { failure ||= error; }
    clearInterval(monitor); await monitorWork;
    try { await checkArtifactBudget(lease.artifactDir, limit); } catch (error) { failure ||= error; }
    await lease.close();
    process.off('SIGTERM', signalExit); process.off('SIGINT', signalExit);
    lease.signal.removeEventListener('abort', closeTransport);
  }
  lease.assertHealthy();
  if (failure) throw failure;
  return result;
}
