import { mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { instanceStateDir } from './instance-xdg.mjs';

// Event-only native adapters journal before sending their observation. A lost
// socket event or sidecar restart can then be observed without replaying a goal.
const receiptDir = scope => scope ? join(instanceStateDir(),'sdk-chat','goal-receipts',createHash('sha256').update(scope).digest('hex')) : join(instanceStateDir(),'sdk-chat','goal-receipts');
function receiptPath(id,scope) {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('Invalid goal receipt session');
  return join(receiptDir(scope), `${id}.json`);
}
export function saveGoalReceipt(session, data) {
  if (!['claude', 'antigravity'].includes(session?.harness) || typeof data.goal !== 'string' ||
      !Number.isInteger(data.goalControlVersion) || !Number.isInteger(data.raw?.revision)) return;
  mkdirSync(receiptDir(session.scope), { recursive: true, mode: 0o700 });
  const path = receiptPath(session.id,session.scope);
  const temp = `${path}.next`;
  const fd = openSync(temp, 'w', 0o600);
  try {
    writeFileSync(fd, JSON.stringify({ ...data, nativeId: session.nativeId, harness: session.harness }));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(temp, path);
  if (process.platform !== 'win32') {
    const directory = openSync(receiptDir(session.scope), 'r');
    try { fsyncSync(directory); } finally { closeSync(directory); }
  }
}
export function readGoalReceipt(cmd) {
  let receipt;
  try { receipt = JSON.parse(readFileSync(receiptPath(cmd.sessionId,cmd.scope), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (receipt.harness !== cmd.harness || receipt.nativeId !== cmd.nativeId ||
      cmd.harness !== 'claude' && (receipt.goalControlVersion !== cmd.goalControlVersion || receipt.raw?.revision !== cmd.revision)) return null;
  if(cmd.harness==='antigravity'&&(!Number.isFinite(Date.parse(receipt.at))||
    !['agy-acp-activity','agy-acp-command-admitted','agy-acp-control','agy-acp-terminal','agy-acp-marker','agy-acp-goal-hold'].includes(receipt.raw?.source)))return null;
  if(cmd.harness==='antigravity'&&receipt.raw?.source==='agy-acp-marker'&&
    (receipt.raw.stopReason!=='end_turn'||receipt.raw.marker!==receipt.goalState||!receipt.raw.controlInputId))return null;
  if(cmd.harness==='antigravity'&&receipt.raw?.source==='agy-acp-goal-hold'&&
    (receipt.raw.stopReason!=='end_turn'||!['cancelled','complete'].includes(receipt.goalState)||!['pause','clear'].includes(receipt.raw.action)))return null;
  return receipt;
}
