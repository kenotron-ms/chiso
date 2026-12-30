import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { existsSync } from 'node:fs';
import { userMcpServerMap } from './user-mcp.mjs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { agentCommand } from './agent-command.mjs';
import { chisoEnv, instanceStateDir, instanceMcpEnv } from './instance-xdg.mjs';

const tokenFields = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens',
  'outputTokens', 'reasoningOutputTokens', 'totalTokens'];

function usageCounters(raw) {
  if (!raw) return;
  // Keep comparisons compatible with older app servers. Pricing and display
  // separately check whether a billable cache-write count was supplied.
  const usage = Object.fromEntries(tokenFields.map(field => [field, raw[field]]));
  usage.cacheWriteInputTokens = raw.cacheWriteInputTokens === undefined ? 0 : raw.cacheWriteInputTokens;
  if (!tokenFields.every(field => Number.isSafeInteger(usage[field]) && usage[field] >= 0) ||
      usage.cachedInputTokens + usage.cacheWriteInputTokens > usage.inputTokens ||
      usage.reasoningOutputTokens > usage.outputTokens ||
      usage.inputTokens + usage.outputTokens !== usage.totalTokens) return;
  return usage;
}

function usageDifference(total, baseline) {
  return usageCounters(Object.fromEntries(tokenFields.map(field => [field, total[field] - baseline[field]])));
}

const solPricing = {
  source: 'https://developers.openai.com/api/docs/models/gpt-6.2-sol',
  input: 2, cached: 0.1, write: 2.5, output: 10, longContext: 272_000,
};
const miniPricing = {
  source: 'https://developers.openai.com/api/docs/models/gpt-5.4-mini',
  input: 0.75, cached: 0.075, output: 4.5,
};
const standardPricing = new Map([
  ['gpt-6.2-sol', solPricing],
  ['gpt-5.4-mini', miniPricing],
  ['gpt-5.4-mini-2026-03-17', miniPricing],
]);

function priceRequest(model, usage, route, cacheWritesUnknown) {
  if (route?.reason) return { reason: route.reason };
  if (!route) return { reason: 'OpenAI API billing could not be established.' };
  const price = standardPricing.get(model);
  if (!price) return { reason: 'No documented token rate is configured for this model.' };
  const { inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens } = usage;
  if (cacheWritesUnknown && price.write !== undefined)
    return { reason: 'Codex did not report the cache-write count required to estimate this model.' };
  if (cacheWriteInputTokens && price.write === undefined)
    return { reason: 'The receipt includes cache writes without a documented rate.' };
  const long = price.longContext !== undefined && inputTokens > price.longContext;
  const ordinary = inputTokens - cachedInputTokens - cacheWriteInputTokens;
  const input = ordinary * price.input + cachedInputTokens * price.cached + cacheWriteInputTokens * (price.write ?? 0);
  return {
    usd: (input * (long ? 2 : 1) + outputTokens * price.output * (long ? 1.5 : 1)) / 1_000_000,
    pricing: { source: price.source, asOf: '2026-12-02', unit: 'USD per million tokens',
      tier: 'standard', basis: 'OpenAI API text tokens', tierSource: 'configured OpenAI project default', ...(price.write !== undefined ? { cacheWriteTtl: '30m' } : {}) },
  };
}

function toolDetails(item) {
  if (item.type === 'commandExecution') return {
    name: 'Command', input: { command: item.command, cwd: item.cwd },
    output: { exitCode: item.exitCode, status: item.status, output: item.aggregatedOutput },
  };
  if (item.type === 'mcpToolCall') return {
    name: item.server ? `${item.server}: ${item.tool}` : item.tool || 'MCP tool',
    input: item.arguments, output: { result: item.result, error: item.error, status: item.status },
  };
  return { name: item.type, input: item, output: item };
}

function codexInput(input) {
  const attachments = input.attachments || [];
  const manifest = attachments.map(a => `- ${JSON.stringify(a.name)} (${a.kind}): ${JSON.stringify(a.path)}`).join('\n');
  const prompt = attachments.length
    ? `${input.content || 'Please inspect the attached files.'}\n\nAttached files on the local filesystem (absolute paths):\n${manifest}\nRead the files at these paths before answering. Inspect each image's contents.`
    : input.content;
  const items = [{ type: 'text', text: prompt, text_elements: [] }];
  for (const item of attachments) if (item.kind === 'image') items.push({ type: 'localImage', path: item.path });
  return items;
}

let sharedRuntime;
// Observation never calls runtime(), which would start an app-server.
export function observeCodexRuntime() {
 const r=sharedRuntime;
 const alive=r&&!r.closed&&r.process?.pid&&r.process.exitCode===null;
 return {harness:'codex',state:alive?(r.observedReady?'running':'starting'):'stopped',generation:alive?String(r.process.pid):''};
}
function runtime() {
  if (!sharedRuntime || sharedRuntime.closed) sharedRuntime = new CodexRuntime();
  return sharedRuntime;
}

function mcpConfig(session) {
  const chiso = chisoEnv('MUXTERM_CHAT_MCP_BIN');
  if (!chiso) return { mcp_servers: userMcpServerMap() };
  const dataDir = join(instanceStateDir(), 'sdk-chat');
  const env = { ...instanceMcpEnv() };
  // App-server applies thread/start and thread/resume config to that thread's
  // MCP connections. Keep the native MCP processes and chat identity separate
  // even though the app-server transport is shared.
  env.CHISO_CHAT_SESSION_ID = env.MUXTERM_CHAT_SESSION_ID = session.id;
  env.CHISO_CHAT_ORIGIN_FILE = env.MUXTERM_CHAT_ORIGIN_FILE = session.originFile;
  const servers = { chiso: { command: chiso, args: ['mcp'], env } };
  if (existsSync(join(dataDir, 'connections', 'github-enabled'))) {
    const githubEnv = { ...env };
    for (const key of ['PATH', 'HOME', 'XDG_CONFIG_HOME', 'GH_CONFIG_DIR']) {
      if (process.env[key]) githubEnv[key] = process.env[key];
    }
    servers.github = { command: chiso, args: ['connection-mcp', 'github'], env: githubEnv };
  }
  if (existsSync(join(dataDir, 'connections', 'remote.json')))
    servers.remote = { command: chiso, args: ['connection-mcp', 'remote'], env };
  const microsoftRoot = join(dataDir, 'connections', 'microsoft-graph');
  if (existsSync(join(microsoftRoot, 'personal', 'enabled'))) {
    const microsoftEnv = { ...env };
    for (const key of ['PATH', 'HOME']) if (process.env[key]) microsoftEnv[key] = process.env[key];
    servers.microsoft_personal = { command: chiso, args: ['connection-mcp', 'microsoft-personal'], env: microsoftEnv };
  }
  return { mcp_servers: { ...servers, ...userMcpServerMap() } };
}

class CodexRuntime {
  constructor() {
    this.pending = new Map();
    this.adapters = new Set();
    this.byThread = new Map();
    this.nextId = 0;
    this.closed = false;
    this.stopping = false;
    this.stderr = '';
    this.incidentId = randomUUID();
    this.process = spawn(agentCommand('codex', 'MUXTERM_CODEX_COMMAND'), ['app-server', '--stdio', '-c', 'model_reasoning_summary="none"', '-c', 'tools.update_plan.enabled=true'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.process.stderr.on('data', data => { this.stderr = (this.stderr + data).slice(-4000); });
    readline.createInterface({ input: this.process.stdout }).on('line', line => this.onLine(line));
    this.process.on('error', error => this.fail(error));
    this.process.on('exit', (code, signal) => this.fail(new Error(
      `Codex app-server exited (${signal || code}): ${this.stderr}`)));
    this.ready=this.initialize().then(value=>{this.observedReady=true;return value;}).catch(error=>{this.fail(error);this.process.stdin?.end();if(this.process.pid&&this.process.exitCode===null) this.process.kill('SIGTERM');throw error;});
  }

  request(method, params, timeoutMs = 0) {
    if (this.closed || this.process.exitCode !== null || this.process.stdin.destroyed)
      return Promise.reject(new Error('Codex app-server is closed'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      let timer;
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      if (timeoutMs > 0) timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Codex metadata request timed out'));
      }, timeoutMs);
      this.process.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }

  async initialize() {
    await this.request('initialize', { clientInfo: { name: 'chiso', title: 'chiso SDK chat', version: '1' }, capabilities: { experimentalApi: true } });
    this.process.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
  }

  onLine(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id !== undefined) {
      if (message.method) {
        const adapter = this.byThread.get(message.params?.threadId);
        if (adapter) adapter.onServerRequest(message);
        else this.process.stdin.write(JSON.stringify({ id: message.id, error: { code: -32601, message: 'Unsupported request' } }) + '\n');
        return;
      }
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else pending.resolve(message.result);
      return;
    }
    const threadId = message.params?.threadId;
    const adapter = this.byThread.get(threadId) || [...this.adapters].find(item => item.childThreads.has(threadId));
    adapter?.onNotification(message.method, message.params);
  }

  register(adapter, threadId) {
    if (this.closed) throw new Error('Codex app-server is closed');
    this.adapters.add(adapter);
    this.byThread.set(threadId, adapter);
  }

  async detach(adapter) {
    this.adapters.delete(adapter);
    const registered=this.byThread.get(adapter.session.nativeId)===adapter;
    if (registered) this.byThread.delete(adapter.session.nativeId);
    if (!this.closed && registered && adapter.session.nativeId)
      await this.request('thread/unsubscribe', { threadId: adapter.session.nativeId });
  }

  fail(error) {
    if (this.closed) return;
    this.closed = true;
    if (sharedRuntime === this) sharedRuntime = undefined;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    for (const adapter of this.adapters) adapter.fail(error);
    this.adapters.clear();
    this.byThread.clear();
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    this.fail(new Error('Codex app-server stopped'));
    this.process.stdin.end();
    if (this.process.exitCode === null) this.process.kill('SIGTERM');
  }
}

export async function stopCodexRuntime() {
  await sharedRuntime?.stop();
}

// Selection metadata only: no thread or project evidence is admitted here.
export async function codexMemoryDefaults(cwd) {
  let config, timer;
  try {
    const server = runtime();
    await Promise.race([server.ready, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Codex metadata initialization timed out')), 15000);
    })]);
    ({ config } = await server.request('config/read', { cwd, includeLayers: false }, 15000));
  } catch { throw new Error('Could not inspect the default Codex connection'); }
  finally { clearTimeout(timer); }
  if (!config || (config.model_provider || 'openai') !== 'openai' ||
      config.openai_base_url || config.model_providers?.openai || process.env.OPENAI_BASE_URL)
    throw new Error('Background memory cannot preserve this custom Codex provider route yet');
  return { model: config.model || '', effort: config.model_reasoning_effort || '' };
}

export async function codexAuthenticated() {
  const server = runtime();
  await server.ready;
  const result = await server.request('account/read', { refreshToken: false });
  return !!result.account || result.requiresOpenaiAuth === false;
}

export class CodexStream {
  constructor(session, emit, onFailure = null, catalogOnly = false) {
    this.session = session;
    this.goalSourceId = randomUUID();
    this.goalObservationSequence = 0;
    this.emit = (id, type, data = {}) => emit(id, type,
      type === 'session.started' ? { ...data, goalSourceId:this.goalSourceId } : data);
    this.onFailure = onFailure;
    this.catalogOnly = catalogOnly;
    this.runtime = runtime();
    this.userInputRequests = new Map();
    this.textByItem = new Map();
    this.phaseByItem = new Map();
    this.inputIds = [];
    this.cancelRequested = false;
    this.childThreads = new Map();
    this.goalSequence = 0;
    this.ready = this.initialize().catch(error => {
      this.fail(error);
      if(this.runtime.byThread.get(this.session.nativeId)===this) {
        if(this.previousAdapter&&this.runtime.adapters.has(this.previousAdapter)) this.runtime.byThread.set(this.session.nativeId,this.previousAdapter);
        else this.runtime.byThread.delete(this.session.nativeId);
      }
      this.runtime.adapters.delete(this);throw error;
    });
  }

  request(method, params) { return this.runtime.request(method, params); }

  answerUserInput(questionId, answers) {
    const pending = this.userInputRequests.get(questionId);
    if (!pending) throw new Error('This question is no longer waiting for an answer');
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw new Error('Invalid question answers');
    const response = {};
    for (const question of pending.questions) {
      const answer = answers[question.id];
      if (typeof answer !== 'string' || !answer.trim() || answer.length > 4096) throw new Error('Answer each question before sending');
      if (question.options?.length && !question.isOther && !question.options.some(option => option.label === answer))
        throw new Error('Choose one of the offered answers');
      response[question.id] = { answers: [answer.trim()] };
    }
    this.userInputRequests.delete(questionId);
    this.runtime.process.stdin.write(JSON.stringify({ id: pending.rpcId, result: { answers: response } }) + '\n');
    this.emit(this.session.id, 'question.answered', { itemId: questionId });
    return { status: 'accepted' };
  }

  async initialize() {
    await this.runtime.ready;
    if (this.catalogOnly) return;
    const options = { cwd: this.session.cwd, additionalDirectories: this.session.sourceFolders, approvalPolicy: 'never', sandbox: this.sandboxName(), config: mcpConfig(this.session) };
    // Native goals can start turns without calling run(), so apply the chat's
    // selection before the thread starts or resumes.
    if (this.session.model) options.model = this.session.model;
    if (this.session.effort) options.config.model_reasoning_effort = this.session.effort;
    if (this.session.continuationHistory?.length) options.persistExtendedHistory = true;
    if (this.session.developerInstructions) options.developerInstructions = this.session.developerInstructions;
    const fresh = !this.session.nativeId;
    this.usageTurns = new Map();
    this.resumed = !fresh;
    this.threadUsage = fresh ? Object.fromEntries(tokenFields.map(field => [field, 0])) : undefined;
    // Subscribe before resuming a known thread: its active goal can emit the
    // first turn frame in the same stdout chunk as the resume acknowledgement.
    if(this.session.nativeId) {this.previousAdapter=this.runtime.byThread.get(this.session.nativeId);this.runtime.register(this,this.session.nativeId);}
    const result = await this.request(this.session.nativeId ? 'thread/resume' : 'thread/start',
      this.session.nativeId ? { threadId: this.session.nativeId, excludeTurns:true, initialTurnsPage:{limit:1,itemsView:'notLoaded'}, ...options } : options);
    this.session.nativeId = result.thread.id;
    this.runtime.register(this, result.thread.id);
    const live=result.initialTurnsPage?.data?.[0];
    if(!this.activeTurn && result.thread.status?.type==='active' && live?.status==='inProgress') this.onNotification('turn/started',{threadId:result.thread.id,turn:live});
    if (fresh && this.session.continuationHistory?.length) {
      const items = this.session.continuationHistory.map(({ role, text }) => ({
        type: 'message',
        role,
        content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }],
      }));
      await this.request('thread/inject_items', { threadId: result.thread.id, items });
    }
    this.session.model ||= result.thread.model || '';
    this.threadModel = result.model;
    this.modelProvider = result.modelProvider;
    const standardTier = tier => !tier || tier === 'default';
    if (result.modelProvider === 'openai' && standardTier(result.serviceTier) && !process.env.OPENAI_BASE_URL) {
      try {
        const [account, settings, catalog] = await Promise.all([
          this.request('account/read', { refreshToken: false }),
          this.request('config/read', { cwd: this.session.cwd, includeLayers: false }),
          this.request('model/list', { includeHidden: true, limit: 100 }),
        ]);
        const config = settings.config;
        if (account.account?.type === 'chatgpt') {
          this.usagePricing = { reason: 'ChatGPT subscription charges are unavailable for individual turns.' };
        } else if (account.account?.type === 'apiKey' && config &&
            !config.openai_base_url && standardTier(config.service_tier) && !config.model_providers?.openai) {
          this.usagePricing = {
            reason: chisoEnv('MUXTERM_CODEX_OPENAI_PROJECT_TIER') === 'standard' ? undefined
              : 'The OpenAI project default service tier is unconfirmed.',
            nonstandardModels: new Set((catalog.data || []).filter(model => !standardTier(model.defaultServiceTier))
              .map(model => model.model || model.id)),
          };
        }
      } catch { /* Billing is unknown when the runtime cannot identify the account or route. */ }
    }
    this.session.effort ||= result.thread.reasoningEffort || '';
    this.emit(this.session.id, 'session.started', { nativeId: result.thread.id,
      capabilities: { approvals: false, transcript_read: false, interrupt: true,
        live_input: false, attributed_service_input: false, native_steering: true } });
    try {
      const sequence = this.goalSequence;
      const observation = {goalSequence:++this.goalObservationSequence,at:new Date().toISOString()};
      const current = await this.request('thread/goal/get', { threadId: result.thread.id });
      if (sequence === this.goalSequence) this.emit(this.session.id, 'goal.snapshot', { ...this.goalSnapshot(current.goal,observation), raw: current });
    } catch (error) {
      this.emit(this.session.id, 'goal.capability', { message: `Native goal snapshot unavailable: ${error.message}` });
    }
  }

  async options() {
    await this.ready;
    const models = [];
    let cursor = null;
    do {
      const page = await this.request('model/list', { cursor, includeHidden: false, limit: 100 });
      for (const model of page.data || []) if (!model.hidden) models.push({
        id: model.model || model.id, label: model.displayName || model.model || model.id,
        efforts: (model.supportedReasoningEfforts || []).map(option => option.reasoningEffort),
        defaultEffort: model.defaultReasoningEffort || '',
      });
      cursor = page.nextCursor;
    } while (cursor);
    let configuredModel = '';
    const unlistedEfforts = ['low', 'medium', 'high', 'xhigh'];
    try {
      const settings = await this.request('config/read', { includeLayers: false });
      configuredModel = settings.config?.model || '';
    } catch { /* Older Codex builds may not expose config/read. */ }
    if (configuredModel && !models.some(model => model.id === configuredModel))
      models.unshift({ id: configuredModel, label: configuredModel, efforts: unlistedEfforts, defaultEffort: '', unlisted: true });
    if (this.session.model && !models.some(model => model.id === this.session.model))
      models.unshift({ id: this.session.model, label: this.session.model, efforts: unlistedEfforts, defaultEffort: '', unlisted: true });
    return { model: this.session.model || '', effort: this.session.effort || '', defaultModel: configuredModel, models };
  }

  goalSnapshot(goal, observation = {goalSequence:++this.goalObservationSequence,at:new Date().toISOString()}) {
    return { goal: goal?.objective || '', goalState: goal?.status || 'cleared',
      goalNativeId:this.session.nativeId, goalSourceId:this.goalSourceId, goalCreatedAt:goal?.createdAt || 0,
      ...observation };
  }

  async readGoal() {
    await this.ready;
    for (let attempt = 0; attempt < 3; attempt++) {
      const sequence = this.goalSequence;
      const observation = {goalSequence:++this.goalObservationSequence,at:new Date().toISOString()};
      const current = await this.request('thread/goal/get', { threadId: this.session.nativeId });
      if (sequence === this.goalSequence) return { ...this.goalSnapshot(current.goal,observation), raw:current };
    }
    throw new Error('Native goal changed during snapshot; read again');
  }

  async goal(action, objective, paused = false) {
    await this.ready;
    let result;
    if (action === 'clear') {
      const cleared = await this.request('thread/goal/clear', { threadId: this.session.nativeId });
      result = { ...cleared, goal: null };
    } else {
      // Resume changes status on the current native objective. Sending the
      // ledger's saved text here would undo an agent edit racing this control.
      const current = action === 'resume' ? await this.readGoal() : null;
      try {
        result = await this.request('thread/goal/set', { threadId: this.session.nativeId,
          ...(action === 'set' || action === 'resume' && !current.goal ? { objective } : {}),
          ...(action === 'pause' || (action === 'set' && paused) ? { status: 'paused' }
            : action === 'resume' || action === 'set' ? { status: 'active' } : {}) });
      } catch (error) {
        // Preserve a definitive native refusal, without imposing that provider's
        // limit on Chiso storage or on other native adapters.
        if (/^goal objective must be at most [0-9]+ characters$/i.test(error.message || ''))
          return { unsupported: true, message: error.message };
        throw error;
      }
      if (!result.goal?.objective || !result.goal?.status) throw new Error('Native goal acknowledgement has no goal snapshot; inspect before retrying');
    }
    return { ...await this.readGoal(), native: result };
  }

  sandboxName() {
    return this.session.permission === 'read-only' ? 'read-only'
      : this.session.permission === 'workspace-write' ? 'workspace-write' : 'danger-full-access';
  }

  sandboxPolicy() {
    return this.session.permission === 'read-only' ? { type: 'readOnly', networkAccess: false }
      : this.session.permission === 'workspace-write' ? { type: 'workspaceWrite', writableRoots: [this.session.cwd, ...this.session.sourceFolders], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
      : { type: 'dangerFullAccess' };
  }

  async run(input) {
    await this.ready;
    this.session.busy = true;
    const model = input.model || this.session.model;
    const turn = { id: null, model, inputIds: [input.id], pending: 1, pendingIds: new Set([input.id]), completed: null, deferred: [] };
    this.activeTurn = turn;
    this.inputIds = turn.inputIds;
    this.cancelRequested = false;
    this.textByItem.clear();
    this.phaseByItem.clear();
    try {
      const result = await this.request('turn/start', { threadId: this.session.nativeId,
        summary: 'none',
        approvalPolicy: 'never', sandboxPolicy: this.sandboxPolicy(),
        ...(model ? { collaborationMode: { mode: this.session.mode === 'plan' ? 'plan' : 'default', settings: { model, reasoning_effort: input.effort || this.session.effort || null, developer_instructions: null } } } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        input: codexInput(input) });
      turn.id ||= result.turn.id;
      if (model) this.threadModel = model;
      if (!turn.completed) this.turnId = result.turn.id;
      this.emit(this.session.id, 'input.accepted', { inputId: input.id, generationId: turn.id, kind: input.kind, source: input.source,
        text: input.displayContent ?? input.content,
        attachments: (input.attachments || []).map(({ id, name, kind }) => ({ id, name, kind })) });
    } catch (error) {
      if (!turn.completed) {
        this.session.busy = false;
        if (this.activeTurn === turn) this.activeTurn = null;
      }
      throw error;
    } finally {
      turn.pendingIds.delete(input.id);
      turn.pending--;
      this.finishTurn(turn);
    }
  }

  async steer(input) {
    await this.ready;
    const turn = this.activeTurn;
    if (!turn || !this.turnId || turn.completed || !this.session.busy) throw new Error('No active Codex turn to steer');
    const turnId = this.turnId;
    turn.pending++;
    turn.pendingIds.add(input.id);
    try {
      const result = await this.request('turn/steer', { threadId: this.session.nativeId, expectedTurnId: input.expectedGenerationId || turnId,
        clientUserMessageId: input.id, input: codexInput(input) });
      if (result?.turnId !== turnId) throw new Error('Codex returned an unexpected steer turn ID; inspect the native session before retrying');
      turn.inputIds.push(input.id);
      this.emit(this.session.id, 'input.accepted', { inputId: input.id, generationId: turnId, kind: 'steer', source: input.source,
        text: input.displayContent ?? input.content,
        attachments: (input.attachments || []).map(({ id, name, kind }) => ({ id, name, kind })) });
    } finally {
      turn.pendingIds.delete(input.id);
      turn.pending--;
      this.finishTurn(turn);
    }
  }

  finishTurn(turn) {
    if (!turn.completed || turn.pending || turn.finished || turn.uncertain) return;
    turn.finished = true;
    if (this.activeTurn === turn) {
      this.activeTurn = null;
      this.turnId = null;
      this.session.busy = false;
    }
    this.rememberUsageTurn(turn);
    this.emitTurnUsage(turn.id, true);
    const completed = turn.completed;
    this.emit(this.session.id, this.cancelRequested || completed.status === 'interrupted' ? 'turn.cancelled'
      : completed.status === 'completed' ? 'turn.completed' : 'error',
      { inputIds: turn.inputIds, generationId: completed.id, message: completed.error?.message || completed.status });
    for (const [method, params] of turn.deferred) this.onNotification(method, params);
  }

  rememberUsageTurn(active) {
    let turn = this.usageTurns.get(active.id);
    if (turn) return turn;
    turn = { model: active.model || this.threadModel, reason: active.usageReason, usd: 0, final: false };
    this.usageTurns.set(active.id, turn);
    if (this.usageTurns.size > 32) this.usageTurns.delete(this.usageTurns.keys().next().value);
    return turn;
  }

  emitTurnUsage(id, final) {
    const turn = this.usageTurns.get(id);
    if (!turn) return;
    turn.final ||= final;
    const { usage, model, usd, pricing } = turn;
    const reason = turn.reason || (!usage ? 'Codex has not reported token usage for this turn.' : undefined);
    this.emit(this.session.id, 'usage.observed', {
      generationId: id, kind: 'turn-total', model, provider: this.modelProvider,
      raw: { ...usage, ...(turn.cacheWritesUnknown ? { cacheWriteInputTokens: undefined } : {}),
        unavailable: usage ? undefined : true, partial: !turn.final || !!turn.incomplete,
        tokenSource: usage ? 'reported' : undefined,
        attribution: [[this.modelProvider, model].filter(Boolean).join(' / ')].filter(Boolean),
        costSource: reason ? 'unavailable' : 'estimated', costUnavailableReason: reason,
        estimatedCostUsd: reason ? undefined : usd, pricing: reason ? undefined : pricing },
    });
  }

  observeUsage({ turnId, tokenUsage }) {
    const total = usageCounters(tokenUsage?.total);
    const last = usageCounters(tokenUsage?.last);
    if (!turnId || !total || !last) return;
    const active = this.activeTurn;
    let turn = this.usageTurns.get(turnId);
    if (!turn && active?.id !== turnId) {
      // Cold resume replays the previous turn's persisted counters after the RPC response.
      if (this.resumed && !this.threadUsage && !active) this.threadUsage = total;
      return;
    }
    const before = this.threadUsage;
    if (before && tokenFields.every(field => total[field] === before[field])) return;
    const change = before ? usageDifference(total, before) : last;
    // Lower cumulative snapshots are stale. Compaction can reset context size
    // independently of these running request counters.
    if (!change) return;
    turn ||= this.rememberUsageTurn(active);
    this.threadUsage = total;
    this.emit(this.session.id, 'usage.observed', {
      generationId: turnId, kind: 'thread-total', raw: { ...total, tokenSource: 'reported',
        cacheWriteInputTokens: tokenUsage.total.cacheWriteInputTokens },
    });
    // A cumulative jump can include responses whose model or turn is unknown.
    const contiguous = tokenFields.every(field => change[field] === last[field]);
    const measured = contiguous ? change : last;
    if (!turn.usage) turn.usage = { ...measured };
    else for (const field of tokenFields) turn.usage[field] += measured[field];
    turn.incomplete ||= !contiguous;
    turn.cacheWritesUnknown ||= tokenUsage.last.cacheWriteInputTokens === undefined;
    const route = this.usagePricing;
    const cost = route?.nonstandardModels?.has(turn.model)
      ? { reason: 'Codex advertises a different default tier for this model.' }
      : priceRequest(turn.model, last, route, turn.cacheWritesUnknown);
    turn.reason ||= !contiguous ? 'One or more responses could not be attributed to this turn.' : cost.reason;
    if (!turn.reason) {
      turn.usd += cost.usd;
      turn.pricing = cost.pricing;
    }
    this.emitTurnUsage(turnId, turn.final);
  }

  onServerRequest(message) {
        if (message.method === 'item/tool/requestUserInput' && message.params?.threadId === this.session.nativeId) {
          const questions = message.params.questions;
          if (!Array.isArray(questions) || !questions.length || questions.length > 3 ||
              questions.some(question => typeof question.id !== 'string' || typeof question.question !== 'string')) {
            this.runtime.process.stdin.write(JSON.stringify({ id: message.id, error: { code: -32602, message: 'Invalid questions' } }) + '\n');
            return;
          }
          const questionId = randomUUID();
          this.userInputRequests.set(questionId, { rpcId: message.id, questions, turnId: message.params.turnId });
          this.emit(this.session.id, 'question.requested', { itemId: questionId,
            raw: { questions, isBlocking: message.params.isBlocking !== false } });
        } else this.runtime.process.stdin.write(JSON.stringify({ id: message.id, error: { code: -32601, message: 'Unsupported request' } }) + '\n');
  }

  onNotification(method, p) {
    if (!p) return;
    if (method === 'serverRequest/resolved' && p.threadId === this.session.nativeId) {
      for (const [questionId, request] of this.userInputRequests) {
        if (request.rpcId !== p.requestId) continue;
        this.userInputRequests.delete(questionId);
        this.emit(this.session.id, 'question.resolved', { itemId: questionId });
        break;
      }
      return;
    }
    const childId = this.childThreads.has(p.threadId) ? p.threadId : null;
    if (childId) {
      if (method === 'item/agentMessage/delta' && p.delta)
        this.emit(this.session.id, 'delegate.message', { childSessionId: childId, text: p.delta });
      else if (method === 'item/completed' && p.item?.type === 'agentMessage' && p.item.text)
        this.emit(this.session.id, 'delegate.message', { childSessionId: childId, text: p.item.text, complete: true });
      // Codex reports this item's lifecycle through kind on item/started.
      else if (method === 'item/started' && p.item?.type === 'subAgentActivity' && p.item.agentThreadId) {
        if (p.item.kind === 'started') {
          this.childThreads.set(p.item.agentThreadId, p.item.agentPath || 'Agent');
          this.emit(this.session.id, 'delegate.spawned', { childSessionId: p.item.agentThreadId,
            parentSessionId: childId, agent: p.item.agentPath || 'Agent', toolId: p.item.id });
        } else if (p.item.kind === 'completed') this.emit(this.session.id, 'delegate.completed', {
          childSessionId: p.item.agentThreadId, parentSessionId: childId,
          agent: p.item.agentPath || this.childThreads.get(p.item.agentThreadId) || 'Agent', toolId: p.item.id });
      } else if ((method === 'item/started' || method === 'item/completed') && p.item?.id && !['agentMessage', 'reasoning', 'subAgentActivity'].includes(p.item.type)) {
        this.emit(this.session.id, 'delegate.step', { childSessionId: childId, toolId: p.item.id,
          name: p.item.type || 'Work', kind: method === 'item/started' ? 'started' : 'completed', raw: p.item });
      }
      return;
    }
    if (p.threadId !== this.session.nativeId) return;
    const turn = this.activeTurn;
    if (turn?.completed && turn.pending && (method === 'turn/started' ||
        (p.turnId && p.turnId !== turn.id) ||
        (method === 'turn/completed' && p.turn?.id !== turn.id))) {
      turn.deferred.push([method, p]);
      return;
    }
    if (method === 'model/rerouted' && turn && p.turnId === turn.id) {
      const reason = 'Codex changed models during this turn without request-level model attribution.';
      turn.usageReason = reason;
      const usage = this.usageTurns.get(p.turnId);
      if (usage) {
        usage.reason = reason;
        this.emitTurnUsage(p.turnId, usage.final);
      }
      return;
    }
    if (method === 'thread/compacted' || method === 'item/completed' && p.item?.type === 'contextCompaction') this.emit(this.session.id, 'memory.compacted');
    if (method === 'thread/tokenUsage/updated') {
      this.observeUsage(p);
      return;
    }
    if (method === 'turn/plan/updated' && Array.isArray(p.plan)) {
      const plan = p.plan.map(item => ({ step: item.step, status: item.status === 'inProgress' ? 'in_progress' : item.status }));
      const toolId = `codex-plan:${p.turnId}`;
      this.emit(this.session.id, 'tool.started', { toolId, name: 'update_plan', raw: { plan, explanation: p.explanation } });
      this.emit(this.session.id, 'tool.completed', { toolId, name: 'update_plan', raw: { plan, explanation: p.explanation } });
      return;
    }
    if (method === 'thread/goal/updated' || method === 'thread/goal/cleared') {
      if (p.threadId !== this.session.nativeId) return;
      this.goalSequence++;
      // A delayed notification is a reason to read, not a winning snapshot.
      // Native updatedAt has second precision and cannot order same-second
      // edits/clear/replacement safely. The actual API read supplies current
      // state even when this notification was reordered in transport.
      if (!this.goalRefreshPromise) {
        this.goalRefreshPromise = this.readGoal().then(snapshot => {
          this.emit(this.session.id,'goal.progress',{...snapshot,raw:{notification:p,snapshot:snapshot.raw}});
        }).catch(error => {
          this.emit(this.session.id,'goal.capability',{message:`Native goal observation unavailable: ${error.message}`});
        }).finally(()=>{this.goalRefreshPromise=null;});
      }
      return;
    }
    if (method === 'turn/started') {
      if (!this.activeTurn || this.activeTurn.finished) {
        this.activeTurn = { id: p.turn.id, inputIds: [], pending: 0, pendingIds: new Set(), completed: null, deferred: [] };
        this.inputIds = this.activeTurn.inputIds;
      } else {
        this.activeTurn.id = p.turn.id;
      }
      this.turnId = p.turn.id;
      this.session.busy = true;
      this.textByItem.clear();
      this.phaseByItem.clear();
      this.emit(this.session.id, 'turn.started', { generationId: p.turn.id, model: this.activeTurn.model });
    }
    if (method === 'item/started' && p.item?.type === 'subAgentActivity' && p.item.kind === 'started' && p.item.agentThreadId) {
      this.childThreads.set(p.item.agentThreadId, p.item.agentPath || 'Agent');
      this.emit(this.session.id, 'delegate.spawned', { childSessionId: p.item.agentThreadId,
        parentSessionId: this.session.id, agent: p.item.agentPath || 'Agent', toolId: p.item.id });
    } else if (method === 'item/started' && p.item?.type === 'subAgentActivity' && p.item.kind === 'completed' && p.item.agentThreadId) {
      this.emit(this.session.id, 'delegate.completed', { childSessionId: p.item.agentThreadId,
        parentSessionId: this.session.id, agent: p.item.agentPath || this.childThreads.get(p.item.agentThreadId) || 'Agent', toolId: p.item.id });
    }
    if (method === 'item/started' && p.item?.type === 'agentMessage') {
      this.phaseByItem.set(p.item.id, p.item.phase);
    } else if (method === 'item/agentMessage/delta') {
      this.textByItem.set(p.itemId, (this.textByItem.get(p.itemId) || '') + p.delta);
      if (p.delta) this.emit(this.session.id, this.phaseByItem.get(p.itemId) === 'commentary' ? 'commentary.delta' : 'assistant.delta', { text: p.delta, itemId: p.itemId });
    } else if (method === 'item/completed' && p.item?.type === 'agentMessage') {
      // Keep compatibility with an older app-server that only sends a final item.
      const sent = this.textByItem.get(p.item.id) || '';
      const full = p.item.text || '';
      const rest = full.startsWith(sent) ? full.slice(sent.length) : full;
      const commentary = (p.item.phase || this.phaseByItem.get(p.item.id)) === 'commentary';
      if (rest || commentary) this.emit(this.session.id, commentary ? 'commentary.delta' : 'assistant.delta', { text: rest, itemId: p.item.id, complete: true });
      if (Array.isArray(p.item.questions) && p.item.questions.length) {
        this.emit(this.session.id, 'question.suggested', { itemId: p.item.id,
          raw: { questions: p.item.questions.map((question, index) => ({ id: String(index), header: '',
            question: question.title, isOther: true, isSecret: false,
            options: (question.options || []).map(label => ({ label, description: '' })) })) } });
      }
    } else if (method === 'item/started' && p.item?.type !== 'agentMessage' && p.item?.type !== 'reasoning' && p.item?.type !== 'userMessage') {
      const tool = toolDetails(p.item);
      this.emit(this.session.id, 'tool.started', { name: tool.name, toolId: p.item.id, raw: tool.input });
    } else if (method === 'item/completed' && p.item?.type !== 'agentMessage' && p.item?.type !== 'reasoning' && p.item?.type !== 'userMessage') {
      const tool = toolDetails(p.item);
      this.emit(this.session.id, 'tool.completed', { name: tool.name, toolId: p.item.id,
        raw: tool.output, failed: p.item.status === 'failed' || !!p.item.error });
    } else if (method === 'turn/completed') {
      const turn = this.activeTurn;
      if (turn && (!turn.id || turn.id === p.turn.id) && !turn.completed) {
        turn.id = p.turn.id;
        turn.completed = p.turn;
        this.finishTurn(turn);
      }
    }
  }

  async interrupt(expectedGenerationId) {
    const turnId = this.turnId;
    if (typeof expectedGenerationId === 'string' && (!expectedGenerationId || expectedGenerationId !== turnId))
      return { status: 'not-current', generationId: expectedGenerationId };
    if (turnId) {
      await this.request('turn/interrupt', { threadId: this.session.nativeId, turnId });
      if (this.turnId === turnId) this.cancelRequested = true;
    }
    return { status: 'accepted' };
  }

  async title(mode, name, previousName) {
    await this.ready;
    const current = await this.request('thread/read', { threadId: this.session.nativeId, includeTurns: false });
    const existing = current.thread?.name || '';
    if (mode === 'read') return { name: existing, source: existing ? 'manual' : '' };
    if (mode === 'generated' && existing && existing !== previousName)
      return { name: existing, source: 'manual' };
    await this.request('thread/name/set', { threadId: this.session.nativeId, name });
    return { name, source: mode === 'manual' ? 'manual' : 'generated' };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.userInputRequests.clear();
    await this.ready.catch(() => {});
    await this.runtime.detach(this);
  }

  fail(error) {
    this.userInputRequests.clear();
    if (this.session.busy) {
      const turn = this.activeTurn;
      if (turn) turn.uncertain = true;
      this.session.busy = false;
      this.emit(this.session.id, 'session.uncertain', { inputIds: [...new Set([...(turn?.inputIds || []), ...(turn?.pendingIds || [])])],
        generationId: turn?.id, incidentKey: 'runtime:codex', incidentOccurrence: this.runtime.incidentId,
        message: `Codex app-server stopped before the turn completed: ${error}. The input was not replayed.` });
    }
    this.onFailure?.();
  }
}

// Archive is reversible; thread/delete is the permanent API. Inspect both
// catalogs before retrying a lost acknowledgement, without resuming the thread.
export async function purgeCodexThread(nativeId) {
  const host = runtime();
  await host.ready;
  const sources = ['cli','vscode','exec','appServer','subAgent','subAgentReview',
    'subAgentCompact','subAgentThreadSpawn','subAgentOther','unknown'];
  const locate = async () => {
    for (const archived of [false,true]) {
      const result = await host.request('thread/list', { includedThreadIds:[nativeId],
        limit:100, archived, sourceKinds:sources, modelProviders:[] });
      if (!Array.isArray(result.data) || result.nextCursor)
        throw new Error('Codex native deletion inventory is incomplete');
      if (result.data.some(thread => thread.id === nativeId)) return { archived };
    }
    return null;
  };
  const found = await locate();
  if (!found) return { status:'absent' };
  if (!found.archived) await host.request('thread/archive', { threadId:nativeId });
  try { await host.request('thread/delete', { threadId:nativeId }); }
  catch (error) { if (await locate()) throw error; }
  if (await locate()) throw new Error('Codex still reports the deleted thread');
  return { status:'deleted' };
}

// Read a known turn without resuming a thread, sending input or changing a goal.
// A different/latest turn is never evidence for the interrupted generation.
export async function inspectCodexTurn(nativeId, generationId) {
  const host = runtime();
  await host.ready;
  await host.request('thread/read', {threadId:nativeId,includeTurns:false});
  // Read bounded native receipts, never hydrate an entire long conversation
  // while several chats are recovering from the same memory-pressure event.
  let cursor = null;
  let turn;
  for (let page = 0; page < 4; page++) {
    const result = await host.request('thread/turns/list', {
      threadId:nativeId, cursor, limit:8, sortDirection:'desc', itemsView:'notLoaded',
    });
    if (!Array.isArray(result.data)) throw new Error('Native turn receipt page is invalid');
    turn = result.data.find(item => item.id === generationId);
    if (turn || !result.nextCursor) break;
    cursor = result.nextCursor;
  }
  if (!turn) return { status:'unknown', reason:'The exact interrupted turn was not found in the bounded native receipt window.' };
  let items = [];
  if (turn.status === 'completed') {
    const result = await host.request('thread/items/list', {
      threadId:nativeId, turnId:generationId, limit:64, sortDirection:'desc',
      deferOutput:{commandExecution:true,mcpToolCall:true},
    });
    if (!Array.isArray(result.data)) throw new Error('Native turn item page is invalid');
    items = result.data.map(entry => entry.item).filter(item => item?.type === 'agentMessage').reverse();
    if (items.reduce((bytes,item) => bytes + Buffer.byteLength(item.text || '', 'utf8'), 0) > 2*1024*1024)
      return { status:'unknown', generationId, reason:'The recovered answer exceeds the bounded output window; inspect the native transcript.' };
  }
  let goal;
  try { goal=(await host.request('thread/goal/get', {threadId:nativeId})).goal; } catch { /* Older runtimes may lack goals. The host retains goal uncertainty. */ }
  return { status:turn.status, generationId:turn.id, items, error:turn.error, goal };
}

export async function inspectCodexGoal(nativeId) {
 const host=runtime();await host.ready;
 const current=await host.request('thread/goal/get',{threadId:nativeId});
 return {goal:current.goal?.objective || '',goalState:current.goal?.status || 'cleared',
   goalNativeId:nativeId,goalCreatedAt:current.goal?.createdAt || 0};
}
