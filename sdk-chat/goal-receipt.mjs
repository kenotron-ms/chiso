import { mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instanceStateDir } from './instance-xdg.mjs';

// Event-only native adapters journal before sending their observation. A lost
// socket event or sidecar restart can then be observed without replaying a goal.
const receiptDir = () => join(instanceStateDir(), 'sdk-chat', 'goal-receipts');
function receiptPath(id) {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('Invalid goal receipt session');
  return join(receiptDir(), `${id}.json`);
}
export function saveGoalReceipt(session, data) {
  if (!['claude', 'antigravity'].includes(session?.harness) || typeof data.goal !== 'string' ||
      !Number.isInteger(data.goalControlVersion) || !Number.isInteger(data.raw?.revision)) return;
  mkdirSync(receiptDir(), { recursive: true, mode: 0o700 });
  const path = receiptPath(session.id);
  const temp = `${path}.next`;
  const fd = openSync(temp, 'w', 0o600);
  try {
    writeFileSync(fd, JSON.stringify({ ...data, nativeId: session.nativeId, harness: session.harness }));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(temp, path);
  if (process.platform !== 'win32') {
    const directory = openSync(receiptDir(), 'r');
    try { fsyncSync(directory); } finally { closeSync(directory); }
  }
}
export function readGoalReceipt(cmd) {
  let receipt;
  try { receipt = JSON.parse(readFileSync(receiptPath(cmd.sessionId), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (receipt.harness !== cmd.harness || receipt.nativeId !== cmd.nativeId ||
      cmd.harness !== 'claude' && (receipt.goalControlVersion !== cmd.goalControlVersion || receipt.raw?.revision !== cmd.revision)) return null;
  return receipt;
}
