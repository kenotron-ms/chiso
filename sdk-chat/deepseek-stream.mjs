import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client';
import { nativeConnectors, inputText, nativeImageBlocks, acceptInput, simpleTitle } from './native-common.mjs';
import { instanceStateDir } from './instance-xdg.mjs';

const patchDir = join(instanceStateDir(), 'sdk-chat', 'deepseek-patches');

export class DeepSeekStream {
  constructor(session, emit) {
    this.session = session;
    this.emit = emit;
    // The SDK otherwise selects the official route even when another provider
    // is configured in the DSH profile. Use the same model for discovery and turns.
    this.provider = process.env.CHISO_DEEPSEEK_PROVIDER?.trim() || 'deepseek-official';
    this.model = session.model || process.env.CHISO_DEEPSEEK_MODEL?.trim();
    if (!this.model && this.provider !== 'deepseek-official')
      throw new Error('Choose a model for the configured DeepSeek Harness provider');
    this.model ||= 'deepseek-v4-flash';
    this.turnSerial = 0;
    this.goalSource = randomUUID();
    this.goalSequence = 0;
    this.ready = this.initialize();
  }

  async initialize() {
    const s = this.session;
    const originalHome = process.env.DSH_HOME || join(homedir(), '.dsh');
    let nativeHome = originalHome;
    const originalProfile = join(originalHome, 'profiles', 'sdk', 'cordis.patch.yml');
    if (s.scope) {
      if (!/^[a-f0-9]{64}$/.test(s.scope)) throw new Error('Invalid native DeepSeek account scope');
      const scopedHome = join(instanceStateDir(), 'sdk-chat', 'deepseek-state', s.scope, s.id);
      const marker = join(scopedHome, '.chiso-native-goals-v1');
      this.legacyGoalTransport = !!s.nativeId && !existsSync(marker);
      if (!this.legacyGoalTransport) {
        nativeHome = scopedHome;
        mkdirSync(nativeHome, {recursive:true,mode:0o700});
        if (!existsSync(marker)) writeFileSync(marker, s.scope, {mode:0o600,flag:'wx'});
      }
    }
    const servers = nativeConnectors(s);
    const scopedPatchDir = s.scope ? join(patchDir, s.scope) : patchDir;
    mkdirSync(scopedPatchDir, { recursive: true, mode: 0o700 });
    this.patch = join(scopedPatchDir, `${s.id}.json`);
    const insert = servers.map(item => ({ id: `chiso-mcp-${item.name}`,
      name: '@deepseek-ai/dsh-mcp-client', config: {
        serverName: item.name, transport: 'stdio', command: item.command, args: item.args,
        env: Object.fromEntries(item.env.map(value => [value.name, value.value])) } }));
    const patches = [{ id: 'sdk-jsonrpc-server', disabled: true }, { insert: [{
      id: 'chiso-native-goal-rpc', name: fileURLToPath(new URL('./deepseek-goal-rpc.mjs', import.meta.url)),
      inject: ['sdkAppStartup', 'loader'], config: { maxTokensAsSuccess: true } }] }];
    if (nativeHome !== originalHome) {
      patches.push({id:'session-persistence-jsonl',config:{root:join(nativeHome,'sessions')}});
      patches.push({id:'credentials',config:{path:join(originalHome,'.credentials.yaml')}});
    }
    if (insert.length) patches.push({ insert });
    if (s.developerInstructions) patches.push({ id: 'system-prompt', config: {
      personaSuffix: `Your working directory is {{cwd}}.\n\n${s.developerInstructions}` } });
    writeFileSync(this.patch, JSON.stringify(patches), { mode: 0o600 });
    this.harness = new DeepSeekHarness({ profile: 'sdk', cwd: s.cwd, processCwd: s.cwd,
      dshHome: nativeHome,
      patches: [...(nativeHome !== originalHome && existsSync(originalProfile) ? [originalProfile] : []), this.patch], provider: this.provider, model: this.model,
      ...(s.effort ? { reasoningEffort: s.effort } : {}) });
    await this.harness.start();
    this.native = this.harness.session(s.nativeId || undefined);
    const resume = !!s.nativeId;
    s.nativeId = this.native.id;
    const runtime = this.harness;
    this.goalSubscription = runtime.client.subscribe(note => note.params?.sessionId === s.nativeId);
    this.goalEvents = (async () => {
      try {
        for await (const note of this.goalSubscription) {
          if (this.harness !== runtime || this.closed) return;
          if (note.method === 'goal.snapshot') this.publishGoal(note.params);
          else if (note.method === 'goal.error') {
            this.failure = note.params.message;
            this.emit(s.id, 'error', { message: this.failure });
          } else if (this.nativeGoalOwned && !this.ordinaryRun) {
            if (note.method === 'session.status') {
              const running = note.params.status === 'running';
              if (running && !s.busy) {
                this.failure = ''; s.busy = true;
                // Correlate this observed native execution boundary separately
                // from the earlier ordinary input that created the session.
                this.goalExecutionGeneration = randomUUID();
                this.emit(s.id, 'turn.started', {generationId:this.goalExecutionGeneration});
              } else if (!running && s.busy) {
                s.busy = false;
                this.emit(s.id, this.failure ? 'error' : 'turn.completed', {
                  generationId:this.goalExecutionGeneration, ...(this.failure ? {message:this.failure} : {}) });
              }
            } else this.onNotification(note);
          }
        }
      } catch (error) {
        if (!this.closed && !this.closing && !this.runtimeClosed && this.harness === runtime)
          this.emit(s.id, 'session.uncertain', { message: `Native DeepSeek observation ended: ${error.message}` });
      }
    })();
    await runtime.client.request('goal/open', { sessionId: s.nativeId, resume });
    this.emit(s.id, 'session.started', { nativeId: s.nativeId, capabilities: {
      approvals: false, transcript_read: false, interrupt: true, live_input: false,
      attributed_service_input: false, native_steering: false }, goalSourceId: this.goalSource });
    this.publishGoal(await runtime.client.request('goal/get', { sessionId: s.nativeId }), false);
  }

  async ensureRuntime() {
    await this.ready;
    // SDK close resolves only after the owned native process has exited.
    // Reattach the same private session, disarmed, without sending input.
    if (this.runtimeClosed) {
      this.runtimeClosed = false;
      this.ready = this.initialize();
    }
    await this.ready;
  }

  options() {
    const model = this.model;
    return { model, effort: this.session.effort || '', models: [{ id: model, label: model,
      efforts: ['low', 'medium', 'high', 'max'], defaultEffort: '' }] };
  }

  async select(cmd) {
    if (this.session.busy) throw new Error('Finish the current DeepSeek turn before changing settings');
    if (cmd.model && cmd.model !== this.options().model) throw new Error('DeepSeek SDK fixes the model for a runtime; start a new chat for another route');
    if (cmd.effort && !this.options().models[0].efforts.includes(cmd.effort)) throw new Error('Unsupported DeepSeek effort');
    if ((cmd.effort || '') !== (this.session.effort || '')) {
      await this.harness.close();
      this.session.effort = cmd.effort || '';
      this.ready = this.initialize();
      await this.ready;
    }
    return this.options();
  }

  title(cmd) { return simpleTitle(cmd); }

  async send(input) {
    await this.ensureRuntime();
    if (input.kind === 'steer') return this.steer(input);
    if (input.kind !== 'user' || this.session.busy) throw new Error('DeepSeek turn unavailable');
    const images = await nativeImageBlocks(input);
    const s = this.session;
    s.busy = true;
    this.inputIds = [];
    this.cancelled = false;
    this.emit(s.id, 'turn.started');
    return this.runInput(input, false, images);
  }

  async steer(input) {
    const s = this.session;
    if (!s.busy || this.steering) throw new Error('No DeepSeek turn available to steer');
    const current = await this.harness.client.request('goal/get', { sessionId: s.nativeId });
    if (current.goal?.phase === 'active' && current.goal.activation !== 'disarmed')
      throw new Error('DeepSeek cannot steer a running native goal. Send this message after the current turn finishes.');
    this.steering = true;
    ++this.turnSerial; // Invalidate notifications from the generation being stopped.
    this.acknowledge = null;
    try {
      await this.harness.close();
      this.runtimeClosed = true;
      this.ready = this.initialize();
      await this.ready;
      this.runtimeClosed = false;
      return await this.runInput(input, true, await nativeImageBlocks(input));
    } catch (error) {
      if (s.busy) {
        s.busy = false;
        this.emit(s.id, 'session.uncertain', { inputIds: this.inputIds, message: String(error) });
      }
      throw error;
    } finally { this.steering = false; }
  }

  async runInput(input, continued, images) {
    const s = this.session;
    const serial = ++this.turnSerial;
    this.seenText = '';
    this.failure = '';
    let acknowledge, rejectAdmission;
    const admission = new Promise((resolve, reject) => { acknowledge = resolve; rejectAdmission = reject; });
    this.acknowledge = () => {
      if (!this.acknowledge) return;
      this.acknowledge = null;
      this.inputIds.push(input.id);
      acceptInput(s, this.emit, input);
      if (continued) this.emit(s.id, 'turn.continued', { inputIds: this.inputIds });
      acknowledge();
    };
    const timeout = setTimeout(() => rejectAdmission(new Error('DeepSeek did not confirm input admission')), 20000);
    const prompt = images.length ? [{ type: 'text', text: inputText(input) },
      ...images.map(({ type, data, mimeType }) => ({ type, data, mimeType }))] : inputText(input);
    const run = this.native.run(prompt, { onNotification: note => {
      if (serial === this.turnSerial) this.onNotification(note);
    } });
    this.ordinaryRun = run;
    void run
      .then(result => {
        if (serial !== this.turnSerial || !s.busy) return;
        if (this.acknowledge) {
          this.acknowledge = null;
          const error = new Error('DeepSeek ended without an input receipt');
          rejectAdmission(error);
          s.busy = false;
          this.emit(s.id, 'error', { inputIds: this.inputIds, message: error.message });
          return;
        }
        const rest = result.finalResponse.startsWith(this.seenText)
          ? result.finalResponse.slice(this.seenText.length) : '';
        if (rest) this.emit(s.id, 'assistant.delta', { text: rest });
        s.busy = false;
        this.emit(s.id, this.cancelled ? 'turn.cancelled' : this.failure ? 'error' : 'turn.completed',
          { inputIds: this.inputIds, ...(this.failure ? { message: this.failure } : {}) });
      }).catch(error => {
        if (serial !== this.turnSerial) return;
        const beforeAdmission = !!this.acknowledge;
        this.acknowledge = null;
        if (beforeAdmission) rejectAdmission(error);
        if (!s.busy) return;
        s.busy = false;
        this.emit(s.id, beforeAdmission ? 'error' : 'session.uncertain',
          { inputIds: this.inputIds, message: String(error) });
      }).finally(() => { if (this.ordinaryRun === run) this.ordinaryRun = null; });
    try { await admission; }
    catch (error) {
      if (serial === this.turnSerial && s.busy) {
        s.busy = false;
        await this.harness.close();
        this.runtimeClosed = true;
        this.emit(s.id, 'error', { inputIds: this.inputIds, message: String(error) });
      }
      throw error;
    } finally { clearTimeout(timeout); }
    return { status: 'accepted', inputId: input.id };
  }

  onNotification(note) {
    if (note.method !== 'session.event' || note.params.sessionId !== this.session.nativeId) return;
    const event = note.params.event;
    if (event?.type === 'agent/inbox/spliced' && event.data?.inserted?.length) this.acknowledge?.();
    if (event?.type === 'turn/end' && event.data?.reason?.kind === 'error')
      this.failure = event.data.reason.error?.message || 'DeepSeek model request failed';
    if (event?.type === 'assistant/message') {
      const text = (event.data?.message?.content || []).filter(block => block.type === 'text')
        .map(block => block.text).join('');
      if (text) { this.seenText = text; this.emit(this.session.id, 'assistant.delta', { text }); }
    } else if (event?.type === 'tool/call') {
      this.emit(this.session.id, 'tool.started', { toolId: event.data?.callId,
        name: event.data?.name || 'Tool', raw: event.data?.arguments });
    } else if (event?.type === 'tool/result') {
      this.emit(this.session.id, 'tool.completed', { toolId: event.data?.message?.toolCallId,
        name: event.data?.message?.toolName || 'Tool', raw: event.data?.message?.content,
        failed: !!event.data?.message?.isError });
    }
  }

  publishGoal(result, publish = true) {
    const goal = result.goal;
    if (goal) this.nativeGoalOwned = true;
    const snapshot = { goal: goal?.objective || '',
      goalState: goal?.phase === 'active' && goal.activation === 'disarmed' ? 'paused'
        : goal?.phase === 'active' && !result.running ? 'awaiting-native-observation'
        : goal?.phase || 'cleared',
      goalReason: goal?.blockedReason?.message || (goal?.phase === 'active' && goal.activation === 'disarmed'
        ? 'Native continuation is disarmed after session attachment; explicit resume is required.' : ''),
      goalNativeId: this.session.nativeId, goalSourceId: this.goalSource,
      goalEpoch: goal?.id || '', goalCreatedAt: Math.floor((goal?.createdAt || 0) / 1000),
      goalSequence: ++this.goalSequence, at: new Date().toISOString(), raw: { source: 'deepseek-native-goal', ...result } };
    if (publish) this.emit(this.session.id, 'goal.progress', snapshot);
    return snapshot;
  }

  async readGoal() {
    await this.ensureRuntime();
    return this.publishGoal(await this.harness.client.request('goal/get', { sessionId: this.session.nativeId }), false);
  }

  async goal(cmd) {
    await this.ensureRuntime();
    if (this.legacyGoalTransport) return {unsupported:true,message:'This retained DeepSeek session uses legacy shared state. Native goals require a new scoped chat; its history was not moved or replayed.'};
    if (this.goalControlPending) throw new Error('A native DeepSeek goal control is pending; inspect its receipt');
    this.goalControlPending = true;
    try {
      const current = await this.harness.client.request('goal/get', { sessionId: this.session.nativeId });
      const ref = current.goal ? { id: current.goal.id, revision: current.goal.revision } : undefined;
      const result = await this.harness.client.request('goal/control', { sessionId: this.session.nativeId,
        action: cmd.action, objective: cmd.objective, paused: !!cmd.paused, ref });
      return this.publishGoal(result);
    } finally { this.goalControlPending = false; }
  }

  async interrupt(canInterrupt = () => true) {
    if (!canInterrupt()) return { status: 'not-current' };

    // The SDK has no cancel request. Closing this chat-owned runtime is its
    // documented cancellation boundary; a later resume starts a fresh one.
    this.cancelled = true;
    ++this.turnSerial;
    this.closing = true;
    try {
      await this.harness.close();
      this.runtimeClosed = true;
      this.session.busy = false;
      this.emit(this.session.id, 'turn.cancelled', { inputIds: this.inputIds, cancelReason:'user', message:'Stopped by user' });
    } finally { this.closing = false; }
    return { status: 'accepted' };
  }

  async close() {
    this.closed = true;
    await this.ready.catch(() => {});
    await this.harness?.close();
    if (this.patch) try { unlinkSync(this.patch); } catch { /* The origin file is already invalidated. */ }
  }
}
