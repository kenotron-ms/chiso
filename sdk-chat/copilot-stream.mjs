import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { CopilotClient } from '@github/copilot-sdk';
import { connectorServers } from './acp-stream.mjs';
import { acknowledgeInboxReminder, readInboxReminder } from './inbox-reminder.mjs';
import { chisoEnv, instanceStateDir } from './instance-xdg.mjs';

const dataDir = join(instanceStateDir(), 'sdk-chat');
let sharedClient;
let observedGeneration=0;
export function observeCopilotRuntime() {
 return {harness:'copilot',state:sharedClient?(healthTimer?'running':'starting'):'stopped',generation:sharedClient?String(observedGeneration):''};
}
let sharedReady;
let sharedStopping = Promise.resolve();
const adapters = new Set();
const sessionLifecycles = new Map();
let healthTimer;
let checkingHealth = false;

// The SDK server owns one loaded session per ID. A temporary reader must not
// disconnect that ID while an interactive adapter is attaching to it.
async function withCopilotSessionLifecycle(id, operation) {
  const previous = sessionLifecycles.get(id) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  sessionLifecycles.set(id, current);
  await previous;
  try { return await operation(); }
  finally {
    release();
    if (sessionLifecycles.get(id) === current) sessionLifecycles.delete(id);
  }
}

function failCopilotClient(client, error) {
  if (sharedClient !== client) return;
  sharedClient = undefined;
  sharedReady = undefined;
  clearInterval(healthTimer);
  healthTimer = undefined;
  for (const adapter of [...adapters]) adapter.onExit(error);
  sharedStopping = client.stop().catch(() => {});
}

function monitorCopilotClient(client) {
  if (healthTimer) return;
  healthTimer = setInterval(async () => {
    if (checkingHealth || sharedClient !== client || ![...adapters].some(adapter => adapter.session.busy)) return;
    checkingHealth = true;
    try { await client.ping(); }
    catch (error) { failCopilotClient(client, error); }
    finally { checkingHealth = false; }
  }, 2000);
  healthTimer.unref();
}

function copilotClient() {
  if (!sharedReady) {
    sharedReady = sharedStopping.then(async () => {
      const client = new CopilotClient({ baseDirectory: join(dataDir, 'copilot') });
      sharedClient = client; observedGeneration++;
      try {
        await client.start();
        monitorCopilotClient(client);
        return client;
      } catch (error) {
        if (sharedClient === client) { sharedClient = undefined; sharedReady = undefined; }
        sharedStopping = client.stop().catch(() => {});
        await sharedStopping;
        throw error;
      }
    });
  }
  return sharedReady;
}

export async function copilotAuthenticated() {
  const status = await (await copilotClient()).getAuthStatus();
  return status.isAuthenticated === true;
}

export async function stopCopilotClient() {
  const ready = sharedReady;
  sharedReady = undefined;
  clearInterval(healthTimer);
  healthTimer = undefined;
  await ready?.catch(() => {});
  const client = sharedClient;
  sharedClient = undefined;
  if (client) await client.stop();
  await sharedStopping;
}

export class CopilotStream {
  constructor(session, emit, onDead) {
    this.session = session;
    this.goalSourceId = randomUUID();
    this.goalObservationSequence = 0;
    this.emit = (id,type,data = {}) => emit(id,type,type === 'session.started' ? {...data,goalSourceId:this.goalSourceId} : data);
    this.onDead = onDead;
    this.seenText = new Map();
    this.usageCalls = new Map();
    this.inputIds = [];
    this.interactionId = '';
    this.generationId = '';
    this.nativeTurnStarted = false;
    this.goalControlPending = false;
    this.ready = this.initialize().catch(error => { adapters.delete(this); throw error; });
  }

  async initialize() {
    this.client = await copilotClient();
    adapters.add(this);
    try { await this.client.ping(); }
    catch (error) { failCopilotClient(this.client, error); throw error; }
    const bin = chisoEnv('MUXTERM_CHAT_MCP_BIN');
    const mcpServers = Object.fromEntries((this.session.catalog ? [] : connectorServers(bin, this.session.originFile)).map(server =>
      [server.name, { type: 'stdio', command: server.command, args: server.args,
        env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])) }]));
    const config = { model: this.session.model || 'auto', workingDirectory: this.session.cwd,
      streaming: true, mcpServers,
      onPermissionRequest: (_request, invocation) => invocation?.managedSettingsEnabled
        ? { kind: 'user-not-available' } : { kind: 'approve-once' } };
    if (this.session.effort) config.reasoningEffort = this.session.effort;
    if (this.session.developerInstructions) config.systemMessage = {mode:'append',content:this.session.developerInstructions};
    this.native = await withCopilotSessionLifecycle(this.session.nativeId || this.session.id, () => this.session.nativeId
      ? this.client.resumeSession(this.session.nativeId, config)
      : this.client.createSession({ sessionId: this.session.id, ...config }));
    this.session.nativeId = this.native.sessionId;
    this.unsubscribe = this.native.on(event => void this.onEvent(event));
    this.emit(this.session.id, 'session.started', { nativeId: this.session.nativeId,
      capabilities: { approvals: false, transcript_read: false, interrupt: true, live_input: false,
        attributed_service_input: false, native_steering: true, native_history: true } });
    await this.publishGoal('goal.snapshot');
  }

  async options() {
    await this.ready;
    try { await this.client.ping(); }
    catch (error) { failCopilotClient(this.client, error); throw error; }
    const models = (await this.client.listModels()).map(item => ({ id: item.id, label: item.name || item.id,
      efforts: item.supportedReasoningEfforts || [], defaultEffort: item.defaultReasoningEffort || '' }));
    if (!models.some(item => item.id === 'auto')) models.unshift({ id: 'auto', label: 'Auto', efforts: [], defaultEffort: '' });
    return { provider: 'github', model: this.session.model || 'auto', effort: this.session.effort || '', models };
  }

  async select(cmd) {
    await this.ready;
    if (this.session.busy) throw new Error('Finish the current turn before changing settings');
    const options = await this.options();
    const model = cmd.model || options.model;
    const selected = options.models.find(item => item.id === model);
    if (!selected) throw new Error('Unsupported Copilot model');
    const effort = cmd.effort || '';
    if (effort && !selected.efforts.includes(effort)) throw new Error('Unsupported effort for this model');
    await this.native.setModel(model, effort ? { reasoningEffort: effort } : undefined);
    this.session.model = model;
    this.session.effort = effort;
    return { ...options, model, effort };
  }

  async readGoal() {
    const { state } = await this.native.rpc.autopilotObjective.getState();
    return state;
  }

  goalSnapshot(state) {
    return { goal:state?.objective || '', goalState:state?.status || 'cleared',
      goalReason:state?.pauseReason || '', goalSummary:state?.completionSummary || '', raw:state,
      goalNativeId:this.session.nativeId, goalSourceId:this.goalSourceId,goalEpoch:state?.id === undefined ? '' : String(state.id),
      goalSequence:++this.goalObservationSequence, at:new Date().toISOString() };
  }

  async readGoalSnapshot() {
    const started = new Date().toISOString(),sequence=++this.goalObservationSequence;
    const state = await this.readGoal();
    return {...this.goalSnapshot(state),goalSequence:sequence,at:started};
  }

  async publishGoal(type = 'goal.progress', controlVersion) {
    const started = new Date().toISOString(),sequence=++this.goalObservationSequence;
    const state = await this.readGoal();
    this.emit(this.session.id,type,{...this.goalSnapshot(state),goalSequence:sequence,at:started,
      ...(Number.isInteger(controlVersion) ? {goalControlVersion:controlVersion} : {})});
    return state;
  }

  async goal(cmd) {
    await this.ready;
    if (cmd.action === 'set' && cmd.paused) return { unsupported:true,
      message:'Copilot /goal off pauses the existing objective; it cannot install a different paused objective. No native command was sent.' };
    if (cmd.action === 'clear') return { unsupported: true,
      message: 'This Copilot runtime removed /goal clear. Pause the objective with /goal off instead.' };
    if (this.goalControlPending || this.admitting)
      throw new Error('Wait for the current chat input or native goal control to finish before changing the goal');

    this.goalControlPending = true;
    try {
      const commands = await this.native.rpc.commands.list();
      if (!commands.commands?.some(item => item.kind === 'builtin' &&
        (item.name === 'goal' || item.aliases?.includes('goal'))))
        return { unsupported: true, message: 'This Copilot runtime does not advertise the native /goal command.' };

      const wasRunning = this.session.busy;
      const pausing = cmd.action === 'pause' || cmd.paused;
      const current = pausing ? null : await this.readGoal();
      const args = pausing ? 'off' : cmd.action === 'resume' ? current?.objective || cmd.objective : cmd.objective;
      if (!args || (!pausing && ['on', 'off', 'clear'].includes(args)))
        throw new Error('Choose a goal condition other than a reserved /goal command');
      const result = await this.native.rpc.commands.invoke({ name: 'goal', input: args });
      if (result.kind !== 'agent-prompt' && result.kind !== 'completed' && result.kind !== 'text')
        throw new Error(`Native /goal returned an unsupported result: ${result.kind}`);
      const state = await this.publishGoal('goal.snapshot', cmd.goalControlVersion);
      if (pausing) {
        if (state?.status !== 'paused') throw new Error('Native Copilot goal did not pause');
        // /goal off disarms autopilot but leaves the current turn running.
        // Cancel that turn through the native API before confirming Pause.
        if (this.session.busy) {
          await this.interrupt();
          const deadline = Date.now() + 10000;
          while (this.session.busy && Date.now() < deadline)
            await new Promise(resolve => setTimeout(resolve, 25));
          if (this.session.busy)
            throw new Error('Copilot autopilot paused, but the current native turn has not stopped. Inspect its state before retrying.');
        }
      } else if (state?.objective !== args || state.status !== 'active') {
        throw new Error('Native Copilot goal was not activated');
      }
      if (!pausing && !wasRunning) {
        // Use only a prompt returned by the native command, or the runtime's
        // zero-message turn API. Chiso never authors a continuation prompt.
        this.session.busy = true;
        this.session.cancelRequested = false;
        this.admitting = true;
        this.pendingIdle = null;
        try {
          if (result.kind === 'agent-prompt') {
            await this.native.send({ prompt: result.prompt,
              displayPrompt: result.displayPrompt, agentMode: 'autopilot' });
          } else {
            await this.native.rpc.sendMessages({ messages: [], agentMode: 'autopilot' });
          }
          this.admitting = false;
          if (this.pendingIdle) void this.finishTurn(this.pendingIdle);
        } catch (error) {
          this.session.busy = false;
          this.admitting = false;
          this.pendingIdle = null;
          throw error;
        }
      }
      return { command: { kind: result.kind }, objective: state };
    } finally {
      this.goalControlPending = false;
    }
  }

  title(cmd) {
    if (cmd.mode === 'read') return { name: '', source: '' };
    return { name: cmd.name || '', source: cmd.mode === 'manual' ? 'manual' : 'generated' };
  }

  async send(input) {
    await this.ready;
    try { await this.client.ping(); }
    catch (error) { failCopilotClient(this.client, error); throw error; }
    if (input.kind === 'steer') return this.steer(input);
    if (this.goalControlPending) throw new Error('Wait for native goal control to finish before sending another message');
    if (this.session.busy) throw new Error('Finish the current Copilot turn before sending another message');
    if (input.kind !== 'user') throw new Error(`Copilot does not support ${input.kind} input`);
    this.usageCalls.clear();
    this.session.busy = true;
    this.session.cancelRequested = false;
    this.admitting = true;
    this.pendingIdle = null;
    try {
      try { this.reminder = await readInboxReminder(this.session.id, this.session.originFile); }
      catch (error) { console.error(`Copilot inbox reminder: ${error}`); this.reminder = null; }
      const prompt = [this.reminder?.text, input.content || 'Please inspect the attached files.'].filter(Boolean).join('\n\n');
      await this.native.send({ prompt, attachments: (input.attachments || []).map(item => ({ type: 'file', path: item.path })) });
      this.accept(input);
      this.admitting = false;
      if (this.pendingIdle) void this.finishTurn(this.pendingIdle);
      return { status: 'accepted', inputId: input.id };
    } catch (error) { this.session.busy = false; this.reminder = null; this.admitting = false; this.pendingIdle = null; throw error; }
  }

  accept(input) {
    this.inputIds.push(input.id);
    this.generationId ||= input.id;
    this.emit(this.session.id, 'input.accepted', { inputId: input.id, kind: input.kind,
      generationId:this.generationId,
      source: input.source, text: input.displayContent ?? input.content,
      attachments: (input.attachments || []).map(({ id, name, kind }) => ({ id, name, kind })) });
  }

  async steer(input) {
    if (this.goalControlPending) throw new Error('Wait for native goal control to finish before steering this turn');
    if (!this.session.busy) throw new Error('No active Copilot turn to steer');
    if (this.admitting) throw new Error('Copilot is still accepting the previous message; retry steering shortly');
    this.admitting = true;
    try {
      // The SDK injects an immediate message before the next model request.
      // If the active turn has already ended, its runtime queues the message.
      await this.native.send({ prompt: input.content, mode: 'immediate' });
      this.accept(input);
      this.admitting = false;
      if (this.pendingIdle) void this.finishTurn(this.pendingIdle);
      return { status: 'accepted', inputId: input.id };
    } catch (error) {
      this.admitting = false;
      if (this.pendingIdle) void this.finishTurn(this.pendingIdle);
      throw error;
    }
  }

  async finishTurn(data) {
    if (!this.session.busy) return;
    const inputIds = this.inputIds;
    const generationId = this.generationId;
    const cancelled = data.aborted || this.session.cancelRequested;
    const reminder = this.reminder;
    const usageCalls = this.usageCalls;
    this.session.busy = false;
    this.inputIds = [];
    this.interactionId = '';
    this.generationId = '';
    this.nativeTurnStarted = false;
    this.usageCalls = new Map();
    this.pendingIdle = null;
    this.reminder = null;
    for (const { data: usage, agentId } of usageCalls.values()) {
      if (!inputIds.length) break;
      const { model, modelProvider, isByok, byokKind } = usage;
      this.emit(this.session.id, 'usage.observed', {
        kind: 'result', inputIds, model,
        raw: {
          agentId,
          inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
          cachedInputTokens: usage.cacheReadTokens, cacheWriteInputTokens: usage.cacheWriteTokens,
          reasoningOutputTokens: usage.reasoningTokens, tokenSource: 'reported',
          attribution: [`${modelProvider || (isByok ? 'BYOK' : 'GitHub Copilot')} / ${model}`],
          billingContext: isByok ? byokKind || 'BYOK' : 'GitHub Copilot',
          costSource: 'unavailable',
          costUnavailableReason: 'Copilot assistant usage does not report a USD charge for this call.',
        },
      });
    }
    this.emit(this.session.id, cancelled ? 'turn.cancelled' : 'turn.completed', { inputIds, generationId });
    // Native idle ends this turn. Inbox housekeeping must not retain mutable
    // ownership of a later root input while its acknowledgement is in flight.
    if (reminder && !data.aborted) try { await acknowledgeInboxReminder(this.session.id, reminder.cursor, this.session.originFile); }
    catch (error) { console.error(`Copilot inbox acknowledgement: ${error}`); }
  }

  async onEvent(event) {
    const data = event.data || {};
    const id = this.session.id;
    if (event.type === 'assistant.turn_start' && !event.agentId && !data.parentToolCallId) {
      // Model/tool rounds share one native interaction and one terminal idle.
      // Replacing its generation each round leaves earlier UI turns unfinished.
      if (this.nativeTurnStarted && (!data.interactionId || data.interactionId === this.interactionId)) return;
      const generationId = !this.nativeTurnStarted && this.generationId ? this.generationId : event.id;
      this.interactionId = data.interactionId || '';
      this.generationId = generationId;
      this.nativeTurnStarted = true;
      this.session.busy = true;
      this.emit(id,'turn.started',{id:event.id,generationId,at:event.timestamp,
        raw:{source:'copilot-native-turn-start',turnId:data.turnId,interactionId:data.interactionId}});
    } else if (event.type === 'assistant.usage' && this.session.busy) {
      const receiptId = data.apiCallId || event.id;
      if (receiptId) this.usageCalls.set(receiptId, { data, agentId: event.agentId });
    } else if (event.type === 'assistant.message_delta') {
      this.seenText.set(data.messageId, (this.seenText.get(data.messageId) || '') + (data.deltaContent || ''));
      if (data.deltaContent) this.emit(id, 'assistant.delta', { text: data.deltaContent });
    } else if (event.type === 'assistant.message') {
      const seen = this.seenText.get(data.messageId) || '';
      const rest = (data.content || '').startsWith(seen) ? (data.content || '').slice(seen.length) : (seen ? '' : data.content || '');
      if (rest) this.emit(id, 'assistant.delta', { text: rest });
      this.seenText.delete(data.messageId);
    } else if (event.type === 'tool.execution_start') {
      this.emit(id, 'tool.started', { toolId: data.toolCallId, name: data.toolTitle || data.toolName || 'Tool', raw: data.arguments });
    } else if (event.type === 'tool.execution_complete') {
      this.emit(id, 'tool.completed', { toolId: data.toolCallId, name: data.toolName || 'Tool', raw: data.result, failed: data.success === false });
    } else if (event.type === 'session.idle' && this.session.busy) {
      if (this.admitting) this.pendingIdle = data;
      else await this.finishTurn(data);
    } else if (event.type === 'session.autopilot_objective_changed') {
      try { await this.publishGoal(); }
      catch (error) { this.emit(id, 'goal.capability', { message: `Copilot goal observation failed: ${error}` }); }
    } else if (event.type === 'session.error') {
      const inputIds = this.inputIds;
      const generationId = this.generationId;
      const wasBusy = this.session.busy;
      this.session.busy = false;
      // An errored turn may not have consumed the reminder. Leave the server's
      // attention cursor unchanged so the next turn can safely retry it.
      this.reminder = null;
      this.emit(id, wasBusy ? 'session.uncertain' : 'error', { inputIds, generationId, message: data.message || 'Copilot session error' });
      this.inputIds = [];
      this.generationId = '';
      this.interactionId = '';
      this.nativeTurnStarted = false;
      try { await this.client.ping(); }
      catch (error) { failCopilotClient(this.client, error); }
    }
  }

  async interrupt(canInterrupt = () => true) {
    await this.ready;
    if (!canInterrupt()) return { status: 'not-current' };
    this.session.cancelRequested = true;
    await this.native.abort();
    return { status: 'accepted' };
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    this.closePromise = (async () => {
      this.closed = true;
      this.session.busy = false;
      this.inputIds = [];
      this.reminder = null;
      await this.ready.catch(() => {});
      adapters.delete(this);
      this.unsubscribe?.();
      if (this.native) await withCopilotSessionLifecycle(this.native.sessionId, () => this.native.disconnect());
    })();
    return this.closePromise;
  }

  onExit(error) {
    if (this.closed) return;
    this.closed = true;
    adapters.delete(this);
    this.unsubscribe?.();
    if (this.session.busy) this.emit(this.session.id, 'session.uncertain',
      { inputIds: this.inputIds, message: `Copilot runtime exited: ${error}` });
    this.session.busy = false;
    this.onDead?.();
  }
}

// Read before delete and after an uncertain response; reconnecting must never
// recreate a session simply to remove it.
export async function purgeCopilotSession(nativeId) {
  const client = await copilotClient();
  if (!(await client.getSessionMetadata(nativeId))) return { status: 'absent' };
  try { await client.deleteSession(nativeId); }
  catch (error) { if (await client.getSessionMetadata(nativeId)) throw error; }
  if (await client.getSessionMetadata(nativeId)) throw new Error('Copilot still reports the deleted session');
  return { status: 'deleted' };
}

// Observe persisted native goal authority without resuming its session.
export async function inspectCopilotGoal(nativeId) {
  if (!nativeId) throw new Error('A saved native Copilot identity is required for goal observation');
  const client=await copilotClient();
  return withCopilotSessionLifecycle(nativeId, async () => {
    let state, reader;
    try {
      try { ({state}=await client.connection.sendRequest('session.autopilotObjective.getState',{sessionId:nativeId})); }
      catch(error) {
        if (!/session not found/i.test(String(error))) throw error;
        // getState requires a loaded native session. Suppress resume hooks and
        // never continue pending tool work just to inspect the canonical goal.
        reader=await client.resumeSession(nativeId,{suppressResumeEvent:true,continuePendingWork:false,mcpServers:{},
          onPermissionRequest:()=>({kind:'user-not-available'})});
        ({state}=await reader.rpc.autopilotObjective.getState());
      }
      return state ? {goal:state.objective,goalState:state.status,goalReason:state.pauseReason || '',
        goalSummary:state.completionSummary || '',goalEpoch:String(state.id),raw:state}
        : {goal:'',goalState:'cleared'};
    } finally { await reader?.disconnect(); }
  });
}
