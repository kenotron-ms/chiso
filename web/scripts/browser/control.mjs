import { spawn } from 'node:child_process';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runtimeDir, control } from './common.mjs';
const command = process.argv[2];
if (command === 'start') {
  try { console.log(JSON.stringify(await control('status'), null, 2)); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
    const log = await open(join(runtimeDir, 'service.log'), 'a', 0o600);
    const child = spawn(process.execPath, ['--max-old-space-size=128', '--max-semi-space-size=1', fileURLToPath(new URL('./service.mjs', import.meta.url))], {
      detached: true, stdio: ['ignore', log.fd, log.fd], env: process.env,
    }); // Only descriptors 0/1/2 cross this spawn; inherited flock descriptors do not.
    let startError; child.once('error', error => { startError = error; });
    child.unref(); await log.close();
    let ready;
    for (let attempt = 0; attempt < 300; attempt++) {
      if (startError) throw startError;
      if (child.exitCode !== null) throw new Error(`Service exited ${child.exitCode}; inspect ${join(runtimeDir, 'service.log')}`);
      try { ready = await control('status'); break; } catch { await new Promise(resolve => setTimeout(resolve, 200)); }
    }
    if (!ready) throw new Error(`Service startup remains unconfirmed; reconcile the recorded PID and descriptor before retrying. Inspect ${join(runtimeDir, 'service.log')} and owner.lock; do not blindly remove a live owner's lock.`);
    console.log(JSON.stringify(ready, null, 2));
  }
} else if (command === 'status' || command === 'drain') console.log(JSON.stringify(await control(command), null, 2));
else throw new Error('Usage: node scripts/browser/control.mjs start|status|drain');
