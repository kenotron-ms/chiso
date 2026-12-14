// Hold one lease across a whole agent CLI script or interactive shell.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLease, artifactBytes } from './client.mjs';
import { require } from './common.mjs';
const args = process.argv.slice(2);
const separator = args.indexOf('--');
if (args[0] !== '--owner' || separator !== 2 || !args[3])
  throw new Error('Usage: node scripts/browser/run.mjs --owner TASK -- bash task.sh');
const lease = await acquireLease(args[1]);
const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js');
const session = `shared-${lease.id}`;
let child;
let monitor;
let failure;
const stopChild = error => { failure ||= error; child?.kill('SIGTERM'); };
const interrupted = () => stopChild(new Error('Client interrupted'));
process.once('SIGTERM', interrupted); process.once('SIGINT', interrupted);
lease.signal.addEventListener('abort', () => stopChild(lease.signal.reason));
try {
  const configPath = join(lease.artifactDir, 'cli.config.json');
  const guard = fileURLToPath(new URL('./cli-page-guard.cjs', import.meta.url));
  const adapter = fileURLToPath(new URL('./cli.mjs', import.meta.url));
  await writeFile(configPath, JSON.stringify({ browser: { browserName: 'chromium', remoteEndpoint: lease.endpoint,
    contextOptions: { acceptDownloads: false }, initPage: [guard] }, outputDir: lease.artifactDir }), { mode: 0o600 });
  await writeFile(join(lease.artifactDir, 'playwright-cli'), `#!/usr/bin/env node\nimport(${JSON.stringify(adapter)});\n`, { mode: 0o700 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('PLAYWRIGHT_MCP_')));
  // Interactive bash startup files can replace PATH and silently bypass the adapter.
  const commandArgs = basename(args[3]) === 'bash' ? ['--noprofile', '--norc', ...args.slice(4)] : args.slice(4);
  child = spawn(args[3], commandArgs, { stdio: 'inherit', env: { ...env,
    PATH: `${lease.artifactDir}:${process.env.PATH}`, CHISO_BROWSER_PAGE_LIMIT: String(lease.pageLimit),
    CHISO_BROWSER_CLI_SESSION: session, CHISO_BROWSER_CLI_CONFIG: configPath,
    CHISO_BROWSER_ENDPOINT: lease.endpoint, CHISO_BROWSER_ARTIFACT_DIR: lease.artifactDir } });
  const quota = Number(process.env.CHISO_BROWSER_ARTIFACT_MIB || 256) * 1024 ** 2;
  monitor = setInterval(() => { void artifactBytes(lease.artifactDir).then(bytes => {
    if (bytes > quota) stopChild(new Error(`Task artifact limit ${quota} bytes exceeded`));
  }).catch(stopChild); }, 2000);
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  if (failure) throw failure;
  lease.assertHealthy();
  process.exitCode = code ?? 1;
} finally {
  clearInterval(monitor);
  if (child) await promisify(execFile)(process.execPath, [cli, 'cli', `-s=${session}`, 'close'], { timeout: 15000 })
    .catch(error => console.error(`CLI close: ${error.message}`));
  await lease.close();
  process.off('SIGTERM', interrupted); process.off('SIGINT', interrupted);
}
