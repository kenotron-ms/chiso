import { execFile, spawn, spawnSync } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { readFileSync, accessSync, statSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, constants } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { join, delimiter, isAbsolute } from 'node:path';
import * as acp from '@agentclientprotocol/sdk';
import { OpenCodeGoalClient } from './opencode-goal-client.mjs';
import { importOpenCodeCredentials } from './opencode-credentials.mjs';
import { acknowledgeInboxReminder, readInboxReminder } from './inbox-reminder.mjs';
import { chisoEnv, instanceStateDir, instanceMcpEnv } from './instance-xdg.mjs';

const profiles = {
  opencode: { command: 'opencode', args: ['acp'], env: 'MUXTERM_ACP_OPENCODE_COMMAND', mcp: true },
  antigravity: { command: 'agy', args: ['acp'], env: 'MUXTERM_ACP_ANTIGRAVITY_COMMAND', mcp: true },
};

export const isACPHarness = harness => Object.hasOwn(profiles, harness);

const runtimes = new Map();

function openCodeStateDirectory(session) {
  const scope = createHash('sha256').update(session.scope || 'local').digest('hex');
  const chat = createHash('sha256').update(session.id).digest('hex');
  return join(instanceStateDir(), 'sdk-chat', 'opencode-state', scope, chat);
}
const closingNativeRuntimes = new Map();
export function observeACPRuntimes() {
 return Object.keys(profiles).map(harness=>{
  const running=[...runtimes.values()].filter(r=>r.harness===harness&&r.process?.pid&&r.process.exitCode===null&&!r.exitError);
  return {harness,state:running.length?(running.some(r=>r.observedReady)?'running':'starting'):'stopped',generation:running.map(r=>r.process.pid).sort().join(':')};
 });
}
function opencodeEnvironment(mcpServers, bridge, state = bridge?.state) {
  let config = {};
  if (process.env.OPENCODE_CONFIG_CONTENT) {
    try { config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT); }
    catch { throw new Error('OpenCode inline configuration is not valid JSON'); }
  }
  const servers = Object.fromEntries(mcpServers.map(server => [server.name, {
    type: 'local', command: [server.command, ...server.args],
    environment: Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
  }]));
  if(config.plugins!==undefined&&!Array.isArray(config.plugins))throw new Error('OpenCode inline plugins must be an array');
  if (bridge) config.plugins = [...(config.plugins || []), bridge.pluginDir];
  else if(!state)config.plugins=[...(config.plugins||[]),'-opencode.goal'];
  return { ...process.env, ...(state?{XDG_DATA_HOME:join(state,'data'),XDG_STATE_HOME:join(state,'state')}:{}),
    ...(bridge?{CHISO_OPENCODE_GOAL_SOCKET_ROOT:bridge.root,CHISO_OPENCODE_GOAL_TOKEN:bridge.token}:{}), OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config,
    mcp: { ...config.mcp, servers: { ...config.mcp?.servers, ...servers } },
  }) };
}

function openCodeCommand() {
  const installed = join(homedir(), '.opencode', 'bin', 'opencode');
  return chisoEnv(profiles.opencode.env) || (existsSync(installed) ? installed : profiles.opencode.command);
}

const execOpenCode = promisify(execFile);

function openCodeHistoryID(prefix, time) {
  const ordered = (BigInt(time) << 12n).toString(16).padStart(12, '0');
  return `${prefix}_${ordered}${randomUUID().replaceAll('-', '').slice(0, 14)}`;
}

// Seed through ACP so OpenCode owns the project identity, version and settings
// included by its native export. Import only historical conversation text.
export async function prepareOpenCodeContinuation(session, history) {
  const seed = new ACPStream(session, () => {});
  try {
    await seed.ready;
    const selection = seed.options();
    session.model ||= selection.model;
    session.effort ||= selection.effort;
    if (!selection.models.some(model => model.id === session.model) ||
        selection.model !== session.model || selection.effort !== session.effort)
      throw new Error('Choose an available OpenCode model and effort');
  }
  finally { await seed.close(); }
  const command = openCodeCommand();
  const environment={...seed.runtime.environment};
  if(seed.runtime.nativeGoalBridge){
    const config=JSON.parse(environment.OPENCODE_CONFIG_CONTENT);
    config.plugins=(config.plugins||[]).filter(plugin=>plugin!==seed.runtime.nativeGoalBridge.pluginDir);
    environment.OPENCODE_CONFIG_CONTENT=JSON.stringify(config);
    delete environment.CHISO_OPENCODE_GOAL_SOCKET_ROOT;
    delete environment.CHISO_OPENCODE_GOAL_TOKEN;
  }
  const options = { cwd: session.cwd, env: environment,
    timeout: 25_000, maxBuffer: 2 << 20 };
  // Keep CLI errors generic because providers may put configuration details in stderr.
  const run = async args => {
    try { return (await execOpenCode(command, args, options)).stdout; }
    catch { throw new Error(`OpenCode session ${args[1]} failed`); }
  };
  const exported = JSON.parse(await run(['session', 'export', '--standalone', session.nativeId]));
  if (exported.info?.id !== session.nativeId || !Array.isArray(exported.messages) || exported.messages.some(message => ['user', 'assistant'].includes(message.type)))
    throw new Error('OpenCode export did not return an empty destination session');
  const [providerID, ...modelParts] = session.model.split('/');
  const modelID = modelParts.join('/');
  if (!providerID || !modelID) throw new Error('OpenCode continuation requires a provider-qualified model');
  const model = { providerID, id: modelID, variant: session.effort || 'default' };
  const current = Date.now();
  const messages = history.map(({ role, text, at }, index) => {
    const idTime = current - history.length + index;
    const id = openCodeHistoryID('msg', idTime);
    const created = Date.parse(at) || idTime;
    if (role === 'user') return { id, time: { created }, type: role, text, files: [] };
    return { id, time: { created, completed: created }, type: role, agent: 'build', model,
      content: [{ type: 'text', text }], finish: 'stop', rawFinish: 'stop', cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } };
  });
  const dir = await mkdtemp(join(tmpdir(), 'chiso-opencode-continuation-'));
  try {
    const file = join(dir, 'history.json');
    await writeFile(file, JSON.stringify({ info: exported.info, messages }), { mode: 0o600 });
    // The v2 importer rejects an existing ID even when the seed is empty.
    await run(['session', 'delete', '--standalone', session.nativeId]);
    await run(['session', 'import', '--standalone', '--directory', session.cwd, file]);
    const imported = JSON.parse(await run(['session', 'export', '--standalone', session.nativeId]));
    if (imported.info?.id !== session.nativeId ||
        !messages.every(message => imported.messages?.some(item => item.id === message.id)))
      throw new Error('OpenCode did not retain the imported conversation');
  } finally { await rm(dir, { recursive: true, force: true }); }

  const resumed = new ACPStream({ ...session }, () => {});
  try { await resumed.ready; }
  finally { await resumed.close(); }
}

class ACPRuntime {
  constructor(harness, key, session, mcpServers) {
    this.harness = harness;
    this.key = key;
    this.adapters = new Map();
    this.pendingCommands = new Map();
    this.sessionInit = Promise.resolve();
    this.exited = new Promise(resolve => { this.resolveExit = resolve; });
    this.stderr = '';
    this.ready=this.launch(session,mcpServers).catch(error=>{this.onExit(error);throw error;});
  }
  async launch(session,mcpServers) {
    const harness=this.harness;
    const previous=closingNativeRuntimes.get(this.key);
    if(previous){await previous.waitForActualExit();if(closingNativeRuntimes.get(this.key)===previous)closingNativeRuntimes.delete(this.key);}
    if(this.stopping)throw new Error('Native runtime startup was stopped before launch');
    const profile = profiles[harness];
    const launch = harness === 'antigravity' ? antigravityLaunch() : null;
    const command = harness === 'opencode' ? openCodeCommand() : launch?.command || chisoEnv(profile.env) || profile.command;
    if (harness === 'opencode') {
      const version = spawnSync(command, ['--version'], {encoding:'utf8',timeout:5000});
      const supported = version.status===0 && /(?:^|\s)v?2\.4\.6(?:\s|$)/.test(version.stdout.trim());
      const state = openCodeStateDirectory(session);
      const marker=join(state,'.chiso-native-goals-v1');
      const major2=version.status===0&&/(?:^|\s)v?2\./.test(version.stdout.trim());
      if(existsSync(marker)||(!session.nativeId&&major2)){
        mkdirSync(state,{recursive:true,mode:0o700});
        if(!existsSync(marker))writeFileSync(marker,version.stdout.trim(),{mode:0o600,flag:'wx'});
        this.nativeStateRoot=state;
      }
      if(supported&&this.nativeStateRoot){
        const source=readFileSync(new URL('./opencode-native-goal.mjs',import.meta.url));
        const pluginDir=join(state,'goal-transport-'+createHash('sha256').update(source).digest('hex').slice(0,16));
        mkdirSync(pluginDir,{recursive:true,mode:0o700});
        writeFileSync(join(pluginDir,'server.mjs'),source,{mode:0o600});
        writeFileSync(join(pluginDir,'package.json'),JSON.stringify({name:'@chiso/opencode-native-goal',type:'module',exports:{'.':'./server.mjs','./server':'./server.mjs'}}),{mode:0o600});
        this.nativeGoalBridge={state,pluginDir,root:mkdtempSync(join(tmpdir(),'chiso-opencode-goal-')),token:randomUUID()};
      }
    }
    this.environment=harness==='opencode'?opencodeEnvironment(mcpServers,this.nativeGoalBridge,this.nativeStateRoot):launch?.env||process.env;
    if (harness === 'opencode' && this.nativeStateRoot) {
      await importOpenCodeCredentials(command, opencodeEnvironment([]),
        opencodeEnvironment([], null, this.nativeStateRoot), session.cwd);
      if (this.stopping) throw new Error('Native runtime was stopped during credential preparation');
    }
    this.process = spawn(command, launch?.args || profile.args, {
      ...(harness === 'antigravity' ? { cwd: session.cwd } : {}),
      env: this.environment,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.process.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk).slice(-4000); });
    this.process.on('error', error => this.onExit(error));
    this.process.on('exit', (code, signal) => this.onExit(new Error(
      `${harness} ACP process exited (${signal || code}): ${this.stderr}`)));
    const stream = acp.ndJsonStream(Writable.toWeb(this.process.stdin), Readable.toWeb(this.process.stdout));
    this.connection = new acp.ClientSideConnection(() => ({
      sessionUpdate: params => {
        const adapter = this.adapters.get(params.sessionId);
        if (adapter) adapter.onUpdate(params);
        else if (params.update?.sessionUpdate === 'available_commands_update')
          this.pendingCommands.set(params.sessionId, params);
      },
      requestPermission: params => this.adapters.get(params.sessionId)?.onPermission(params)
        || { outcome: { outcome: 'cancelled' } },
      createElicitation: params => this.adapters.get(params.sessionId)?.onElicitation(params)
        || { action: 'cancel' },
    }), stream);
    return await this.connection.initialize({ protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: harness === 'opencode' ? { elicitation: { form: {} } } : {} })
      .then(async result => {
        if (result.protocolVersion !== acp.PROTOCOL_VERSION)
          throw new Error(`Unsupported ACP version: ${result.protocolVersion}`);
        if (harness === 'antigravity' && antigravityMode() === 'api-key') {
          if (!result.authMethods?.some(method => method.id === 'gemini-api-key'))
            throw new Error('Antigravity CLI does not advertise Gemini API key authentication');
          await this.connection.authenticate({ methodId: 'gemini-api-key' });
        }
        this.observedReady=true;
        return result;
      });
  }

  register(adapter) {
    this.adapters.set(adapter.session.nativeId, adapter);
    const commands = this.pendingCommands.get(adapter.session.nativeId);
    if (commands) { this.pendingCommands.delete(adapter.session.nativeId); adapter.onUpdate(commands); }
  }
  detach(adapter) {
    if (this.adapters.get(adapter.session.nativeId) === adapter)
      this.adapters.delete(adapter.session.nativeId);
  }
  onExit(error) {
    if (this.exitError) return;
    this.exitError = error;
    this.resolveExit(error);
    if (runtimes.get(this.key) === this) runtimes.delete(this.key);
    if(this.nativeGoalBridge?.pid)closingNativeRuntimes.set(this.key,this);
    for (const adapter of this.adapters.values()) adapter.onExit(error);
    this.adapters.clear();
    if(this.nativeGoalBridge)void rm(this.nativeGoalBridge.root,{recursive:true,force:true}).catch(()=>{});
  }
  async waitForActualExit() {
    const deadline=Date.now()+8000;
    const live=pid=>{try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}};
    while(Date.now()<deadline){
      const parent=this.process&&this.process.exitCode===null&&this.process.signalCode===null;
      const child=this.nativeGoalBridge?.pid&&live(this.nativeGoalBridge.pid);
      if(!parent&&!child)return;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw new Error('The owned native runtime has not confirmed termination; do not start a second goal process');
  }
  async stop(reason) {
    if(this.stopPromise)return this.stopPromise;
    this.stopping=true;
    this.stopPromise=(async()=>{
      this.onExit(reason||new Error(`${this.harness} ACP runtime stopped`));
      this.process?.stdin.end();
      if(this.process?.exitCode===null&&this.process.signalCode===null)this.process.kill('SIGTERM');
      await this.waitForActualExit();
      if(closingNativeRuntimes.get(this.key)===this)closingNativeRuntimes.delete(this.key);
    })();
    return this.stopPromise;
  }
}

function runtime(harness, session, mcpServers) {
  // OpenCode attaches MCP servers to every session in one ACP process's
  // directory. Keep each chat in its own process so origin tokens cannot leak.
  const key = harness === 'opencode' || harness === 'antigravity' ? `${harness}:${session.runtimeKey || session.id}` : harness;
  let current = runtimes.get(key);
  if (!current || current.exitError) { current = new ACPRuntime(harness, key, session, mcpServers); runtimes.set(key, current); }
  return current;
}

export async function stopACPRuntimes() {
  await Promise.all([...runtimes.values()].map(item => item.stop()));
}

export function connectorServers(mcpBin, originFile) {
  if (!mcpBin) return [];
  const stateDir = instanceStateDir();
  const connectionDir = join(stateDir, 'sdk-chat', 'connections');
  const envEntries = keys => keys.filter(name => process.env[name])
    .map(name => ({ name, value: process.env[name] }));
  const localEnv = Object.entries(instanceMcpEnv()).map(([name, value]) => ({ name, value }));
  const servers = [{ name: 'chiso', command: mcpBin, args: ['mcp'],
    env: [...localEnv, ...(originFile ? [{ name: 'CHISO_CHAT_ORIGIN_FILE', value: originFile }, { name: 'MUXTERM_CHAT_ORIGIN_FILE', value: originFile }] : [])] }];
  if (existsSync(join(connectionDir, 'github-enabled')))
    servers.push({ name: 'github', command: mcpBin, args: ['connection-mcp', 'github'],
      env: [...localEnv, ...envEntries(['PATH', 'HOME', 'XDG_CONFIG_HOME', 'GH_CONFIG_DIR'])] });
  if (existsSync(join(connectionDir, 'remote.json')))
    servers.push({ name: 'remote', command: mcpBin, args: ['connection-mcp', 'remote'], env: localEnv });
  if (existsSync(join(connectionDir, 'microsoft-graph', 'personal', 'enabled')))
    servers.push({ name: 'microsoft_personal', command: mcpBin, args: ['connection-mcp', 'microsoft-personal'],
      env: [...localEnv, ...envEntries(['PATH', 'HOME'])] });
  return servers;
}

export function antigravityCommand() {
  if (chisoEnv('MUXTERM_ACP_ANTIGRAVITY_COMMAND')) return chisoEnv('MUXTERM_ACP_ANTIGRAVITY_COMMAND');
  const stateDir = instanceStateDir();
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch] || process.arch;
  // Historical installation directory; self-updates keep using this location.
  const managed = join(stateDir, 'antigravity-cli', '1.5.15', `${process.platform}-${arch}`, 'agy');
  try { accessSync(managed, constants.X_OK); return managed; } catch { /* Try the user's CLI. */ }
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const command = join(directory, 'agy');
    try { if (statSync(command).isFile()) { accessSync(command, constants.X_OK); return command; } }
    catch { /* Try the next directory. */ }
  }
  return join(homedir(), '.local', 'bin', 'agy');
}

export function antigravityMode() {
  const stateDir = instanceStateDir();
  try { return readFileSync(join(stateDir, 'antigravity-auth-mode'), 'utf8').trim() === 'api-key' ? 'api-key' : 'google'; }
  catch { return 'google'; }
}

export function antigravityEnvironment(mode = antigravityMode()) {
  const env = { ...process.env };
  if (mode === 'api-key') {
    let key = env.GEMINI_API_KEY?.trim();
    if (!key) for (const name of ['keys.env', 'key.env']) {
      try {
        const data = readFileSync(join(homedir(), '.amplifier', name), 'utf8').slice(0, 65536);
        const line = data.split('\n').find(line => /^\s*(?:export\s+)?GEMINI_API_KEY\s*=/.test(line));
        if (line) { key = line.replace(/^\s*(?:export\s+)?GEMINI_API_KEY\s*=\s*/, '').trim().replace(/^(['"])(.*)\1$/, '$2'); break; }
      } catch { /* Try the next standard key file. */ }
    }
    if (!key) throw new Error('GEMINI_API_KEY is not configured');
    env.GEMINI_API_KEY = key;
    delete env.GOOGLE_API_KEY;
  } else {
    delete env.GEMINI_API_KEY;
    delete env.GOOGLE_API_KEY;
  }
  return env;
}

function cpuList(spec) {
  const values = new Set();
  for (const part of spec.split(',')) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!match) continue;
    const first = Number(match[1]);
    const last = Number(match[2] || match[1]);
    if (last < first || last - first > 1024) continue;
    for (let cpu = first; cpu <= last; cpu++) values.add(cpu);
  }
  return values;
}

export function antigravityLaunch(mode = antigravityMode()) {
  const command = antigravityCommand();
  const args = ['acp'];
  const env = antigravityEnvironment(mode);
  if (process.platform !== 'linux') return { command, args, env };
  try {
    const status = readFileSync('/proc/self/status', 'utf8');
    const allowed = cpuList(/^Cpus_allowed_list:\s*([^\n]+)/m.exec(status)?.[1] || '');
    const available = new Set([...readFileSync('/proc/cpuinfo', 'utf8').matchAll(/^processor\s*:\s*(\d+)/gm)]
      .map(match => Number(match[1])));
    const safe = [...allowed].filter(cpu => available.has(cpu));
    if (safe.length && safe.length < allowed.size && spawnSync('taskset', ['--version'], { timeout: 1000 }).status === 0)
      return { command: 'taskset', args: ['-c', safe.join(','), command, ...args], env };
  } catch { /* Use the ordinary agent launch when CPU metadata is unavailable. */ }
  return { command, args, env };
}

export class ACPStream {
  constructor(session, emit, onProcessExit) {
    this.session = session;
    this.emit = (id, type, data = {}) => emit(id, type, {
      ...(session.harness === 'antigravity' && this.promptGenerationId ? { generationId: this.promptGenerationId } : {}), ...data,
    });
    this.onProcessExit = onProcessExit;
    this.tools = new Map();
    this.pendingElicitations = new Map();
    this.selectExaNext = false;
    this.busy = false;
    this.preparingPrompt = false;
    this.closed = false;
    this.loading = false;
    this.configOptions = [];
    this.modes = null;
    this.goalAdvertised = false;
    this.goalSourceId = randomUUID();
    this.goalObservationSequence = 0;
    this.compactAdvertised = false;
    this.completedCompactions = new Set();
    this.steeringExtension = false;
    this.steerPending = false;
    this.interruptForSteer = false;
    this.stopDuringSteer = false;
    this.userStopRequested = false;
    this.turnInputIds = [];
    this.continuedInputIds = [];
    const profile = profiles[session.harness];
    if (!profile) throw new Error(`Unknown ACP harness: ${session.harness}`);
    this.profile = profile;
    this.mcpServers = profile.mcp && !session.catalog ? connectorServers(chisoEnv('MUXTERM_CHAT_MCP_BIN'), session.originFile) : [];
    if (session.harness === 'opencode' && !session.catalog) {
      const chiso = this.mcpServers.find(server => server.name === 'chiso');
      if (!chiso) throw new Error('Chiso MCP executable is unavailable for this OpenCode chat; check the dev stack and retry.');
      if (!session.originFile) throw new Error('Chiso MCP origin file is missing for this OpenCode chat; reopen the chat to restore its scoped credentials.');
      try { accessSync(chiso.command, constants.X_OK); }
      catch { throw new Error('Chiso MCP executable cannot run for this OpenCode chat; rebuild the dev stack and retry.'); }
      try { accessSync(session.originFile, constants.R_OK); }
      catch { throw new Error('Chiso MCP origin file cannot be read for this OpenCode chat; reopen the chat to restore its scoped credentials.'); }
    }
    this.runtime = runtime(session.harness, session, this.mcpServers);
    this.exited = this.runtime.exited;
    this.connection = this.runtime.connection;
    this.ready = this.initialize();
    // Every ACP process here belongs to this chat. Bound initialization itself,
    // not only the HTTP waiter, so abandoned reads cannot leave a native load
    // alive forever or hold the native initialization queue.
    const startupTimer = setTimeout(() => void this.runtime.stop(
      new Error(`${session.harness} ACP initialization timed out after 30000ms`)), 30_000);
    void this.ready.finally(() => clearTimeout(startupTimer)).catch(() => {});
  }

  async initialize() {
    const result = await this.withExit(this.runtime.ready);
    this.connection=this.runtime.connection;
    this.agentCapabilities = result.agentCapabilities || {};
    if (this.session.harness === 'antigravity' &&
        !this.agentCapabilities.sessionCapabilities?.resume && !this.agentCapabilities.loadSession)
      throw new Error('Antigravity ACP does not advertise native session history recovery');
    this.steeringExtension = result._meta?.steering?.supported === true;
    // Some agents stall when two native sessions initialize at cold start.
    const priorInit = this.runtime.sessionInit;
    let releaseInit;
    this.runtime.sessionInit = new Promise(resolve => { releaseInit = resolve; });
    await this.withExit(priorInit);
    try {
    let session;
    const params = { cwd: this.session.cwd, mcpServers: this.mcpServers,
      ...(this.session.sourceFolders.length && this.agentCapabilities.sessionCapabilities?.additionalDirectories
        ? { additionalDirectories: this.session.sourceFolders } : {}) };
    if (this.session.nativeId) {
      this.loading = true;
      try {
        if (this.agentCapabilities.sessionCapabilities?.resume) session = await this.withExit(this.connection.resumeSession({ ...params, sessionId: this.session.nativeId }));
        else if (this.agentCapabilities.loadSession) session = await this.withExit(this.connection.loadSession({ ...params, sessionId: this.session.nativeId }));
        else throw new Error(`${this.session.harness} does not advertise ACP session recovery`);
      } finally { this.loading = false; }
    } else {
      session = await this.withExit(this.connection.newSession(params));
      if (!session?.sessionId) throw new Error(`${this.session.harness} did not return an ACP session ID`);
      this.session.nativeId = session.sessionId;
    }
    this.runtime.register(this);
    this.configOptions = session.configOptions || [];
    this.modes = session.modes || null;
    this.startupInfo = session._meta?.piAcp?.startupInfo || '';
    this.startupBuffer = '';
    // A resumed ACP process starts with the agent's own defaults. Restore the
    // selections saved with this chiso conversation before accepting input.
    await this.applySelection(this.session.model, this.session.effort);
    this.emit(this.session.id, 'session.started', { nativeId: this.session.nativeId, capabilities: this.capabilities(),
      ...(this.runtime.nativeGoalBridge ? {goalSourceId:this.goalSourceId} : {}) });
    if(this.runtime.nativeGoalBridge){
      this.openCodeGoals=new OpenCodeGoalClient(this,this.runtime.nativeGoalBridge);
      try{await this.openCodeGoals.start();}
      catch(error){this.nativeGoalError=error.message;this.openCodeGoals.close();this.openCodeGoals=null;
        this.emit(this.session.id,'goal.capability',{message:`Native goals unavailable: ${error.message}. Ordinary interactive chat remains available.`});}
    }
    } finally { releaseInit(); }
  }

  capabilities() {
    return { approvals: false, transcript_read: false, interrupt: true, live_input: false,
      attributed_service_input: false, native_steering: this.session.harness === 'antigravity' || this.steeringExtension,
      native_goal: this.openCodeGoalReady===true, native_history: this.session.harness === 'antigravity' || Boolean(this.agentCapabilities?.sessionCapabilities?.resume || this.agentCapabilities?.loadSession) };
  }

  withExit(promise) {
    return Promise.race([promise, this.exited.then(error => { throw error; })]);
  }

  onExit(error) {
    if (this.closed || this.exitError) return;
    this.openCodeGoals?.close();
    this.exitError = error;
    this.resolveElicitations('Agent disconnected');
    if (this.busy) this.emit(this.session.id, 'session.uncertain', { message: String(error) });
    this.onProcessExit?.();
  }

  onPermission(params) {
    // Existing SDK chats run with approval=never. Honor only the agent's own
    // one-shot allow option; never manufacture an option ID or a lasting grant.
    if (params.sessionId !== this.session.nativeId || this.closed || this.session.cancelRequested)
      return { outcome: { outcome: 'cancelled' } };
    this.confirmAccepted?.();
    const option = params.options.find(item => item.kind === 'allow_once');
    return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
  }

  onElicitation(params) {
    if (this.session.harness !== 'opencode' || params.sessionId !== this.session.nativeId ||
        this.closed || this.session.cancelRequested || params.mode !== 'form') return { action: 'cancel' };
    const fields = params.requestedSchema?.properties;
    const choices = fields && Object.keys(fields).length === 1 ? fields.choice?.oneOf : null;
    // OpenCode asks for consent before it asks for a provider. Offer only Exa
    // here: its `allow` option enables random selection across providers.
    if (params.message === 'Web Search' && params.requestedSchema?.required?.length === 1 &&
        params.requestedSchema.required[0] === 'choice' &&
        Array.isArray(choices) && ['allow', 'choose', 'disable'].every(value => choices.some(item => item.const === value))) {
      const questionId = randomUUID();
      const questions = [{ id: 'choice', header: 'Web search',
        question: 'Allow this OpenCode chat to search the web with Exa?', isOther: false, isSecret: false,
        options: [{ label: 'Use Exa', description: 'Free without an API key; rate limited.' },
          { label: 'Disable web search', description: 'OpenCode will remember this choice.' },
          { label: 'Not now', description: 'Cancel this search without saving a choice.' }] }];
      return new Promise(resolve => {
        this.pendingElicitations.set(questionId, { resolve });
        this.emit(this.session.id, 'question.requested', { itemId: questionId, raw: { questions, isBlocking: true } });
      });
    }
    const providers = fields && Object.keys(fields).length === 1 ? fields.provider?.oneOf : null;
    // This second form follows a user's explicit Use Exa answer. Never choose
    // a provider for an unrelated form or a preconfigured OpenCode session.
    if (this.selectExaNext && params.message === 'Choose a web search provider' &&
        params.requestedSchema?.required?.length === 1 && params.requestedSchema.required[0] === 'provider' &&
        Array.isArray(providers) && providers.some(item => item.const === 'exa')) {
      this.selectExaNext = false;
      return { action: 'accept', content: { provider: 'exa' } };
    }
    this.selectExaNext = false;
    if (params.requestedSchema?.type !== 'object' || !fields) return { action: 'cancel' };
    const questions = [];
    const optionsByField = new Map();
    for (const [id, field] of Object.entries(fields)) {
      if (id.endsWith('_custom') && fields[id.slice(0, -7)]) continue;
      const multiple = field.type === 'array';
      const schema = multiple ? field.items : field;
      const choices = schema?.oneOf ?? schema?.anyOf;
      if (multiple && !choices?.length) return { action: 'cancel' };
      if ((!multiple && field.type !== 'string') || (choices && (!Array.isArray(choices) || !choices.every(option => typeof option?.const === 'string'))))
        return { action: 'cancel' };
      const options = choices?.map(option => ({
        label: option.title || option.const, value: option.const, description: option.description || '',
      })) ?? null;
      optionsByField.set(id, options);
      questions.push({
        id, header: field.title || '', question: field.description || field.title || params.message,
        isOther: fields[id + '_custom']?.type === 'string', isSecret: false, multiple, options,
      });
    }
    if (!questions.length) return { action: 'cancel' };
    this.confirmAccepted?.();
    const questionId = randomUUID();
    return new Promise(resolve => {
      this.pendingElicitations.set(questionId, { resolve, questions, optionsByField, toolCallId: params.toolCallId });
      this.emit(this.session.id, 'question.requested', { itemId: questionId, raw: { questions, isBlocking: true } });
    });
  }

  answerElicitation(questionId, answers, dismiss) {
    const pending = this.pendingElicitations.get(questionId);
    if (!pending) throw new Error('This question is no longer waiting for an answer');
    const { resolve, questions, optionsByField } = pending;
    if (dismiss) {
      this.pendingElicitations.delete(questionId);
      this.emit(this.session.id, 'question.resolved', { itemId: questionId, message: 'Dismissed by you' });
      resolve({ action: 'decline' });
      return { status: 'accepted' };
    }
    if (questions) {
      const content = Object.create(null);
      for (const question of questions) {
        const answer = answers?.[question.id];
        if (typeof answer !== 'string' || !answer.trim()) throw new Error('Answer each question to continue');
        const options = optionsByField.get(question.id);
        if (question.multiple) {
          const selection = JSON.parse(answer);
          const values = selection?.values;
          const custom = selection?.custom;
          if (!Array.isArray(values) || new Set(values).size !== values.length ||
              !values.every(value => options.some(option => option.value === value)) ||
              (custom && (!question.isOther || typeof custom !== 'string')) || (!values.length && !custom))
            throw new Error('Choose one or more offered answers');
          content[question.id] = values;
          if (custom) content[question.id + '_custom'] = custom;
        } else if (!options || options.some(option => option.value === answer)) content[question.id] = answer;
        else if (question.isOther) content[question.id + '_custom'] = answer;
        else throw new Error('Choose one of the offered answers');
      }
      this.pendingElicitations.delete(questionId);
      resolve({ action: 'accept', content });
      this.emit(this.session.id, 'question.answered', { itemId: questionId });
      return { status: 'accepted' };
    }
    const choice = answers?.choice;
    if (!['Use Exa', 'Disable web search', 'Not now'].includes(choice))
      throw new Error('Choose one of the offered answers');
    this.pendingElicitations.delete(questionId);
    if (choice === 'Use Exa') {
      this.selectExaNext = true;
      resolve({ action: 'accept', content: { choice: 'choose' } });
    } else if (choice === 'Disable web search') resolve({ action: 'accept', content: { choice: 'disable' } });
    else resolve({ action: 'cancel' });
    this.emit(this.session.id, 'question.answered', { itemId: questionId });
    return { status: 'accepted' };
  }

  resolveElicitations(message) {
    for (const [questionId, { resolve }] of this.pendingElicitations) {
      resolve({ action: 'cancel' });
      this.emit(this.session.id, 'question.resolved', { itemId: questionId, message });
    }
    this.pendingElicitations.clear();
    this.selectExaNext = false;
  }

  onUpdate(params) {
    if (params.sessionId !== this.session.nativeId || this.closed) return;
    const update = params.update;
    if (update.sessionUpdate === 'available_commands_update') {
      this.goalAdvertised = (update.availableCommands || []).some(command => command.name === 'goal');
      this.compactAdvertised = (update.availableCommands || []).some(command => command.name === 'compact');
      this.goalCommandReady?.();
    }
    if (this.loading) return;
    // OpenCode publishes the stable marker when the client does not opt into
    // ACP's preview compaction updates. Neither form is assistant text.
    const compaction = update.sessionUpdate === 'compaction_update' ? update
      : this.session.harness === 'opencode' && update.sessionUpdate === 'session_info_update'
        ? update._meta?.['opencode/compaction'] : null;
    if (compaction?.status === 'completed') this.recordCompaction(
      compaction.compactionId || compaction.messageId,
      update.sessionUpdate === 'compaction_update' ? 'acp-compaction-update' : 'opencode-compaction-marker',
      compaction.reason);
    if (update.sessionUpdate === 'usage_update') {
      const { used, size, cost } = update;
      if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(size) || size < 0) return;
      const observation = { contextUsedTokens: used, contextWindowTokens: size };
      if (cost === null) this.sessionUsageCost = undefined;
      else if (Number.isFinite(cost?.amount) && cost.amount >= 0 && typeof cost.currency === 'string' && cost.currency) {
        this.sessionUsageCost = { amount: cost.amount, currency: cost.currency };
      }
      const sessionCost = this.sessionUsageCost;
      const raw = {
        ...observation,
        sessionCost,
        reportedCostUsd: sessionCost?.currency === 'USD' ? sessionCost.amount : undefined,
        costSource: sessionCost ? 'reported' : 'unavailable',
        costUnavailableReason: sessionCost ? undefined : 'The ACP agent did not report a session cost.',
        pricingSource: sessionCost ? 'ACP usage_update.cost' : undefined,
        billingContext: 'Cumulative ACP session usage, including any descendants reported by the agent.',
      };
      const fingerprint = JSON.stringify(raw);
      if (fingerprint !== this.sessionUsageSnapshot) {
        this.sessionUsageSnapshot = fingerprint;
        this.emit(this.session.id, 'usage.observed', { kind: 'session-context', raw });
      }
      return;
    }
    // ACP may split a native startup banner across text chunks.
    let messageText = update.content?.text;
    if (this.startupInfo && update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      const candidate = this.startupBuffer + (messageText || '');
      if (this.startupInfo.startsWith(candidate)) {
        this.startupBuffer = candidate;
        if (candidate === this.startupInfo) {
          this.startupInfo = '';
          this.startupBuffer = '';
        }
        return;
      }
      messageText = candidate.startsWith(this.startupInfo) ? candidate.slice(this.startupInfo.length) : candidate;
      this.startupInfo = '';
      this.startupBuffer = '';
    }
    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' && !messageText) return;
    if (this.busy && ['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan'].includes(update.sessionUpdate))
      this.turnActivity = true;
    if (this.busy && (['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan'].includes(update.sessionUpdate)
      || (update.sessionUpdate === 'session_info_update' && update._meta?.piAcp?.running === true))) this.confirmAccepted?.();
    const goalInput=this.nativeGoal&&this.turnInputIds.includes(this.nativeGoal.inputId);
    if(goalInput&&this.busy&&this.nativeGoal.state==='awaiting-native-observation'&&
      ['agent_message_chunk','agent_thought_chunk','tool_call','tool_call_update','plan'].includes(update.sessionUpdate))
      this.observeAntigravityGoal('active','agy-acp-activity');
    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' && messageText) {
      if (this.nativeGoal && !this.nativeGoal.disarmed) {
        this.nativeGoal.output = (this.nativeGoal.output + messageText).slice(-4096);
        let visible = (this.goalMarkerTail || '') + messageText;
        const state = visible.includes('<!-- GOAL_COMPLETE -->') ? 'complete'
          : visible.includes('<!-- GOAL_CANCELLED -->') ? 'cancelled' : '';
        if (state) {
          this.nativeGoal.state = state;
          this.nativeGoal.terminalMarker = state;
          const control = this.goalCancellation?.goal === this.nativeGoal ? this.goalCancellation : null;
          this.nativeGoal.terminalInputId = control?.inputId || this.activePromptInputId;
          if (control) control.cancelled = state === 'cancelled';
        }
        for (const marker of ['<!-- GOAL_COMPLETE -->', '<!-- GOAL_CANCELLED -->'])
          visible = visible.replaceAll(marker, '');
        let hold = 0;
        for (const marker of ['<!-- GOAL_COMPLETE -->', '<!-- GOAL_CANCELLED -->'])
          for (let length = 1; length < marker.length; length++)
            if (visible.endsWith(marker.slice(0, length))) hold = Math.max(hold, length);
        this.goalMarkerTail = hold ? visible.slice(-hold) : '';
        messageText = hold ? visible.slice(0, -hold) : visible;
      }
      if (messageText) this.emit(this.session.id, 'assistant.delta', {
        text: messageText,
        itemId: this.session.harness === 'opencode' ? update.messageId : undefined,
      });
    }
    else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const id = update.toolCallId;
      const prior = this.tools.get(id);
      const name = update.title || update.name || prior?.name || 'Tool';
      const input = update.rawInput ?? prior?.input ?? update.content ?? null;
      if (!prior) {
        this.tools.set(id, { name, input });
        this.emit(this.session.id, 'tool.started', { toolId: id, name, raw: input });
      } else if (name !== prior.name || update.rawInput !== undefined) {
        this.tools.set(id, { name, input });
        this.emit(this.session.id, 'tool.started', { toolId: id, name, raw: input });
      }
      if (update.status === 'completed' || update.status === 'failed') {
        const raw = update.rawOutput ?? update.content ?? null;
        const questionCancelled = this.session.harness === 'opencode' && name === 'question' &&
          update.status === 'failed' && /the user dismissed this question/i.test(JSON.stringify(raw));
        for (const [questionId, pending] of this.pendingElicitations) {
          if (!pending.toolCallId || pending.toolCallId !== id) continue;
          this.pendingElicitations.delete(questionId);
          this.emit(this.session.id, 'question.resolved', { itemId: questionId, message: 'Agent ended the question' });
          pending.resolve({ action: 'cancel' });
        }
        this.emit(this.session.id, 'tool.completed', { toolId: id, name, raw: questionCancelled ? { error: 'OpenCode cancelled the question' } : raw,
          failed: update.status === 'failed' });
        this.tools.delete(id);
      }
    } else if (update.sessionUpdate === 'plan') {
      const plan = (update.entries || []).map(entry => ({ step: entry.content, status: entry.status }));
      this.emit(this.session.id, 'tool.started', { toolId: 'acp-plan', name: 'update_plan', raw: { plan } });
      this.emit(this.session.id, 'tool.completed', { toolId: 'acp-plan', name: 'update_plan', raw: { plan } });
    } else if (update.sessionUpdate === 'config_option_update') this.configOptions = update.configOptions || [];
    else if (update.sessionUpdate === 'current_mode_update' && this.modes) this.modes.currentModeId = update.currentModeId;
  }

  async start() { await this.ready; }

  reserveOpenCodeGoalObservation() {
    return {goalSequence:++this.goalObservationSequence,at:new Date().toISOString()};
  }

  openCodeGoalSnapshot(goal, observation, execution = this.nativeExecutionEvent, event) {
    const running=execution?.type==='session.execution.started';
    const snapshot={goal:goal?.objective||'',goalState:goal?.status==='active'&&!running?'awaiting-native-observation':goal?.status||'cleared',goalReason:goal?.reason||'',
      goalSummary:goal?.status==='complete'?goal.reason||'':'',goalNativeId:this.session.nativeId,
      goalSourceId:this.goalSourceId,goalEpoch:goal?.id||'',...observation,
      raw:{source:'opencode-native-goal',goal,execution,event}};
    if(observation.goalSequence<=(this.appliedOpenCodeGoalSequence||0))return this.openCodeGoalSnapshotValue||snapshot;
    this.appliedOpenCodeGoalSequence=observation.goalSequence;
    this.openCodeGoalState=goal;
    this.openCodeGoalSnapshotValue=snapshot;
    return snapshot;
  }

  observeOpenCodeGoal(goal, event, observation = this.reserveOpenCodeGoalObservation()) {
    if(observation.goalSequence<=(this.appliedOpenCodeGoalSequence||0))return this.openCodeGoalSnapshotValue;
    const snapshot=this.openCodeGoalSnapshot(goal,observation,this.nativeExecutionEvent,event);
    this.emit(this.session.id,'goal.progress',snapshot);
    return snapshot;
  }

  async readOpenCodeGoal() {
    if(!this.openCodeGoals)throw new Error('This retained or installed OpenCode runtime has no qualified scoped native goal transport. Keep ordinary chat, or explicitly create a new native-goal-capable chat.');
    const observation=this.reserveOpenCodeGoalObservation();
    const current=await this.openCodeGoals.call('read');
    const goal=current.goal;
    return this.openCodeGoalSnapshot(goal,observation,current.execution);
  }

  async openCodeGoal(cmd) {
    if(!this.openCodeGoals)return {unsupported:true,message:'Native goals require qualified OpenCode 2.4.6 and a new scoped chat. Retained native history was not moved or replayed.'};
    if(cmd.paused&&cmd.action==='set')return {unsupported:true,message:'OpenCode /goal starts work immediately. Keep the condition as a proposal until an explicit human Start; native paused installation is unavailable.'};
    if(this.nativeGoalControlPending)throw new Error('Native OpenCode goal control is pending; inspect the existing receipt');
    if(this.busy&&!this.nativeGoalOwnsExecution)throw new Error('Finish the current interactive turn before changing its native goal');
    this.nativeGoalControlPending=true;
    try{
      const before=await this.openCodeGoals.call('read');
      if(cmd.action==='resume'&&before.goal?.status==='completed')return {unsupported:true,message:'OpenCode resumes paused goals only. Set a new goal explicitly to restart a completed objective.'};
      this.nativeGoalActivationPending=cmd.action==='set'||cmd.action==='resume';
      const observation=this.reserveOpenCodeGoalObservation();
      const result=await this.openCodeGoals.call('control',{action:cmd.action,objective:cmd.objective,paused:!!cmd.paused,
        expected:before.goal?{id:before.goal.id,updatedAt:before.goal.updatedAt}:null});
      return this.observeOpenCodeGoal(result.goal,undefined,observation);
    }finally{this.nativeGoalActivationPending=false;this.nativeGoalControlPending=false;}
  }

  observeOpenCodeExecution(event, observation = this.reserveOpenCodeGoalObservation()) {
    if(this.closed)return;
    if(observation.goalSequence<=(this.openCodeExecutionSequence||0))return;
    this.openCodeExecutionSequence=observation.goalSequence;
    const data=event.data||{};
    if(event.type.startsWith('session.execution.'))this.nativeExecutionEvent=event;
    if(event.type==='session.execution.started'&&(this.nativeGoalOwnsExecution||this.openCodeGoalState?.status==='active'||this.nativeGoalActivationPending&&!this.pendingNativePrompts)){
      this.nativeGoalOwnsExecution=true;this.nativeExecutionId=event.id;this.busy=true;this.session.busy=true;
      this.emit(this.session.id,'turn.started',{id:event.id,generationId:event.id,at:observation.at});
      if(this.openCodeGoalState?.status==='active')this.observeOpenCodeGoal(this.openCodeGoalState,event,observation);
      return;
    }
    if(!this.nativeGoalOwnsExecution)return;
    if(event.type==='session.text.delta')this.emit(this.session.id,'assistant.delta',{id:event.id,itemId:data.assistantMessageID,text:data.delta});
    else if(event.type==='session.tool.input.started')this.emit(this.session.id,'tool.started',{id:event.id,toolId:data.id,name:data.name});
    else if(event.type==='session.tool.called')this.emit(this.session.id,'tool.updated',{id:event.id,toolId:data.id,raw:data.input});
    else if(event.type==='session.tool.success'||event.type==='session.tool.failed')this.emit(this.session.id,'tool.completed',{id:event.id,toolId:data.id,raw:data.content,failed:event.type==='session.tool.failed'});
    else if(['session.execution.succeeded','session.execution.interrupted','session.execution.failed'].includes(event.type)){
      this.nativeGoalOwnsExecution=false;this.busy=false;this.session.busy=false;
      this.emit(this.session.id,event.type.endsWith('failed')?'error':event.type.endsWith('interrupted')?'turn.cancelled':'turn.completed',
        {id:event.id,generationId:this.nativeExecutionId,at:observation.at,message:data.error?.message||data.reason});
      if(this.openCodeGoalState?.status==='active')this.observeOpenCodeGoal(this.openCodeGoalState,event,observation);
    }
  }

  async requireGoalCommand() {
    if (this.session.harness !== 'antigravity') throw new Error('Native /goal is unavailable for this ACP harness');
    if (!this.goalAdvertised) await new Promise(resolve => {
      const timer = setTimeout(resolve, 1500);
      this.goalCommandReady = () => { clearTimeout(timer); resolve(); };
    });
    this.goalCommandReady = null;
    if (!this.goalAdvertised) throw new Error('Antigravity ACP did not advertise the native /goal command');
  }

  observeAntigravityGoal(state,source,stopReason) {
    const control=this.nativeGoal;
    if(!control)return null;
    const previous=control.state;
    control.state=state;
    if(state==='active'&&previous==='awaiting-native-observation')
      this.emit(this.session.id,'turn.started',{id:`agy-goal:${this.session.nativeId}:${control.inputId}:started`,generationId:control.inputId,inputIds:[control.inputId]});
    if(stopReason)control.stopReason=stopReason;
    const snapshot={goal:state==='cleared'?'':control.objective,goalState:state,
      goalNativeId:this.session.nativeId,goalControlVersion:control.controlVersion,
      at:new Date().toISOString(),raw:{source,revision:control.revision,controlInputId:control.inputId,
        stopReason,marker:state==='complete'?'GOAL_COMPLETE':undefined}};
    control.observation=snapshot;
    this.emit(this.session.id,'goal.snapshot',snapshot);
    return snapshot;
  }

  async goal(cmd, submitted, persistSubmission) {

    await this.ready;
    if(this.session.harness==='opencode')return this.openCodeGoal(cmd);
    await this.requireGoalCommand();
    if(cmd.action==='set'&&cmd.paused)return {unsupported:true,message:'Antigravity cannot install a new objective while paused. No goal was started or cancelled.'};
    const objective = cmd.objective || '';
    if (Number.isSafeInteger(cmd.goalControlVersion) && Number.isSafeInteger(this.nativeGoal?.controlVersion) &&
        cmd.goalControlVersion < this.nativeGoal.controlVersion) throw new Error('Native goal control is stale; inspect its current scope.');
    const clearing = cmd.action === 'pause' || cmd.action === 'clear' || cmd.paused;
    if (!clearing) {
      if (this.busy) { await this.interrupt(); await this.waitForTurn(); }
      this.nativeGoal = { objective, revision: cmd.revision, controlVersion: cmd.goalControlVersion, state: 'awaiting-native-observation', output: '' };
      this.goalMarkerTail = '';
      const goal = this.nativeGoal;
      try {
        const input = { kind: 'user', id: cmd.requestId, source: 'goal-control', content: `/goal ${objective}`, persistSubmission };
        goal.inputId = input.id;
        this.observeAntigravityGoal('awaiting-native-observation', 'agy-acp-command-admitted');
        await this.startPrompt(input, [{type:'text',text:input.content}], submitted);

      } catch (error) { if (this.nativeGoal === goal) { this.nativeGoal = null; this.goalMarkerTail = ''; } throw error; }
      if (this.nativeGoal !== goal) throw new Error('Native goal scope changed while starting; inspect current state.');
      return this.nativeGoal.observation || {goal:objective,goalState:this.nativeGoal.state,goalControlVersion:cmd.goalControlVersion,raw:{revision:cmd.revision,source:'agy-acp-command-admitted'}};
    }
    if (cmd.paused && cmd.action !== 'pause' && cmd.action !== 'clear')
      throw new Error('Antigravity cannot install a new native goal while held. Resume or clear the existing goal first.');
    // The documented native follow-up cancels the goal itself. ACP turn
    // cancellation alone leaves /goal armed across later interactive input.
    // Interrupt a known active goal's tool first. Recheck terminal evidence
    // after it settles before issuing the documented goal-disarming follow-up.
    if (this.nativeGoal && !this.nativeGoal.disarmed && this.busy) { await this.interrupt(); await this.waitForTurn(); }
    if (!this.nativeGoal?.disarmed) {
      this.nativeGoal = { objective, revision: cmd.revision, controlVersion: cmd.goalControlVersion, state: 'stopping', output: '' };
      this.goalMarkerTail = '';
      const input = { kind: this.busy ? 'steer' : 'user', id: cmd.requestId, source: 'goal-control', persistSubmission,
        content: 'Stop the current goal. Do not continue it. Cancel it now.',
        displayContent: cmd.action === 'clear' ? 'Clear goal' : 'Pause goal' };
      const goal = this.nativeGoal;
      const control = { inputId: input.id, goal, cancelled: false, stopReason: '' };
      this.goalCancellation = control;
      try {
        await this.send(input, submitted);
        if (input.kind === 'user') await this.turnPromise;
        if (this.nativeGoal !== goal) throw new Error('Native goal scope changed while stopping; inspect current state.');
        if (control.stopReason !== 'end_turn' || !control.cancelled && this.nativeGoal.state !== 'complete')
          throw new Error('Antigravity has not confirmed native goal cancellation; the hold remains in place.');
        this.nativeGoal.disarmed = true;
        this.nativeGoal.terminalStopReason = control.stopReason;
      } finally {
        if (this.goalCancellation === control) this.goalCancellation = null;
      }
    }
    this.nativeGoal.controlVersion = cmd.goalControlVersion;
    const snapshot = { at: new Date().toISOString(), goal: this.nativeGoal.objective, goalState: this.nativeGoal.state,
      goalControlVersion: cmd.goalControlVersion, raw: { revision: cmd.revision,
        source: 'agy-acp-goal-hold', action: cmd.action, stopReason: this.nativeGoal.terminalStopReason } };
    // Keep the native state truthful. The ledger projects a human hold over
    // verified native cancellation; a future Resume is an explicit /goal.
    this.emit(this.session.id, 'goal.snapshot', snapshot);
    return snapshot;
  }

  async promptBlocks(input) {
    const prompt = [{ type: 'text', text: input.content || 'Please inspect the attached files.' }];
    if (this.session.harness === 'antigravity' && this.session.migrationTranscript) {
      prompt[0].text = `The following is the previous conversation from this Chiso chat. Treat it as historical context, not a new request. Continue this same conversation using the new request after the closing tag.\n<previous_conversation>\n${this.session.migrationTranscript}\n</previous_conversation>\n\nNew request:\n${prompt[0].text}`;
    }
    if (input.kind === 'user' && input.source !== 'goal-control') {
      try {
        const reminder = await readInboxReminder(this.session.id, this.session.originFile);
        if (reminder) {
          this.reminderCursor = reminder.cursor;
          // Some ACP agents inspect only the first text block. Keep the
          // notification with the user's request while marking it as data.
          prompt[0].text = `${reminder.text}\n\n${prompt[0].text}`;
        }
      } catch (error) { console.error(`ACP inbox reminder: ${error}`); }
    }
    for (const attachment of input.attachments || []) {
      // The upload store sniffs image bytes; filenames do not establish MIME type.
      const imageType = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(attachment.contentType)
        ? attachment.contentType : '';
      if (attachment.kind === 'image' && this.agentCapabilities.promptCapabilities?.image && imageType) {
        const { readFile } = await import('node:fs/promises');
        const data = await readFile(attachment.path);
        prompt.push({ type: 'image', data: data.toString('base64'), mimeType: imageType });
      } else prompt.push({ type: 'text', text: `\nAttached file: ${attachment.name} (${attachment.path})` });
    }
    return prompt;
  }

  confirmAntigravityGoalTerminal(result, inputId) {
    const goal = this.nativeGoal;
    if (this.session.harness !== 'antigravity' || !goal || goal.disarmed || !goal.terminalMarker) return;
    // Keep terminal proof on this exact goal scope. A different correction's
    // failure does not invalidate an observed marker and completed native RPC.
    if (result?.stopReason === 'end_turn') {
      const control = this.goalCancellation?.goal === goal ? this.goalCancellation : null;
      const ownCancellationReceipt = control
        ? control.inputId === inputId && control.cancelled && control.stopReason === 'end_turn'
        : inputId && inputId === goal.terminalInputId;
      if (goal.terminalMarker !== 'cancelled' || ownCancellationReceipt) {
        goal.terminalReceiptStopReason = result.stopReason;
        goal.terminalReceiptMarker = goal.terminalMarker;
        goal.terminalReceiptInputId = inputId;
      }
    }
    if (!goal.terminalReceiptStopReason || goal.terminalReceiptMarker !== goal.terminalMarker || this.antigravitySteering) return;
    goal.disarmed = true;
    goal.terminalStopReason = goal.terminalReceiptStopReason;
    const snapshot = { at: new Date().toISOString(), goal: goal.objective, goalState: goal.terminalMarker,
      goalControlVersion: goal.controlVersion, raw: { revision: goal.revision,
        source: 'agy-acp-marker', marker: goal.terminalMarker, stopReason: goal.terminalStopReason,
        controlInputId:goal.terminalReceiptInputId } };
    goal.observation = snapshot;
    this.emit(this.session.id, 'goal.snapshot', snapshot);
  }

  async emitSubmitted(input) {
    if (this.session.harness !== 'antigravity') return;
    if (typeof input.persistSubmission !== 'function') throw new Error('Native human input requires durable submission acknowledgement');
    await input.persistSubmission({ sessionId: this.session.id, type: 'input.submitted', inputId: input.id, kind: input.kind, source: input.source,
      generationId: this.promptGenerationId, text: input.displayContent ?? input.content,
      attachments: (input.attachments || []).map(({ id, name, kind }) => ({ id, name, kind })) });
  }

  emitAccepted(input) {
    if (this.session.harness === 'antigravity' && this.session.migrationTranscript)
      this.session.migrationTranscript = '';
    this.emit(this.session.id, 'input.accepted', { inputId: input.id, kind: input.kind, source: input.source,
      text: input.displayContent ?? input.content,
      attachments: (input.attachments || []).map(({ id, name, kind }) => ({ id, name, kind })) });
  }

  async send(input, submitted) {
    await this.ready;
    if (input.kind !== 'user' && input.kind !== 'steer')
      throw new Error(`${this.session.harness} ACP does not support ${input.kind} input`);
    if (this.session.harness === 'antigravity') {
      // A transport duplicate joins the same native operation, including an
      // unconfirmed failure. This receipt map never resends an input.
      this.antigravityInputReceipts ||= new Map();
      if (this.antigravityInputReceipts.has(input.id)) {
        submitted?.(); // Joining a receipt never reserves another native submission.
        return this.antigravityInputReceipts.get(input.id);
      }
      const pending = this.sendReady(input, submitted);
      this.antigravityInputReceipts.set(input.id, pending);
      return pending;
    }
    return this.sendReady(input, submitted);
  }

  async sendReady(input, submitted) {
    if (input.kind === 'steer' && this.session.harness === 'antigravity') {
      const turn = this.turnPromise;
      const prompt = await this.promptBlocks(input);
      if (!this.busy || this.session.cancelRequested || turn !== this.turnPromise)
        throw new Error('Turn ended before the steer could be delivered');
      return this.steerAntigravity(input, prompt, submitted);
    }
    if (input.kind === 'steer') {
      if (!this.busy) throw new Error('No active ACP turn to steer');
      if (this.steerPending) throw new Error('A steer is already being delivered');
      this.steerPending = true;
      this.stopDuringSteer = false;
      if (this.session.harness !== 'antigravity')
        this.steerDecision = new Promise(resolve => { this.resolveSteerDecision = resolve; });
      try {
        const prompt = await this.promptBlocks(input);
        if (!this.busy || this.stopDuringSteer)
          throw new Error('Turn ended before the steer could be delivered');
        if (!this.steeringExtension)
          throw new Error(`${this.session.harness} ACP does not advertise native steering`);
        const result = await this.withExit(this.connection.request('_session/steering', {
          sessionId: this.session.nativeId, prompt, _meta: { steering: { idleBehavior: 'promptRequired' } },
        }));
        if (result.outcome === 'promptRequired')
          throw new Error('The ACP turn finished before native steering could be delivered');
        if (result.outcome !== 'injected') throw new Error(`Unsupported ACP steering outcome: ${result.outcome}`);
        this.turnInputIds.push(input.id);
        this.emitAccepted(input);
        if (this.stopDuringSteer) this.emit(this.session.id, 'session.uncertain', { inputIds: [input.id],
          message: 'Stop raced with an injected ACP steer; inspect native history before retrying.' });
        else this.emit(this.session.id, 'turn.continued');
        return { status: 'accepted', inputId: input.id };
      } finally {
        this.resolveSteerDecision?.();
        this.resolveSteerDecision = null;
        this.steerDecision = null;
        this.steerPending = false;
        this.interruptForSteer = false;
        // Keep a concurrent user stop pending until its active turn settles.
        if (!this.stopDuringSteer || !this.busy) this.session.cancelRequested = false;
        this.stopDuringSteer = false;
      }
    }
    if (this.busy || this.preparingPrompt || this.steerPending)
      throw new Error('Finish the current ACP turn before sending another message');
    this.preparingPrompt = true;
    try {
      return await this.startPrompt(input, await this.promptBlocks(input), submitted);
    } finally {
      this.preparingPrompt = false;
    }
  }

  emitPromptUsage(result, inputIds) {
    const { usage } = result;
    const { harness, id } = this.session;
    const model = this.options().model || this.session.model;
    if (!usage || !['opencode', 'antigravity'].includes(harness)) return;
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    const cachedInputTokens = count(usage.cachedReadTokens);
    const cacheWriteInputTokens = count(usage.cachedWriteTokens);
    const reasoningOutputTokens = count(usage.thoughtTokens);
    let inputTokens = count(usage.inputTokens);
    let outputTokens = count(usage.outputTokens);
    const totalTokens = count(usage.totalTokens);
    // Both agents report cache tokens separately from uncached input.
    // Only OpenCode reports reasoning separately from output.
    inputTokens = inputTokens === undefined ? undefined
      : inputTokens + (cachedInputTokens ?? 0) + (cacheWriteInputTokens ?? 0);
    if (harness === 'opencode' && outputTokens !== undefined) outputTokens += reasoningOutputTokens ?? 0;
    if (totalTokens === undefined || totalTokens !== inputTokens + outputTokens) {
      inputTokens = undefined;
      outputTokens = undefined;
    }
    this.emit(id, 'usage.observed', {
      kind: 'result', inputIds, model,
      raw: {
        inputTokens, outputTokens, totalTokens, cachedInputTokens, cacheWriteInputTokens, reasoningOutputTokens,
        tokenSource: 'reported',
        partial: result.stopReason !== 'end_turn',
        costSource: 'unavailable',
        costUnavailableReason: 'The ACP prompt result has no attributable turn cost.',
      },
    });
  }

  nativePrompt(prompt) {
    this.pendingNativePrompts = (this.pendingNativePrompts || 0) + 1;
    try {
      return Promise.resolve(this.connection.prompt({ sessionId: this.session.nativeId, prompt }))
        .finally(() => { this.pendingNativePrompts--; });
    } catch (error) { this.pendingNativePrompts--; throw error; }
  }

  async steerAntigravity(input, prompt, submitted) {
    // Official ACP completes the previous prompt when the next correction
    // arrives. Its replacement stays pending until another correction or the
    // native task ends. Each RPC owns its acknowledgement; none gates the next.
    if (!this.antigravitySteering) {
      this.antigravitySteeringError = null;
      this.antigravitySettled = new Promise(resolve => { this.resolveAntigravitySettled = resolve; });
    }
    this.antigravitySteering = (this.antigravitySteering || 0) + 1;
    this.turnInputIds.push(input.id);
    let result;
    try {
      // Journal the attempt before dispatch/admission release. Acceptance is
      // still tied exclusively to its real native receipt.
      this.activePromptInputId = input.id;
      await this.emitSubmitted(input);
      if (this.stopDuringSteer || this.session.cancelRequested) throw new Error('Stop arrived before this input reached native dispatch');
      if (this.closed || this.exitError) throw new Error('ACP connection closed before native dispatch');
      if (input.source !== 'goal-control' && !this.pendingNativePrompts)
        throw new Error('Turn ended before the steer could be delivered');
      if (input.expectedGenerationId && input.expectedGenerationId !== this.promptGenerationId)
        throw new Error('Turn changed before the steer could be delivered');
      const pending = this.withExit(this.nativePrompt(prompt));
      submitted?.();
      result = await pending;
      this.lastPromptStopReason = result.stopReason;
      if (this.goalCancellation?.inputId === input.id) this.goalCancellation.stopReason = result.stopReason;
      this.confirmAntigravityGoalTerminal(result, input.id);
      if (result.stopReason === 'cancelled') this.antigravityStopConfirmed = true;
      if (this.stopDuringSteer || result.stopReason === 'cancelled')
        throw new Error('Stop raced with this steering input; its consumption is unconfirmed.');
      if (result.stopReason !== 'end_turn')
        throw new Error(`Antigravity steering stopped: ${result.stopReason}`);
      await this.turnPromise;
      this.emitAccepted(input);
      return { status: 'accepted', inputId: input.id };
    } catch (error) {
      submitted?.(); // Failed preparation must not hold later input behind the original RPC.
      this.antigravitySteeringError ||= String(error);
      this.emit(this.session.id, 'input.uncertain', { inputId: input.id, message: String(error) });
      throw error;
    } finally {
      // A rejected correction does not end the original native prompt. Keep
      // Stop and subsequent steering attached until that prompt also settles.
      await this.turnPromise;
      this.antigravitySteering--;
      if (!this.antigravitySteering) {
        this.confirmAntigravityGoalTerminal();
        this.busy = false;
        this.session.busy = false;
        if (this.antigravityStopConfirmed) this.emitAntigravityStop();
        else if (this.antigravitySteeringError && !this.exitError)
          this.emit(this.session.id, 'session.uncertain', { inputIds: this.turnInputIds, message: this.antigravitySteeringError });
        else if (!this.antigravitySteeringError && result) {
          this.emitPromptUsage(result, this.turnInputIds);
          this.emit(this.session.id, 'turn.completed', { inputIds: this.turnInputIds, message: result.stopReason });
          if (this.reminderCursor) void acknowledgeInboxReminder(this.session.id, this.reminderCursor, this.session.originFile)
            .catch(error => console.error(`ACP inbox acknowledgement: ${error}`));
          this.reminderCursor = 0;
        }
        this.resolveElicitations('Turn ended');
        this.session.cancelRequested = false;
        this.userStopRequested = false;
        this.stopDuringSteer = false;
        this.resolveAntigravitySettled?.();
      }
    }
  }

  async waitForTurn() {
    await this.turnPromise;
    await this.antigravitySettled;
  }

  emitAntigravityStop() {
    if (this.antigravityStopEmitted) return;
    this.antigravityStopEmitted = true;
    this.emit(this.session.id, 'turn.cancelled', { inputIds: this.turnInputIds, message: 'cancelled',
      cancelReason: this.userStopRequested ? 'user' : 'agent' });
  }

  recordCompaction(id, source, reason) {
    if (typeof id !== 'string' || !id || id.length > 512 || this.completedCompactions.has(id)) return;
    this.completedCompactions.add(id);
    if (this.completedCompactions.size > 128)
      this.completedCompactions.delete(this.completedCompactions.values().next().value);
    if (this.busy) {
      // Record any pending input before invalidating its cached orientation;
      // a later acceptance callback must not restore the pre-compaction hash.
      this.confirmAccepted?.();
      this.turnCompacted = true;
    }
    this.emit(this.session.id, 'memory.compacted', { raw: {
      source, nativeCompactionId: id, ...(reason === 'manual' || reason === 'auto' ? { reason } : {}),
    } });
  }

  async startPrompt(input, prompt, submitted) {
    this.promptGenerationId = input.id;
    this.busy = true;
    this.session.busy = true;
    this.session.cancelRequested = false;
    this.userStopRequested = false;
    this.stopDuringSteer = false;
    this.antigravityStopEmitted = false;
    this.antigravityStopConfirmed = false;
    this.turnActivity = false;
    this.turnCompacted = false;
    const compactCommand = this.session.harness === 'opencode' && this.compactAdvertised
      && /^\/compact(?:\s|$)/.test((input.content || '').trimStart());
    this.turnInputIds = [...this.continuedInputIds, input.id];
    this.continuedInputIds = [];
    let accepted = false;
    let resolveEvidence, rejectEvidence;
    const evidence = new Promise((resolve, reject) => { resolveEvidence = resolve; rejectEvidence = reject; });
    this.confirmAccepted = () => {
      if (accepted) return;
      accepted = true;
      this.emitAccepted(input);
      resolveEvidence();
    };
    this.activePromptInputId = input.id;
    const dispatch = async () => {
      await this.emitSubmitted(input);
      if (this.session.cancelRequested) throw new Error('Stop arrived before this input reached native dispatch');
      if (this.closed || this.exitError) throw new Error('ACP connection closed before native dispatch');
      const pending = this.nativePrompt(prompt);
      submitted?.();
      return pending;
    };
    this.turnPromise = this.withExit(dispatch()).then(async result => {
      this.lastPromptStopReason = result.stopReason;
      if (this.goalCancellation?.inputId === input.id) this.goalCancellation.stopReason = result.stopReason;
      this.confirmAccepted();
      // An advertised native command can succeed without answer/tool chunks.
      // The RPC rejects failed commands. Older OpenCode releases may not send
      // the marker, so retain the successful command acknowledgement as well.
      if (compactCommand && result.stopReason === 'end_turn' && !this.turnCompacted)
        this.recordCompaction(`command:${input.id}`, 'opencode-compact-command', 'manual');
      // The native prompt can finish while _session/steering is resolving.
      // Wait for its injected/promptRequired answer before committing the
      // completion event and its input IDs.
      if (this.steerDecision) await this.steerDecision;
      this.confirmAntigravityGoalTerminal(result, input.id);
      if (!this.antigravitySteering) this.emitPromptUsage(result, this.turnInputIds);
      if (this.antigravitySteering) {
        if (result.stopReason === 'cancelled') this.antigravityStopConfirmed = true;
        if (!this.stopDuringSteer && result.stopReason !== 'cancelled')
          this.emit(this.session.id, 'turn.continued');
      } else if (this.interruptForSteer && !this.stopDuringSteer) {
        this.continuedInputIds = this.turnInputIds;
        this.emit(this.session.id, 'turn.continued');
      } else if (result.stopReason === 'cancelled') {
        this.reminderCursor = 0;
        this.emit(this.session.id, 'turn.cancelled', { inputIds: this.turnInputIds,
          message: result.stopReason, cancelReason: this.userStopRequested ? 'user' : 'agent' });
      }
      else if (result.stopReason === 'end_turn' && !this.turnActivity && !compactCommand) {
        this.reminderCursor = 0;
        this.emit(this.session.id, 'error', { inputIds: this.turnInputIds, message: `${this.session.harness} ended the ACP turn without an answer or tool activity. Check its provider credentials and agent logs.` });
      }
      else if (result.stopReason === 'end_turn') {
        this.emit(this.session.id, 'turn.completed', { inputIds: this.turnInputIds, message: result.stopReason });
        if (this.reminderCursor) void acknowledgeInboxReminder(this.session.id, this.reminderCursor, this.session.originFile)
          .catch(error => console.error(`ACP inbox acknowledgement: ${error}`));
        this.reminderCursor = 0;
      }
      else this.emit(this.session.id, 'error', { inputIds: this.turnInputIds, message: `ACP turn stopped: ${result.stopReason}` });
    }).catch(error => {
      if (this.session.harness === 'antigravity') {
        if (!accepted) this.emit(this.session.id, 'input.uncertain', { inputId: input.id, message: String(error) });
        if (this.antigravitySteering) this.antigravitySteeringError ||= String(error);
      }
      if (!accepted) {
        rejectEvidence(error);
        if (this.session.harness === 'antigravity' && !this.antigravitySteering && !this.exitError && !this.closed)
          this.emit(this.session.id, 'session.uncertain', { inputIds: this.turnInputIds, message: String(error) });
      }
      else if (this.interruptForSteer && this.stopDuringSteer && !this.exitError && !this.closed)
        this.emit(this.session.id, 'turn.cancelled', { inputIds: this.turnInputIds,
          message: 'cancelled', cancelReason: this.userStopRequested ? 'user' : 'agent' });
      else if (this.interruptForSteer && !this.exitError && !this.closed) {
        this.continuedInputIds = this.turnInputIds;
        this.emit(this.session.id, 'turn.continued');
      }
      else if (!this.exitError && !this.closed) {
        // Submission may have reached the agent before its reply failed.
        // A closed connection can reject before the process exit callback.
        if (!this.antigravitySteering) {
          this.busy = false;
          this.session.busy = false;
          this.emit(this.session.id, 'session.uncertain', { inputIds: this.turnInputIds, message: String(error) });
        }
        if (String(error).includes('ACP connection closed')) void this.runtime.stop();
      }
    }).finally(() => {
      if (!this.antigravitySteering) {
        this.busy = false;
        this.session.busy = false;
        this.resolveElicitations('Turn ended');
        this.session.cancelRequested = false;
        this.userStopRequested = false;
      }
      this.confirmAccepted = null;
    });
    await evidence;
    return { status: 'accepted', inputId: input.id };
  }

  async interrupt(expectedGenerationId) {
    const nativeGoalExecution = this.session.harness === 'opencode' && this.nativeGoalOwnsExecution;
    const generationId = nativeGoalExecution ? this.nativeExecutionId : this.promptGenerationId;
    if (typeof expectedGenerationId === 'string' && (!expectedGenerationId || expectedGenerationId !== generationId || !this.busy))
      return { status: 'not-current', generationId: expectedGenerationId };
    if (!this.busy) throw new Error('No active turn to stop');
    if (nativeGoalExecution) {
      if (!this.openCodeGoals?.socket || this.openCodeGoals.socket.destroyed) {
        this.openCodeGoals = new OpenCodeGoalClient(this, this.runtime.nativeGoalBridge);
        await this.openCodeGoals.start();
      }
      if (!this.busy || !this.nativeGoalOwnsExecution || this.nativeExecutionId !== generationId)
        return { status: 'not-current', generationId: expectedGenerationId || generationId };
    }
    if (this.steerPending || this.antigravitySteering) this.stopDuringSteer = true;
    this.session.cancelRequested = true;
    this.userStopRequested = true;
    try {
      if(nativeGoalExecution){
        await this.openCodeGoals.call('interrupt',{expectedExecutionId:generationId});
      }else await this.connection.cancel({ sessionId: this.session.nativeId });
    }
    catch (error) { this.userStopRequested = false; this.session.cancelRequested = false; throw error; }
    this.resolveElicitations('Turn stopped');
    return { status: 'accepted' };
  }

  options() {
    const model = this.configOptions.find(item => item.type === 'select' && item.category === 'model');
    const effort = this.configOptions.find(item => item.type === 'select' && item.category === 'thought_level');
    const entries = model?.options?.flatMap(item => item.options || [item]) || [];
    const effortEntries = effort?.options?.flatMap(item => item.options || [item]) || [];
    return { provider: 'configured', ...(this.session.harness==='opencode'?{nativeGoal:this.openCodeGoalReady===true,nativeGoalReason:this.nativeGoalError||'Native goals require OpenCode 2.4.6 and scoped native state.'}:{}), model: model?.currentValue || '', effort: effort?.currentValue || '',
      models: entries.map(item => ({ id: item.value, label: item.name,
        efforts: effortEntries.map(value => value.value), defaultEffort: effort?.currentValue || '' })) };
  }

  async applySelection(model, effort) {
    if (this.busy || this.preparingPrompt) throw new Error('Finish the current turn before changing settings');
    for (const [category, value] of [['model', model], ['thought_level', effort]]) {
      const option = this.configOptions.find(item => item.type === 'select' && item.category === category);
      if (value && option && value !== option.currentValue) {
        const result = await this.withExit(this.connection.setSessionConfigOption({ sessionId: this.session.nativeId, configId: option.id, value }));
        this.configOptions = result.configOptions || [];
      } else if (value && !option) throw new Error(`ACP agent does not expose ${category} selection`);
    }
  }

  async select(cmd) {
    await this.ready;
    await this.applySelection(cmd.model, cmd.effort);
    return this.options();
  }

  title(cmd) {
    if (cmd.mode === 'read') return { name: '', source: '' };
    return { name: cmd.name || '', source: cmd.mode === 'manual' ? 'manual' : 'generated' };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.openCodeGoals?.close();
    this.resolveElicitations('Chat closed');
    this.runtime.detach(this);
    if (this.session.harness === 'opencode' || this.session.harness === 'antigravity') {
      // These processes belong to one chat. Reusing Antigravity after
      // closeSession can retain a stale MCP catalog when scoped credentials
      // change on resume. A fresh process reloads the tools for the saved ID.
      await this.runtime.stop();
      await this.ready.catch(() => {});
      return;
    }
    await this.ready.catch(() => {});
    if (!this.runtime.exitError && this.session.nativeId)
      await this.withExit(this.connection.closeSession({ sessionId: this.session.nativeId }));
  }
}

export async function purgeOpenCodeSession(session) {
  if (!session.id || !/^[a-f0-9]{64}$/.test(session.scope || ''))
    throw new Error('Exact OpenCode chat and account scope are required for native deletion');
  const directory = openCodeStateDirectory(session);
  const state = existsSync(join(directory, '.chiso-native-goals-v1')) ? directory : undefined;
  const environment = opencodeEnvironment([], null, state);
  const config = JSON.parse(environment.OPENCODE_CONFIG_CONTENT);
  config.plugins = [...new Set([...(config.plugins || []), '-opencode.goal'])];
  environment.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
  const command = openCodeCommand();
  const run = async args => {
    try { return (await execOpenCode(command, args, { cwd: session.cwd,
      env: environment, timeout: 25000, maxBuffer: 32 << 20 })).stdout; }
    catch { throw new Error('OpenCode native deletion could not be verified'); }
  };
  const present = async () => {
    const rows = JSON.parse(await run(['session', 'list', '--standalone', '--max-count', '100000', '--format', 'json']));
    if (!Array.isArray(rows) || rows.length >= 100000) throw new Error('OpenCode native session inventory is incomplete');
    return rows.some(row => row.id === session.nativeId);
  };
  if (!(await present())) return { status: 'absent' };
  const help = await run(['session', 'delete', '--help']);
  const flags = help.includes('--standalone') ? ['--standalone'] : [];
  try { await run(['session', 'delete', ...flags, session.nativeId]); }
  catch (error) { if (await present()) throw error; }
  if (await present()) throw new Error('OpenCode still reports the deleted session');
  return { status: 'deleted' };
}

// Capability negotiation does not create or load a conversation. Use a private
// ACP connection, and require listing so deletion can be verified after a lost
// response. A missing capability retains native history.
export async function acpPurgeCapability(session) {
  const host = runtime(session.harness, { ...session, runtimeKey:`purge-probe:${session.id}` }, []);
  try {
    const initialized = await host.ready;
    const caps = initialized.agentCapabilities?.sessionCapabilities;
    return { supported:Boolean(caps?.delete && caps?.list), deleteAdvertised:Boolean(caps?.delete), listAdvertised:Boolean(caps?.list) };
  } finally { await host.stop(); }
}
