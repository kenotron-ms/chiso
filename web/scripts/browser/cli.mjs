import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { require } from './common.mjs';
const session = process.env.CHISO_BROWSER_CLI_SESSION;
const config = process.env.CHISO_BROWSER_CLI_CONFIG;
if (!session || !config) throw new Error('Run the CLI inside browser/run.mjs');
const args = process.argv.slice(2);
const forbidden = /^(--(headed|persistent|profile|config|browser|device|isolated-context)|attach$|close-all$|kill-all$|delete-data$|install$|install-browser$|show$|-s[= ]|--session)/;
if (args.some(arg => forbidden.test(arg)))
  throw new Error('Shared lease: use a separate bounded exception for this option');
console.error(`Shared CLI: owned session ${session}`);
if (args[0] === 'open') args.push('--config', config);
const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js');
const result = spawnSync(process.execPath, [cli, 'cli', `-s=${session}`, ...args], { stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
