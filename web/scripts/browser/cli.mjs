import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { rmSync, writeSync } from 'node:fs';
import { descriptor, requestJSON, require } from './common.mjs';
import { readCompletion, writeCompletion } from './cli-state.mjs';
const session = process.env.CHISO_BROWSER_CLI_SESSION;
const config = process.env.CHISO_BROWSER_CLI_CONFIG;
const completionPath = process.env.CHISO_BROWSER_CLI_COMPLETION;
const id = process.env.CHISO_BROWSER_LEASE_ID;
const generation = Number(process.env.CHISO_BROWSER_LEASE_GENERATION);
if (!session || !config || !completionPath || !id) throw new Error('Run the CLI inside browser/run.mjs');
const args = process.argv.slice(2);
let index = 0;
const globals = new Set(['--json', '--raw', '--help', '-h', '--version', '-V']);
while (args[index]?.startsWith('-') && globals.has(args[index])) index++;
const command = args[index];
const forbiddenCommands = new Set(['attach', 'close-all', 'kill-all', 'delete-data', 'install', 'install-browser', 'show']);
const forbiddenOption = /^(--(headed|persistent|profile|config|browser|device|isolated-context|session|cdp|endpoint|extension|channel)(=|$)|-s)/;
const optionArgs = args.slice(0, args.includes('--') ? args.indexOf('--') : undefined);
if (command?.startsWith('-') || forbiddenCommands.has(command) || optionArgs.some(arg => forbiddenOption.test(arg)))
  throw new Error('Shared lease: use a separate bounded exception for this option');
const prior = readCompletion(completionPath, id, generation);
if (prior) {
  if (command === 'close' && prior.state === 'complete') { console.log('Case already closed'); process.exit(0); }
  throw new Error('Case closed; start a fresh lease');
}
writeSync(2, `Shared CLI: owned session ${session}\n`);
if (command === 'open') args.push('--config', config);
let receipt;
if (command === 'close') {
  // Explicit close is the case's completion boundary. Validate before the
  // intentional disconnect so it cannot be confused with a later crash/idle stop.
  receipt = await requestJSON(await descriptor(), `validate?id=${id}`);
  if (receipt.generation !== generation) throw new Error('Browser generation changed');
  writeCompletion(completionPath, { ...receipt, id, state: 'closing' });
}
const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js');
// POSIX exec preserves the task's PID/group and avoids a redundant CLI shim process.
if (command !== 'close' && typeof process.execve === 'function')
  process.execve(process.execPath, [process.execPath, cli, 'cli', `-s=${session}`, ...args], process.env);
const result = spawnSync(process.execPath, [cli, 'cli', `-s=${session}`, ...args], {
  stdio: 'inherit', ...(command === 'close' ? { timeout: 30000 } : {}),
});
if (result.error) console.error(result.error.message);
if (command === 'close' && result.status === 0) writeCompletion(completionPath, { ...receipt, id, state: 'complete' });
else if (command === 'close') rmSync(completionPath, { force: true });
process.exitCode = result.status ?? 1;
