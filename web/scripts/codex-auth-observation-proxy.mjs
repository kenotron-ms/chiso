// Integration fixture: hold one completed native credential observation.
// Payloads stay in memory and pass through unchanged; only receipts are saved.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [command, ...args] = process.argv.slice(2);
const protocol = args.includes('app-server');
const child = spawn(command, args, { stdio: protocol ? ['pipe', 'pipe', 'inherit'] : 'inherit' });
let inspector = false, admission = false, held;
const methods = new Map();
const control = process.env.CHISO_RUNTIME_VERIFY_AUTH_CONTROL;
if (protocol) {
  createInterface({ input: process.stdin }).on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message.method === 'initialize') {
        inspector = message.params?.clientInfo?.name === 'chiso-auth-inspection';
        admission = message.params?.clientInfo?.version === '1-admission-send';
      }
      if (message.id !== undefined) methods.set(message.id, message.method);
    } catch { /* Native owns protocol validation. */ }
    child.stdin.write(line + '\n');
  }).on('close', () => child.stdin.end());
  createInterface({ input: child.stdout }).on('line', line => {
    try {
      const message = JSON.parse(line), method = methods.get(message.id);
      methods.delete(message.id);
      const active = message.result?.sessions?.some(session => session.isActive && session.sessionId === message.result.activeSessionId && session.userId && session.selectedWorkspaceAccountId);
      const final = method === 'accountSession/list' && active || method === 'getAuthStatus' && message.result?.authMethod === 'apikey' && message.result.authToken;
      if (inspector && admission && final && message.result && control && existsSync(join(control, 'hold'))) {
        try {
          renameSync(join(control, 'hold'), join(control, 'claimed'));
          held = line;
          writeFileSync(join(control, 'held.json'), JSON.stringify({ actualNativeResult: true, method, version:'1-admission-send', pid: process.pid }));
          return;
        } catch { /* Another inspector claimed the fixture. */ }
      }
    } catch { /* Preserve the exact native line. */ }
    process.stdout.write(line + '\n');
  });
}
const timer = setInterval(() => {
  if (held && existsSync(join(control, 'release'))) { process.stdout.write(held + '\n'); held = undefined; }
}, 20);
child.on('error', () => { clearInterval(timer); process.exit(1); });
child.on('exit', (code, signal) => {
  clearInterval(timer);
  if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); }
  else process.exit(code ?? 1);
});
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
