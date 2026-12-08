import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import { importSessionToStore } from '@anthropic-ai/claude-agent-sdk';

// Read the harness's current structured transcript through its supported SDK.
// active_goal can be absent, and null also represents errors/clear. A native
// evaluator receipt establishes completion; a command acknowledgement does not.
async function nativeGoalEntriesInWorker(session) {
  let command, status;
  const store = {
    async append(key, entries) {
      if (key.sessionId !== session.nativeId || key.subpath) return;
      for (const entry of entries) {
        if (entry.isSidechain || entry.sessionId !== session.nativeId) continue;
        if (entry.type === 'system' && entry.subtype === 'local_command' && entry.commandRun?.command === 'goal') {
          command = { uuid:entry.uuid, at:entry.timestamp, args:entry.commandRun.args };
          status = undefined;
        } else if (entry.type === 'attachment' && entry.attachment?.type === 'goal_status') {
          status = {...entry.attachment,uuid:entry.uuid,at:entry.timestamp};
        }
      }
    },
    async load() { return null; },
  };
  await importSessionToStore(session.nativeId,store,{dir:session.cwd,includeSubagents:false});
  return {command,status};
}

// The SDK session store shares state with active queries in this process.
// Import through a separate reader so observation cannot wait behind the goal
// turn whose pause/control is waiting for that very observation.
async function nativeGoalEntries(session) {
 const {stdout}=await promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url),'--native-goal-entries',session.nativeId,session.cwd],{timeout:8000,maxBuffer:256<<10});
 return JSON.parse(stdout);
}

function snapshot(session, command, status, receipt) {
  if (!command?.uuid && !status?.condition) throw new Error('Native Claude goal snapshot unavailable: no structured goal receipt');
  const cleared = command?.args === 'clear' || status?.sentinel && status.met;
  const bound = receipt?.raw?.commandUUID === command?.uuid;
  const paused = cleared && bound && receipt.goalState === 'paused';
  const goal = paused ? receipt.goal : cleared ? '' : status?.condition || command.args;
  const achieved = !cleared && status?.condition === goal && status.met === true && !status.sentinel && !status.failed;
  return {goal,goalState:paused ? 'paused' : cleared ? 'cleared' : achieved ? 'complete' : status?.failed ? 'failed' : 'active',
    goalSummary:achieved ? status.reason || '' : '', goalNativeId:session.nativeId,
    goalEpoch:command?.uuid || '', at:status?.at || command.at,
    ...(bound ? {goalControlVersion:receipt.goalControlVersion} : {}),
    raw:{source:'claude-goal-transcript',revision:bound ? receipt.raw.revision : 0,
      commandUUID:command?.uuid,commandAt:command?.at,receipt:status || null}};
}

export async function bindClaudeGoal(session, binding) {
  // The acknowledgement can precede the transcript flush. Observe the same
  // native operation; never replay it to obtain a receipt.
  const deadline = Date.now()+10000;
  let lastError;
  do {
    try {
      const {command,status} = await nativeGoalEntries(session);
      if (command?.uuid && Date.parse(command.at) >= binding.issuedAt) {
        const receipt = {goal:binding.objective,goalState:binding.action === 'pause' ? 'paused' : 'active',
          goalControlVersion:binding.controlVersion,raw:{commandUUID:command.uuid,revision:binding.revision}};
        // A different command is a fresh native edit, never an editor gate.
        const matches = command.args === (binding.args || binding.objective);
        return snapshot(session,command,status,matches ? receipt : undefined);
      }
    } catch(error) { lastError=error; }
    await new Promise(resolve=>setTimeout(resolve,100));
  } while(Date.now()<deadline);
  throw new Error('Native Claude goal command receipt unavailable; inspect before retrying: '+(lastError?.message || 'command not flushed'));
}

export async function readClaudeGoal(session,receipt) {
  const {command,status}=await nativeGoalEntries(session);
  const currentReceipt = typeof receipt === 'function' ? receipt() : receipt;
  return {...snapshot(session,command,status,currentReceipt),nativeId:session.nativeId,harness:'claude'};
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--native-goal-entries') {
 const result=await nativeGoalEntriesInWorker({nativeId:process.argv[3],cwd:process.argv[4]});
 process.stdout.write(JSON.stringify(result));
}
