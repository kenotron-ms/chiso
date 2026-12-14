// Hold one lease across a whole agent CLI script or interactive shell.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLease, artifactLimitBytes, checkArtifactBudget } from './lease.mjs';
import { readCompletion } from './cli-state.mjs';
import { ownedTaskGroup } from './task-group.mjs';
import { require } from './common.mjs';
const args = process.argv.slice(2);
const separator = args.indexOf('--');
if (args[0] !== '--owner' || separator !== 2 || !args[3])
  throw new Error('Usage: node scripts/browser/run.mjs --owner TASK -- bash task.sh');
if (process.platform === 'win32') throw new Error('Shared CLI task groups require POSIX');
const limit = artifactLimitBytes();
const lease = await acquireLease(args[1]);
const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js');
const session = `shared-${lease.id}`;
const completionPath = join(lease.artifactDir, 'cli-completed.json');
const completed = () => readCompletion(completionPath, lease.id, lease.generation);
let child;
let group;
let failure;
let monitor;
let monitorWork = Promise.resolve();
let polling = false;
let code = 1;
const stopTask = () => group?.stop() || Promise.resolve();
const stopChild = error => { failure ||= error; void stopTask().catch(error => { failure ||= error; }); };
const interrupted = () => stopChild(new Error('Client interrupted'));
process.once('SIGTERM', interrupted); process.once('SIGINT', interrupted);
const leaseLost = () => {
  // A service-backed explicit close already ended the case intentionally.
  if (completed()) return;
  stopChild(lease.signal.reason);
};
lease.signal.addEventListener('abort', leaseLost);
try {
  const configPath = join(lease.artifactDir, 'cli.config.json');
  const guard = fileURLToPath(new URL('./cli-page-guard.cjs', import.meta.url));
  const adapter = fileURLToPath(new URL('./cli.mjs', import.meta.url));
  await writeFile(configPath, JSON.stringify({ browser: { browserName: 'chromium', remoteEndpoint: lease.endpoint,
    contextOptions: { acceptDownloads: false }, initPage: [guard] }, outputDir: lease.artifactDir }), { mode: 0o600 });
  await writeFile(join(lease.artifactDir, 'playwright-cli'), `#!/usr/bin/env node\nimport(${JSON.stringify(adapter)});\n`, { mode: 0o700 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !name.startsWith('PLAYWRIGHT_MCP_') && !name.startsWith('BASH_FUNC_') && !['BASH_ENV', 'ENV'].includes(name)));
  const commandArgs = basename(args[3]) === 'bash' ? ['--noprofile', '--norc', '+H', ...args.slice(4)] : args.slice(4);
  if (failure) throw failure;
  lease.assertHealthy();
  child = spawn(args[3], commandArgs, { detached: true, stdio: 'inherit', env: { ...env,
    PATH: `${lease.artifactDir}:${process.env.PATH}`, CHISO_BROWSER_PAGE_LIMIT: String(lease.pageLimit),
    CHISO_BROWSER_CLI_SESSION: session, CHISO_BROWSER_CLI_CONFIG: configPath,
    CHISO_BROWSER_CLI_COMPLETION: completionPath, CHISO_BROWSER_LEASE_ID: lease.id,
    CHISO_BROWSER_LEASE_GENERATION: String(lease.generation),
    HISTFILE: '/dev/null', HISTSIZE: '0', HISTFILESIZE: '0',
    CHISO_BROWSER_ENDPOINT: lease.endpoint, CHISO_BROWSER_ARTIFACT_DIR: lease.artifactDir } });
  group = ownedTaskGroup(child);
  monitor = setInterval(() => {
    const ending = completed();
    if (lease.signal.aborted && (!ending || (ending.state === 'closing' && Date.now() - ending.checkedAt > 35000)))
      stopChild(lease.signal.reason);
    if (polling) return;
    polling = true;
    monitorWork = checkArtifactBudget(lease.artifactDir, limit).catch(stopChild).finally(() => { polling = false; });
  }, 2000);
  code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  if ((await group.members()).length) failure ||= new Error('Task left running child commands');
  if (!failure && code === 0 && completed()?.state !== 'complete') await lease.validate();
} catch (error) { failure ||= error; }
finally {
  try { await stopTask(); } catch (error) { failure ||= error; }
  await lease.stopHeartbeat();
  if (child && completed()?.state !== 'complete') try {
    await promisify(execFile)(process.execPath, [cli, 'cli', `-s=${session}`, 'close'], { timeout: 15000 });
  } catch (error) { failure ||= new Error(`CLI close failed: ${error.message}`); }
  clearInterval(monitor); await monitorWork;
  try { await checkArtifactBudget(lease.artifactDir, limit); } catch (error) { failure ||= error; }
  await lease.close();
  process.off('SIGTERM', interrupted); process.off('SIGINT', interrupted);
  lease.signal.removeEventListener('abort', leaseLost);
}
if (failure) throw failure;
process.exitCode = code ?? 1;
