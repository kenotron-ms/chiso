import { importSessionToStore } from '@anthropic-ai/claude-agent-sdk';

// The SDK stream can omit active_goal, and a null active_goal also represents
// errors and explicit clears. The native transcript's non-sentinel goal_status
// is the evaluator receipt; read it through the SDK's local transcript API.
async function nativeGoalEntries(session) {
  let command;
  let status;
  const store = {
    async append(key, entries) {
      if (key.sessionId !== session.nativeId || key.subpath) return;
      for (const entry of entries) {
        if (entry.isSidechain || entry.sessionId !== session.nativeId) continue;
        if (entry.type === 'system' && entry.subtype === 'local_command' && entry.commandRun?.command === 'goal') {
          command = { uuid: entry.uuid, at: entry.timestamp, args: entry.commandRun.args };
          status = undefined;
        } else if (entry.type === 'attachment' && entry.attachment?.type === 'goal_status') {
          status = { ...entry.attachment, uuid: entry.uuid, at: entry.timestamp };
        }
      }
    },
    async load() { return null; },
  };
  await importSessionToStore(session.nativeId, store, { dir: session.cwd, includeSubagents: false });
  return { command, status };
}
function snapshot(binding, command, status) {
  const goal = binding.objective;
  const matches = status?.condition === goal;
  const achieved = matches && status.met === true && !status.sentinel && !status.failed;
  return { goal, goalState: achieved ? 'complete' : matches && status.failed ? 'failed'
      : matches && status.sentinel && status.met ? 'cleared' : 'active',
    goalSummary: achieved ? status.reason || '' : '',
    goalControlVersion: binding.controlVersion,
    raw: { source: 'claude-goal-transcript', revision: binding.revision,
      commandUUID: command.uuid, commandAt: command.at, receipt: status || null } };
}
export async function bindClaudeGoal(session, binding) {
  // local_command_run can reach the SDK before the native transcript writer
  // flushes its first batch. Observe that same command; never invoke it again.
  const deadline = Date.now() + 10000;
  let lastError;
  do {
    try {
      const { command, status } = await nativeGoalEntries(session);
      if (command?.uuid && Date.parse(command.at) >= binding.issuedAt) {
        if (command.args !== binding.objective) throw new Error('Native Claude goal changed during activation');
        return snapshot(binding, command, status);
      }
    } catch (error) { lastError = error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error('Native Claude goal command transcript receipt unavailable; inspect before retrying: ' + (lastError?.message || 'command not flushed'));
}
export async function readClaudeGoal(session, receipt) {
  const { command, status } = await nativeGoalEntries(session);
  if (!command?.uuid || command.uuid !== receipt.raw.commandUUID || command.args !== receipt.goal)
    throw new Error('Native Claude goal command changed after the authorized activation');
  return { ...snapshot({ objective: receipt.goal, controlVersion: receipt.goalControlVersion,
    revision: receipt.raw.revision }, command, status), nativeId: session.nativeId, harness: 'claude' };
}
