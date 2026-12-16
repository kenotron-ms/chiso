import { createAgentSession, createMcpExtension, createCodemodeExtension,
  createToolSearchExtension, DefaultResourceLoader, getAgentDir, SessionManager,
  SettingsManager, createEventBus } from '@earendil-works/pi-coding-agent';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { nativeConnectors, inputText, nativeImageBlocks, acceptInput, simpleTitle } from './native-common.mjs';
import { instanceStateDir } from './instance-xdg.mjs';

export class PiStream {
  constructor(session, emit) {
    this.session = session;
    this.emit = emit;
    this.goalSourceId = randomUUID();
    this.goalSequence = 0;
    this.inputIds = [];
    this.events = createEventBus();
    this.ready = this.initialize();
  }

  async initialize() {
    const s = this.session;
    const agentDir = getAgentDir();
    const sessionDir = join(instanceStateDir(), 'sdk-chat', 'pi', s.id);
    mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
    const settingsManager = SettingsManager.create(s.cwd, agentDir);
    const servers = nativeConnectors(s).map(item => ({ name: item.name, scope: 'extension', source: 'chiso',
      config: { command: item.command, args: item.args, env: Object.fromEntries(item.env.map(v => [v.name, v.value])), exposure: 'deferred' } }));
    const goalExtension = join(dirname(createRequire(import.meta.url).resolve('pi-goal-x/package.json')), 'extensions/goal.ts');
    const loader = new DefaultResourceLoader({ cwd: s.cwd, agentDir, settingsManager, eventBus: this.events,
      additionalExtensionPaths: [goalExtension],
      appendSystemPrompt: s.developerInstructions ? [s.developerInstructions] : [],
      extensionFactories: [createCodemodeExtension(), createToolSearchExtension(),
        createMcpExtension({ loadConfig: () => ({ servers, errors: [], autoEnableCodemode: false }) })] });
    await loader.reload();
    const goalErrors = loader.getExtensions().errors;
    if (goalErrors.length) throw new Error('Pi extension setup failed; inspect extension conflicts');
    const manager = s.nativeId ? SessionManager.open(s.nativeId, sessionDir, s.cwd)
      : SessionManager.create(s.cwd, sessionDir);
    const result = await createAgentSession({ cwd: s.cwd, resourceLoader: loader,
      sessionManager: manager, settingsManager });
    this.native = result.session;
    if (s.model) {
      const [provider, ...parts] = s.model.split('/');
      const model = this.native.modelRuntime.getModel(provider, parts.join('/'));
      if (!model) throw new Error(`Pi model unavailable: ${s.model}`);
      await this.native.setModel(model);
    }
    if (s.effort) this.native.setThinkingLevel(s.effort);
    this.unsubscribe = this.native.subscribe(event => this.onEvent(event));
    s.nativeId = this.native.sessionFile;
    // The extension owns restoration and continuation. Hold its documented
    // scheduler boundary while attaching and reconciling an existing human hold.
    this.events.emit('pi-goal:busy', { source: 'chiso-attachment', count: 1 });
    await this.native.bindExtensions({ mode: 'rpc', onError: error =>
      this.emit(s.id, 'session.uncertain', { message: 'Pi extension failed', raw: error }) });
    if (s.goalPaused) await this.goalRPC('action', { name: 'pause' });
    this.emit(s.id, 'session.started', { nativeId: s.nativeId, goalSourceId: this.goalSourceId, capabilities: {
      approvals: false, transcript_read: false, interrupt: true, live_input: false,
      attributed_service_input: false, native_steering: true } });
    await this.publishGoal('goal.snapshot');
    this.events.emit('pi-goal:busy', { source: 'chiso-attachment', count: 0 });
  }

  // pi-goal-x's versioned host API, through the SDK's normal extension bus.
  // A missing reply is unknown: no mutation is retried here.
  async goalRPC(method, params) {
    const requestId = randomUUID();
    return await new Promise((resolve, reject) => {
      const stop = this.events.on(`pi-goal:rpc:v1:reply:${requestId}`, reply => {
        clearTimeout(timer); stop();
        if (!reply.ok) reject(new Error(`Pi goal: ${reply.error?.code || 'failed'}`));
        else resolve(reply.data);
      });
      const timer = setTimeout(() => { stop(); reject(new Error('Pi goal reply unconfirmed; inspect native state')); }, 10000);
      this.events.emit('pi-goal:rpc:v1:request', { v: 1, requestId,
        sessionId: this.native.sessionId, method, params });
    });
  }

  async readGoalSnapshot() {
    const sequence = ++this.goalSequence, at = new Date().toISOString();
    const snapshot = await this.goalRPC('snapshot');
    if (snapshot.sessionId !== this.native.sessionId) throw new Error('Pi goal session changed');
    const goal = snapshot.goal;
    if (goal?.objective?.length === 12000 && goal.objective.endsWith('…'))
      throw new Error('Pi goal is too long');
    const state = { running: 'active', idle: 'active', paused: 'paused', blocked: 'blocked',
      budget_limited: 'paused', complete: 'complete' }[goal?.status?.code];
    if (goal && !state) throw new Error('Pi goal state unavailable');
    // Full upstream diagnostics remain in raw; product copy stays a phrase.
    const reason = /\b401\b|invalid_api_key|authentication/i.test(goal?.status?.reason || '') ? 'Pi sign-in required'
      : goal?.status?.code === 'budget_limited' ? 'Pi budget reached'
      : state === 'blocked' ? 'Pi needs input' : state === 'paused' ? 'Paused in Pi' : '';
    return { goal: goal?.objective || '', goalState: goal ? state : 'cleared',
      goalReason: reason, goalSummary: state === 'complete' ? 'Pi completed the goal' : '',
      goalNativeId: this.session.nativeId, goalSourceId: this.goalSourceId,
      goalEpoch: goal?.id || '', goalSequence: sequence, at,
      raw: snapshot };
  }

  async publishGoal(type = 'goal.progress', controlVersion) {
    const snapshot = { ...await this.readGoalSnapshot(),
      ...(Number.isInteger(controlVersion) ? { goalControlVersion: controlVersion } : {}) };
    this.emit(this.session.id, type, snapshot);
    return snapshot;
  }

  async goal(cmd) {
    await this.ready;
    // These are actual upstream limitations. Never turn a rejected native
    // command into an acknowledged Clear or activate a requested paused goal.
    if (cmd.action === 'clear') return { unsupported: true, message: 'Clear this goal in Pi’s interactive session' };
    if (cmd.paused && cmd.action !== 'pause') return { unsupported: true, message: 'Pi starts new goals immediately' };
    if (this.goalPending) throw new Error('Pi goal control pending; inspect its receipt');
    if (cmd.action !== 'pause' && (this.session.busy || !this.native.isIdle))
      throw new Error('Pause the current Pi turn first');
    if (cmd.action === 'set' && (!cmd.objective || cmd.objective !== cmd.objective.trim() || cmd.objective.length > 12000 ||
      cmd.objective.length === 12000 && cmd.objective.endsWith('…') ||
      cmd.objective.includes('\r') || /^\s*Verification contract:\s*.+$/im.test(cmd.objective)))
      return { unsupported: true, message: 'Pi cannot preserve this condition exactly' };
    this.goalPending = true;
    try {
      const before = await this.readGoalSnapshot();
      if (cmd.action !== 'set' && before.goal !== cmd.objective)
        throw new Error('Pi goal changed; read the current goal');
      this.session.goalControlVersion = cmd.goalControlVersion;
      const params = cmd.action === 'set'
        ? { name: 'command', id: 'goal-direct', args: cmd.objective }
        : { name: cmd.action };
      if (!['set', 'pause', 'resume'].includes(cmd.action)) throw new Error('Unsupported Pi goal control');
      await this.goalRPC('action', params);
      const snapshot = await this.publishGoal('goal.snapshot', cmd.goalControlVersion);
      if (snapshot.goal !== cmd.objective || cmd.action === 'pause' && snapshot.goalState !== 'paused' ||
        cmd.action === 'resume' && !['active', 'complete'].includes(snapshot.goalState))
        throw new Error('Pi goal control was not observed');
      return snapshot;
    } finally { this.goalPending = false; }
  }

  options() {
    const model = this.native.model;
    const selected = model ? `${model.provider}/${model.id}` : '';
    const models = this.native.modelRuntime.getAvailableSnapshot().slice(0, 200).map(item => ({
      id: `${item.provider}/${item.id}`, label: item.name || item.id,
      efforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' }));
    if (selected && !models.some(item => item.id === selected)) models.unshift({ id: selected,
      label: model.name || model.id, efforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' });
    return { model: this.session.model || selected, effort: this.session.effort || this.native.thinkingLevel || '',
      models };
  }

  async select(cmd) {
    if (this.session.busy) throw new Error('Finish the current Pi turn before changing settings');
    if (cmd.model && cmd.model !== this.options().model) {
      const [provider, ...parts] = cmd.model.split('/');
      const model = this.native.modelRuntime.getModel(provider, parts.join('/'));
      if (!model) throw new Error('Unsupported Pi model');
      await this.native.setModel(model);
    }
    if (cmd.effort) this.native.setThinkingLevel(cmd.effort);
    this.session.model = cmd.model || this.options().model;
    this.session.effort = cmd.effort || this.options().effort;
    return this.options();
  }

  title(cmd) {
    if (cmd.mode === 'read') return { name: this.native.sessionManager.getSessionName() || '', source: 'native' };
    if (cmd.name) this.native.setSessionName(cmd.name);
    return simpleTitle(cmd);
  }

  async send(input) {
    await this.ready;
    if (input.kind === 'steer') {
      if (!this.session.busy) throw new Error('No active Pi turn to steer');
      await this.native.steer(inputText(input));
      acceptInput(this.session, this.emit, input);
      this.inputIds.push(input.id);
      return { status: 'accepted', inputId: input.id };
    }
    if (input.kind !== 'user' || this.session.busy) throw new Error('Pi turn unavailable');
    const images = (await nativeImageBlocks(input)).map(({ type, data, mimeType }) => ({ type, data, mimeType }));
    this.session.busy = true;
    this.inputIds = [input.id];
    this.cancelled = false;
    this.failure = '';
    let accepted = false;
    let disposition;
    let confirmAdmission, rejectAdmission;
    const admission = new Promise((resolve, reject) => { confirmAdmission = resolve; rejectAdmission = reject; });
    void this.native.prompt(inputText(input), { images, preflightResult: result => {
      disposition = result;
      accepted = true;
      acceptInput(this.session, this.emit, input);
      confirmAdmission();
    } }).then(() => {
      if (!accepted) rejectAdmission(new Error('Pi ended without accepting the input'));
      // agent_settled owns completion, including extension-started turns.
      // A native slash command can consume input without starting a run.
      if (disposition === 'handled' && this.native.isIdle && this.inputIds.includes(input.id)) {
        this.session.busy = false;
        this.inputIds = this.inputIds.filter(id => id !== input.id);
        this.emit(this.session.id, 'turn.completed', { inputIds: [input.id] });
      }
    }).catch(error => {
      if (!accepted) rejectAdmission(error);
      this.session.busy = false;
      this.emit(this.session.id, accepted ? 'session.uncertain' : 'error',
        { inputIds: accepted ? this.inputIds : [], message: String(error) });
    });
    await admission;
    return { status: 'accepted', inputId: input.id };
  }

  onEvent(event) {
    const id = this.session.id;
    if (event.type === 'agent_start') {
      this.session.busy = true;
      this.cancelled = false;
      this.failure = '';
      this.emit(id, 'turn.started');
    }
    if (event.type === 'agent_settled') {
      this.session.busy = false;
      const inputIds = this.inputIds;
      this.inputIds = [];
      this.emit(id, event.aborted || this.cancelled ? 'turn.cancelled' : this.failure ? 'error' : 'turn.completed',
        { inputIds, ...(this.failure ? { message: this.failure } : {}) });
    }
    if (['agent_start', 'agent_settled', 'tool_execution_end'].includes(event.type))
      void this.publishGoal().catch(error => this.emit(id, 'session.uncertain', { message: String(error) }));
    if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta')
      this.emit(id, 'assistant.delta', { text: event.assistantMessageEvent.delta });
    if (event.type === 'message_end' && event.message?.role === 'assistant' &&
      event.message.stopReason === 'error') this.failure = event.message.errorMessage || 'Pi model request failed';
    if (event.type === 'message_end' && event.message?.role === 'assistant' && this.session.busy) {
      const { usage, provider, model, stopReason } = event.message;
      if (usage && stopReason !== 'error' && stopReason !== 'aborted') {
        const { input, output, cacheRead, cacheWrite, reasoning, totalTokens } = usage;
        const inputs = [input, cacheRead, cacheWrite];
        const inputTokens = inputs.every(value => Number.isSafeInteger(value) && value >= 0)
          ? input + cacheRead + cacheWrite : undefined;
        this.emit(id, 'usage.observed', {
          kind: 'result', inputIds: this.inputIds, model,
          raw: {
            inputTokens, outputTokens: output, cachedInputTokens: cacheRead,
            cacheWriteInputTokens: cacheWrite, reasoningOutputTokens: reasoning, totalTokens,
            attribution: [`${provider} / ${model}`],
            tokenSource: 'reported',
            costSource: 'unavailable',
            costUnavailableReason: 'Pi supplies a catalog estimate without an authoritative price or billing route for this call.',
          },
        });
      }
    }
    if (event.type === 'tool_execution_start')
      this.emit(id, 'tool.started', { toolId: event.toolCallId, name: event.toolName, raw: event.args });
    if (event.type === 'tool_execution_end')
      this.emit(id, 'tool.completed', { toolId: event.toolCallId, name: event.toolName,
        raw: event.result, failed: event.isError });
  }

  async interrupt(canInterrupt = () => true) {
    if (!canInterrupt()) return { status: 'not-current' };
    // Abort alone cannot cancel an extension's already scheduled next run.
    // Use native identity/status here so Stop also works when the objective
    // exceeds the host API's snapshot limit and cannot be mirrored exactly.
    let snapshot;
    try { snapshot = await this.goalRPC('snapshot'); }
    catch (error) {
      if (canInterrupt()) await this.native.abort();
      throw error;
    }
    if (!canInterrupt()) return { status: 'not-current' };
    this.cancelled = true;
    try {
      if (snapshot.sessionId !== this.native.sessionId) throw new Error('Pi goal session changed');
      if (snapshot.goal && ['running', 'idle'].includes(snapshot.goal.status?.code)) {
        const result = await this.goalRPC('action', { name: 'pause' });
        if (result.snapshot?.goal?.id !== snapshot.goal.id || result.snapshot.goal.status?.code !== 'paused')
          throw new Error('Pi goal pause unconfirmed');
      }
    } finally { await this.native.abort(); }
    try { await this.publishGoal(); }
    catch (error) { this.emit(this.session.id, 'goal.capability', { message: error.message || 'Pi goal unavailable' }); }
    return { status: 'accepted' };
  }

  async close() {
    await this.ready.catch(() => {});
    if (this.native) {
      // dispose alone only disconnects SDK listeners; extension shutdown also
      // flushes native goal state and cancels its own timers.
      await this.native.extensionRunner.emit({ type: 'session_shutdown', reason: 'exit' });
      await this.native.abort();
    }
    this.unsubscribe?.();
    this.native?.dispose();
    this.events.clear();
  }
}
