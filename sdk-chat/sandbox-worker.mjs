// A container entry point for the existing native Codex adapter. This observes
// the native goal; it never sends continuation prompts or implements a goal loop.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, symlinkSync } from 'node:fs';
import readline from 'node:readline';
import { CodexStream, stopCodexRuntime } from './codex-stream.mjs';
import { agentCommand } from './agent-command.mjs';

const root = '/state';
mkdirSync(root, { recursive: true });
const statusPath = `${root}/status.json`;
let status = existsSync(statusPath) ? JSON.parse(readFileSync(statusPath, 'utf8')) : { phase: 'created' };
function save(values) {
  status = { ...status, ...values, updatedAt: new Date().toISOString() };
  writeFileSync(`${statusPath}.new`, JSON.stringify(status), { mode: 0o600 });
  renameSync(`${statusPath}.new`, statusPath);
}
let stopped = false;
async function finish(phase, reason = '') {
  if (stopped) return;
  stopped = true;
  save({ phase, reason });
  await stopCodexRuntime().catch(() => {});
  process.exit(phase === 'complete' || phase === 'ready' ? 0 : 1);
}
process.on('SIGTERM', () => void finish('cancelled', 'Container stopped'));
process.on('SIGINT', () => void finish('cancelled', 'Container stopped'));
process.on('uncaughtException', error => { if (process.argv.includes('--check')) console.error(String(error)); void finish('failed', 'Worker failed'); });
process.on('unhandledRejection', error => { if (process.argv.includes('--check')) console.error(String(error)); void finish('failed', 'Native runtime failed'); });

if (process.argv.includes('--check')) {
  setTimeout(() => void finish('unsupported', 'Native goal capability unavailable'), 20000);
  mkdirSync('/state/codex', { recursive: true });
  agentCommand('codex-code-mode-host', 'CHISO_SANDBOX_CODE_MODE_HOST_COMMAND');
  agentCommand('codex-exec-server', 'CHISO_SANDBOX_EXEC_SERVER_COMMAND');
  const adapter = new CodexStream({ id: 'readiness', cwd: '/work' }, () => {}, null, true);
  await adapter.ready;
  try {
    await adapter.request('thread/goal/get', { threadId: '00000000-0000-0000-0000-000000000000' });
    throw new Error('Unexpected native goal response');
  } catch (error) {
    // A native unknown-thread response proves dispatch to this actual method.
    if (!/thread.*not found|thread.*does not exist|unknown thread|no rollout found/i.test(error.message)) {
      console.error('Native goal capability unavailable');
      await finish('unsupported', 'Native goal capability unavailable');
    }
  }
  console.log(JSON.stringify({ nativeGoal: true, harness: 'codex', workerProtocol: 1 }));
  await finish('ready');
} else {
  // Bound even the credential handoff gap if the coordinator disappears before
  // stdin delivery. This timer belongs to the container, not its attach client.
  const jobSeconds = Number(process.env.CHISO_JOB_SECONDS);
  if (!Number.isSafeInteger(jobSeconds) || jobSeconds < 30 || jobSeconds > 1800) throw new Error('Missing job bound');
  setTimeout(() => void finish('failed', 'Deadline reached'), jobSeconds * 1000);
  const lines = readline.createInterface({ input: process.stdin });
  const first = await new Promise(resolve => { lines.once('line', resolve); lines.once('close', () => resolve('')); });
  lines.close();
  const input = JSON.parse(first);
  if (!input.apiKey || !input.goal || !input.operationId || !Number.isSafeInteger(input.deadlineSeconds))
    throw new Error('Missing worker input');
  if (status.operationId && (status.operationId !== input.operationId || status.goal !== input.goal))
    throw new Error('Worker identity changed');
  if (['complete', 'failed', 'blocked', 'cancelled', 'unsupported'].includes(status.phase)) process.exit(0);
  // The sole credential is transported over stdin, kept on tmpfs, and omitted
  // from state, Docker arguments/env, logs, image layers and returned artifacts.
  mkdirSync('/run/secrets/codex', { recursive: true });
  writeFileSync('/run/secrets/codex/auth.json', JSON.stringify({ OPENAI_API_KEY: input.apiKey }), { mode: 0o600 });
  delete input.apiKey;
  mkdirSync('/state/codex', { recursive: true });
  if (!existsSync('/state/codex/auth.json')) symlinkSync('/run/secrets/codex/auth.json', '/state/codex/auth.json');
  process.env.CODEX_HOME = '/state/codex';
  const deadline = status.deadline || Date.now() + input.deadlineSeconds * 1000;
  save({ operationId: input.operationId, goal: input.goal, deadline, phase: 'initializing' });
  setTimeout(() => void finish('failed', 'Deadline reached'), Math.max(1, deadline - Date.now()));
  let nativeComplete = false;
  let turnActive = false;
  const session = { id: input.operationId, cwd: '/work', nativeId: status.nativeId || '',
    model: input.model, effort: input.effort, permission: 'danger-full-access', sourceFolders: [],
    developerInstructions: 'Work only in /work. Use the native goal until the filed outcome is achieved. Do not access credentials, /state, /run/secrets or other projects. No external messages, publication or infrastructure changes. Mark the native goal complete only after inspecting the declared output files.' };
  const adapter = new CodexStream(session, (_id, type, event) => {
    if (type === 'assistant.delta') save({ reportedOutcome: ((status.reportedOutcome || '') + (event.text || '')).slice(-4096) });
    if (type === 'session.started') save({ nativeId: event.nativeId });
    if (type === 'turn.started') { turnActive = true; save({ phase: 'running' }); }
    if (type === 'goal.progress' || type === 'goal.snapshot') {
      if (event.goal && event.goal !== input.goal) { void finish('failed', 'Native goal changed'); return; }
      nativeComplete = event.goalState === 'complete';
      save({ nativeState: event.goalState });
      if (event.goalState === 'blocked' || event.goalState === 'usageLimited' || event.goalState === 'budgetLimited')
        void finish('blocked', 'Native goal requires attention');
      if (nativeComplete && !turnActive) void finish('complete');
    }
    if (type === 'turn.completed') { turnActive = false; if (nativeComplete) void finish('complete'); }
    if (type === 'question.requested') { save({ questions: event.raw?.questions || [] }); void finish('blocked', 'Native goal requires an answer'); }
  }, () => { if (!stopped) void finish('failed', 'Native runtime failed'); });
  await adapter.ready;
  const observed = await adapter.readGoal();
  if (status.goalDispatched) {
    // An uncertain set is reconciled on the same native thread, never replayed.
    if (observed.goal !== input.goal) await finish('blocked', 'Inspect the original native goal receipt');
    else if (observed.goalState === 'complete') await finish('complete');
    else if (observed.goalState !== 'active') await finish('blocked', 'Native goal requires attention');
  } else {
    save({ goalDispatched: true, phase: 'dispatching', nativeId: session.nativeId });
    await adapter.goal('set', input.goal);
  }
}
