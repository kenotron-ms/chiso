// Connected Amplifier Unified client. Unified owns execution and its native history;
// this adapter only projects its version-1 HTTP/SSE session into chiso events.
import { accessSync, constants, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { isAbsolute, join, resolve } from 'node:path';
import { Agent, fetch } from 'undici';
import { parse as parseYAML } from 'yaml';
import { attachChisoMcp } from './unified-mcp.mjs';
import { isUnifiedLoopbackOrigin } from './unified-loopback.mjs';
import { chisoEnv, instanceMcpEnv, instanceStateDir } from './instance-xdg.mjs';
import { userMcpServerMap } from './user-mcp.mjs';

const policy = JSON.parse(readFileSync(new URL('./unified-policy.json', import.meta.url), 'utf8'));

const capabilities = { approvals: false, transcript_read: false, interrupt: true,
  live_input: true, attributed_service_input: false, native_steering: true };

function nativeSessionId(chisoId) {
  const bytes = createHash('sha256').update('muxterm-amplifier-unified-v1:').update(chisoId).digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x80; // deterministic UUIDv8
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function localConnection() {
  const dataDir = join(homedir(), '.amplifier-unified');
  let config = {};
  try {
    config = parseYAML(readFileSync(join(dataDir, 'config', 'server.yaml'), 'utf8')) ?? {};
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Could not read Unified server configuration.');
  }
  if (typeof config !== 'object' || Array.isArray(config) ||
      config.tls != null && (typeof config.tls !== 'object' || Array.isArray(config.tls)))
    throw new Error('Invalid Unified server configuration.');
  const url = new URL(policy.localURL);
  const port = config.port ?? Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid port in Unified server configuration.');
  let ca;
  switch (config.tls?.method ?? 'none') {
    case '': case 'none': break;
    case 'ca':
      url.protocol = 'https:';
      try { ca = readFileSync(join(dataDir, 'config', 'tls', 'ca.crt'), 'utf8'); }
      catch { throw new Error("Could not read Unified's local CA certificate."); }
      if (!ca.trim()) throw new Error('Invalid Unified local CA certificate.');
      break;
    default: throw new Error('Unsupported TLS method in Unified server configuration.');
  }
  url.port = String(port);
  return { base: url.origin, ca };
}

function connection() {
  let settings = { mode: 'local' };
  try {
    settings = JSON.parse(readFileSync(join(instanceStateDir(), 'sdk-chat', 'unified', 'connection.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Could not read Unified connection settings. Reconnect in AI settings.');
  }
  if (!['local', 'existing'].includes(settings.mode)) throw new Error('Invalid Unified connection mode. Reconnect in AI settings.');
  const local = settings.mode === 'local' ? localConnection() : undefined;
  const configured = local ? local.base : settings.url;
  const tokenFile = settings.mode === 'local'
    ? join(homedir(), '.amplifier-unified', 'config', 'auth', 'control-token')
    : join(instanceStateDir(), 'sdk-chat', 'unified', 'control-token');
  let url;
  try { url = new URL(configured); }
  catch { throw new Error('Invalid Unified host address. Reconnect in AI settings.'); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      !(['http:', 'https:'].includes(url.protocol))) throw new Error('Invalid Unified host address. Reconnect in AI settings.');
  const sameHost = isUnifiedLoopbackOrigin(configured, policy.loopbackHosts);
  if (url.protocol === 'http:' && !sameHost)
    throw new Error('Unified HTTP is allowed only on loopback; use HTTPS for a remote host');
  let token;
  try { token = readFileSync(tokenFile, 'utf8').trim(); }
  catch { throw new Error('Unified control token is unavailable. Reconnect in AI settings.'); }
  if (!token) throw new Error('Unified control token is empty. Reconnect in AI settings.');
  if (settings.sessionMcp != null && typeof settings.sessionMcp !== 'boolean')
    throw new Error('Invalid Unified session tools setting. Reconnect in AI settings.');
  if (settings.sessionMcp === true && !sameHost)
    throw new Error('Unified session tools require a same-host loopback Unified origin. Disable session tools for a remote host in AI settings.');
  return { base: url.origin, token, ca: local?.ca, sameHost, sessionMcp: sameHost && (settings.sessionMcp ?? policy.sessionMcpDefault) };
}

function stageError(stage, status) {
  const prefix = `Unified ${stage}`;
  let hint;
  if (status === 401 || status === 403) hint = 'Check the control token in AI settings.';
  else if (status >= 300 && status < 400) hint = 'The API redirected; check the Unified host address in AI settings.';
  else if (stage === 'message acceptance' && (!status || status >= 500))
    hint = 'Delivery may have succeeded; open this chat and check its saved input before sending again.';
  else if (stage === 'message acceptance' && status === 409)
    hint = 'The turn or its settings changed. Your message was not sent.';
  else if (stage === 'session creation' && (status === 400 || status === 422))
    hint = 'Check that the project path exists on the Unified host and the selected bundle is installed and supports Chiso session tools.';
  else if (status === 404) hint = 'Check the Unified host address and version in AI settings.';
  else if (status) hint = 'Check the Unified host and retry.';
  else hint = 'Check that Unified is running at the address in AI settings, then retry.';
  const detail = status ? ` returned HTTP ${status}` : ' could not reach the configured host';
  const error = new Error(`${prefix}${detail}. ${hint}`);
  error.status = status;
  return error;
}

function reasoningEfforts(model, catalog) {
  if (Array.isArray(model.reasoning)) return model.reasoning.filter(value => typeof value === 'string');
  const fields = catalog.metadata?.configSchema?.fields || [];
  const field = fields.find(row => row.id === 'reasoning_effort' &&
    Object.entries(row.show_when || {}).every(([key, expected]) => {
      const actual = ['model', 'default_model'].includes(key) ? model.id.toLowerCase() : '';
      const value = String(expected).toLowerCase();
      if (value.startsWith('not_contains:')) return !actual.includes(value.slice(13));
      if (value.startsWith('contains:')) return actual.includes(value.slice(9));
      if (value.startsWith('not_startswith:')) return !actual.startsWith(value.slice(15));
      if (value.startsWith('startswith:')) return actual.startsWith(value.slice(11));
      if (value.startsWith('matches:')) {
        try { return new RegExp(value.slice(8), 'i').test(actual); }
        catch { return false; }
      }
      return actual === value;
    }));
  return (field?.choices || []).map(choice => choice?.value ?? choice)
    .filter(value => typeof value === 'string');
}

function checkedSelection(options, modelId, effort) {
  const model = options.models.find(row => row.id === modelId);
  if (!model) throw new Error('Unified provider or model is unavailable');
  if (effort && !model.efforts.includes(effort))
    throw new Error('Unified reasoning effort is unavailable for this model');
  return { instance: options.provider, model: model.id, ...(effort ? { effort } : {}) };
}

// Exact defaults published by Chiso's canonical and legacy behavior aliases.
// A display name alone, custom environment, URL or wrapper is never ownership.
function managedLegacyMcp(server) {
  if (!server || Object.keys(server).some(key => !['command', 'args', 'env'].includes(key)) ||
      Object.entries(server.env || {}).some(([key, value]) => key !== 'XDG_RUNTIME_DIR' || value !== 'XDG_RUNTIME_DIR')) return false;
  if (isDeepStrictEqual(server.args, ['mcp']))
    return ['chiso', 'muxterm', ...['chiso', 'muxterm'].flatMap(name =>
      [join(homedir(), '.local', 'bin', name), '/usr/local/bin/' + name, '/opt/' + name])].includes(server.command);
  const wrapper = "if command -v chiso >/dev/null 2>&1; then\n  exec chiso mcp\nelif command -v muxterm >/dev/null 2>&1; then\n  exec muxterm mcp\nelse\n  echo 'Chiso or legacy muxterm command not found' >&2\n  exit 127\nfi\n";
  return server.command === 'sh' && isDeepStrictEqual(server.args, ['-c', wrapper]);
}

export class UnifiedStream {
  constructor(session, emit, { mountMcp = true } = {}) {
    this.session = session;
    this.emit = emit;
    this.closed = false;
    this.clientId = `chiso-${session.id}`;
    this.nativeId = session.nativeId || session.continuationNativeId || nativeSessionId(session.id);
    this.currentInputId = '';
    this.usageSnapshot = '';
    this.inputDir = join(instanceStateDir(), 'sdk-chat', 'unified-inputs', session.id);
    this.emittedInputs = new Set();
    this.emittedText = new Map();
    this.emittedAliases = new Set();
    this.emittedToolEvents = new Set();
    this.emittedQuestionEvents = new Set();
    this.lastTerminalId = '';
    this.lastRevision = -1;
    this.controller = null;
    this.connection = connection();
    // Trust only this local Unified connection. Other hosts and harnesses keep
    // normal certificate verification; the SSE stream uses this dispatcher too.
    this.dispatcher = this.connection.ca ? new Agent({ connect: { ca: this.connection.ca } }) : undefined;
    this.mountMcp = mountMcp;
    this.ready = this.initialize();
  }

  async request(method, path, body, stage, allowMissing = false) {
    let response;
    try {
      response = await fetch(this.connection.base + path, {
        dispatcher: this.dispatcher,
        method, redirect: 'manual', signal: AbortSignal.timeout(stage === 'message acceptance' ? 60000 : 15000),
        headers: { Authorization: `Bearer ${this.connection.token}`,
          ...(!this.session.catalog ? { 'X-Amplifier-Client': this.clientId } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(stage === 'question response' ? { 'X-Amplifier-State-Transport': 'delta-v1' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { throw stageError(stage, 0); }
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) throw stageError(stage, response.status);
    let result;
    try { result = await response.json(); }
    catch { throw new Error(`Unified ${stage} returned an invalid response. Check the Unified host version in AI settings.`); }
    if (result?.accepted === false) throw new Error(`Unified ${stage} was declined. Check the Unified host in AI settings.`);
    return result;
  }

  async removeLegacySmartTools(state) {
    const servers = state.smartTools?.servers || [];
    const managed = row => row.id === 'muxterm' && row.name === 'muxterm' &&
      row.transport === 'stdio' && !row.installationId &&
      ['muxterm', join(homedir(), '.local', 'bin', 'muxterm'), '/usr/local/bin/muxterm', '/opt/muxterm'].includes(row.command) &&
      JSON.stringify(row.args) === '["mcp"]' && !row.url &&
      (!row.auth || row.auth === 'environment') && !Object.keys(row.headers || {}).length &&
      Object.entries(row.env || {}).every(([key, value]) => key === 'XDG_RUNTIME_DIR' && value === 'XDG_RUNTIME_DIR');
    const legacy = servers.filter(managed);
    if (!legacy.length) return;
    const sessions = Array.isArray(state.sessions) ? state.sessions : Object.values(state.sessions || {});
    if (sessions.some(row => ['working', 'starting', 'running', 'stopping', 'busy'].includes(row.status) ||
        row.collaborationGeneration?.id && !row.collaborationGeneration.terminal ||
        row.questions?.some(question => question.status === 'pending') ||
        row.approvals?.some(approval => approval.status === 'pending')) ||
        Object.values(state.smartTools?.operations || {}).some(operation => operation.serverId === 'muxterm' &&
          ['queued', 'running'].includes(operation.status))) {
      throw new Error('Chiso session tools setup is waiting for existing Unified work to finish before removing the legacy muxterm connector. No worker was stopped.');
    }
    for (const row of legacy) {
      // Only the known installed CLI registration is managed here. In
      // particular, never remove a user server merely named muxterm, nor its
      // credentials, installations, files, or other environment mappings.
      let failure;
      try { await this.action('smartTools.remove', { id: row.id }); }
      catch (error) { failure = error; }
      // A lost response must be reconciled before another mutation is tried.
      const current = await this.request('GET', '/api/state', undefined, 'legacy connector migration');
      if ((current.state || current).smartTools?.servers?.some(server => server.id === row.id)) {
        throw failure || new Error('Unified did not confirm removal of its legacy muxterm connector. Review Smart Tools in Unified before retrying.');
      }
    }
  }

  async prepareSessionTools() {
    if (!this.mountMcp || !this.connection.sameHost) return;
    const response = await this.request('GET', '/api/state', undefined, 'session tools setup');
    await this.removeLegacySmartTools(response.state || response);
  }

  async initialize() {
    if (this.session.catalog) return;
    const attached = await this.request('POST', '/api/clients/attach', {
      clientId: this.clientId, kind: 'native', protocolVersion: 1, includeState: false,
    }, 'client attach');
    if (attached.protocolVersion !== 1 || !attached.hostInstanceId)
      throw new Error('Unified host does not support connected-client protocol version 1');
    if (this.closed) return;
    let first = await this.request('GET', `/api/sessions/${encodeURIComponent(this.nativeId)}`,
      undefined, 'session read', true);
    if (!first && !this.session.nativeId) {
      // Read before create on every restart. If creation's response is lost,
      // inspect the stable native ID before deciding whether to retry.
      const selection = this.session.model
        ? checkedSelection(await this.readOptions(this.session.provider, {}), this.session.model, this.session.effort)
        : undefined;
      const bundle = await this.creationBundle();
      try {
        await this.request('POST', '/api/actions', { id: `chiso-create-${this.nativeId}`,
          action: 'session.create', args: { id: this.nativeId, workspace: this.session.cwd,
            ...(bundle ? { bundle } : {}),
            ...(selection ? { selection } : {}),
            ...(this.session.openingTitle ? { title: this.session.openingTitle } : {}), select: false } }, 'session creation');
      } catch (error) {
        try {
          first = await this.request('GET', `/api/sessions/${encodeURIComponent(this.nativeId)}`,
            undefined, 'session read', true);
        } catch { /* Preserve the creation-stage failure if recovery cannot be confirmed. */ }
        if (!first) throw error;
      }
    }
    first ||= await this.request('GET', `/api/sessions/${encodeURIComponent(this.nativeId)}`,
      undefined, 'session read');
    if (this.closed) return;
    if (first.protocolVersion !== 1)
      throw new Error('Unified session protocol changed; update the Unified adapter');
    if (first.session?.id !== this.nativeId) throw new Error('Unified returned a different session');
    if (this.closed) return;
    const initialStream = await this.openEventStream();
    if (this.closed) { initialStream.controller.abort(); return; }
    this.session.nativeId = this.nativeId;
    this.emit(this.session.id, 'session.started', { id: `unified:session:${this.nativeId}`,
      nativeId: this.nativeId, capabilities });
    this.applySnapshot(first);
    this.followPromise = this.follow(initialStream);
    // Observation and steering remain live while setup waits for the host's
    // normal idle boundary. A genuine new send awaits the same single flight.
    void this.restoreMcp().catch(() => {});
  }

  async action(action, args, id = randomUUID()) {
    const response = await this.request('POST', '/api/actions', {
      id, action, args,
    }, action);
    return response.result;
  }

  configuration() {
    return this.action('conversation.configuration', { sessionId: this.nativeId });
  }

  async creationBundle() {
    const proposal = this.session.proposal;
    if (proposal && (!this.connection.sameHost || !this.connection.sessionMcp))
      throw new Error('Memory proposals require a same-host Unified session connector');
    if (!proposal && (!this.mountMcp || !this.connection.sessionMcp)) return this.session.bundle;
    let record;
    try { record = JSON.parse(readFileSync(this.scopeRecordPath(), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (record && (record.base !== this.connection.base || record.nativeId !== this.nativeId))
      throw new Error('Restore this chat’s original Unified connection');
    // Keep the original creation intent across a lost response or sidecar exit.
    if (record?.initialBundle) return record.initialBundle;
    let selected = this.session.bundle;
    if (!selected) {
      // Resolve this project's actual Unified default, rather than borrowing
      // another client's current workspace or duplicating native YAML policy.
      // Registering the folder is also part of ordinary native chat creation.
      const workspace = await this.action('workspace.add', { path: this.session.cwd }, `chiso-workspace-${this.nativeId}`);
      const defaults = await this.action('workspace.bundleDefault.inspect', { workspaceId: workspace?.workspaceId });
      selected = defaults?.effective;
    }
    if (typeof selected !== 'string' || !selected)
      throw new Error('Choose a Unified project bundle before sending');
    if (proposal) {
      const { name, command, args } = proposal.server;
      const bundle = join(this.session.cwd, 'memory-bundle.yaml');
      const manifest = { bundle: { name: 'chiso-memory', version: '1.0.0' },
        includes: [{ bundle: selected }], tools: [{ module: 'tool-mcp', source: policy.mcpModuleSource,
          config: { servers: { [name]: { command, args } } } }] };
      writeFileSync(bundle, JSON.stringify(manifest), { flag: 'wx', mode: 0o600 });
      return bundle;
    }
    record ||= { nativeId: this.nativeId, base: this.connection.base };
    const overlay = this.scopedBundle(selected, record);
    record.initialBundle = overlay.bundle;
    this.writeScopeRecord(record);
    return overlay.bundle;
  }

  visibleBundle(bundle) {
    if (!bundle) return bundle;
    try {
      const record = JSON.parse(readFileSync(this.scopeRecordPath(), 'utf8'));
      if (record.base === this.connection.base && record.nativeId === this.nativeId)
        return record.bundles?.[bundle] || bundle;
    } catch { /* Catalog reads do not change tools ownership. */ }
    return bundle;
  }

  async options(requestedProvider = this.session.catalog ? this.session.provider : '') {
    await this.ready;
    if (this.session.catalog) return this.readOptions(requestedProvider, {});
    const [options, access] = await Promise.all([
      this.readOptions(requestedProvider, this.configuration()),
      this.action('access.get', { sessionId: this.nativeId }).catch(() => null),
    ]);
    return { ...options, unifiedAccess: access };
  }

  async readOptions(requestedProvider, configurationResult) {
    const statePath = !this.session.nativeId ? '/api/state'
      : `/api/state?sessionId=${encodeURIComponent(this.nativeId)}`;
    const [response, configuration] = await Promise.all([
      this.request('GET', statePath, undefined, 'model catalog'),
      configurationResult,
    ]);
    const state = response.state || response;
    const setup = state.setup || {};
    const selection = configuration.pendingModelSelection || configuration.selection || {};
    const enabledProviders = (setup.providers || [])
      .filter(row => row.enabled !== false && row.config?.chat_enabled !== false);
    const providers = enabledProviders.map(row => row.id);
    // Choose a catalog to browse even before the user pins a model. Keeping
    // the model empty still lets Unified resolve its bundle default at send.
    const provider = requestedProvider && requestedProvider !== 'configured'
      ? requestedProvider : selection.instance || providers[0] || '';
    const providerRow = enabledProviders.find(row => row.id === provider);
    const catalog = providerRow && (state.modelCatalogs?.[providerRow.sharedCatalogKey] || setup.providerCatalogs?.[provider]);
    const models = (catalog?.models || []).map(row => ({
      id: row.id, label: row.display_name || row.id,
      efforts: reasoningEfforts(row, catalog),
      ...(Array.isArray(row.capabilities) ? { vision: row.capabilities.includes('vision') } : {}),
    }));
    return { provider, providers, models, defaultModel: '',
      model: selection.instance === provider ? selection.model || '' : '',
      effort: selection.instance === provider ? selection.effort || '' : '',
      configurationRevision: configuration.nextMessageRevision,
      unifiedModes: configuration.bundle === this.modeReportBundle
        ? state.runtimeControl?.[this.nativeId]?.['mode.list'] : undefined,
      unifiedBundles: Array.isArray(state.registeredBundles)
        ? state.registeredBundles.filter(row => typeof row.value === 'string')
          .map(row => ({ value: row.value, label: row.label || row.value }))
        : undefined,
      unifiedConfiguration: {
        bundle: this.visibleBundle(configuration.bundle),
        nextBundle: this.visibleBundle(configuration.pendingBundleSelection?.bundle),
        model: configuration.selection?.model,
        nextModel: configuration.pendingModelSelection?.model,
        blockedReason: configuration.blockedReason || this.mcpError,
      } };
  }

  async managementAction(action, args, id = randomUUID()) {
    await this.action(action, args, id);
    return this.waitManagement(action, id);
  }

  async waitManagement(action, id, scopedConfiguration = action === 'configuration.apply') {
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      const response = await this.request('GET', `/api/state?sessionId=${encodeURIComponent(this.nativeId)}`, undefined, action);
      let result = (response.state || response).managementResults?.[id];
      if (result?.phase === 'ready' && scopedConfiguration) {
        const snapshot = await this.request('GET', `/api/sessions/${encodeURIComponent(this.nativeId)}`,
          undefined, 'session tools configuration receipt');
        const pending = snapshot.session?.pendingConfiguration;
        if (pending?.commandId !== id)
          throw new Error('Unified has not confirmed the original session tools operation. Inspect its configuration receipt before retrying.');
        // A queued management request may be acknowledged before its idle
        // configuration operation finishes. Only mounted readback is ready.
        result = pending.phase === 'ready' && pending.effect === 'mounted'
          ? { phase: 'ready' } : { phase: pending.phase, error: pending.error };
      }
      if (result?.phase === 'ready') return response.state || response;
      if (result?.phase === 'error') {
        const error = new Error(result.error || `Unified ${action} failed`);
        error.confirmedManagementFailure = true;
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error(`Unified ${action} is still unconfirmed. Reload settings to check the host outcome.`);
  }

  async selectExecution(cmd) {
    await this.ready;
    const sessionId = this.nativeId;
    const value = cmd.value;
    switch (cmd.executionSetting) {
      case 'loadBundles':
        await this.managementAction('bundles.list', {});
        break;
      case 'loadModes':
      case 'mode': {
        const { bundle } = await this.configuration();
        const operation = cmd.executionSetting === 'loadModes'
          ? 'mode.list' : value ? 'mode.set' : 'mode.clear';
        await this.managementAction('runtime.control', {
          sessionId, operation, args: operation === 'mode.set' ? { name: value } : {},
        });
        this.modeReportBundle = bundle;
        break;
      }
      case 'bundle': {
        await this.restoreMcp();
        const current = await this.options();
        if (!current.unifiedBundles?.some(row => row.value === value))
          throw new Error('Choose a bundle from the Unified catalog');
        if (cmd.configurationRevision !== String(current.configurationRevision))
          throw new Error('Unified settings changed. Reload the options before selecting again.');
        const bundle = this.connection.sessionMcp ? this.scopedBundle(value).bundle : value;
        await this.action('conversation.configure', {
          sessionId, bundle, expectedRevision: current.configurationRevision,
        });
        break;
      }
      case 'access':
        if (!['ask', 'inherit', 'full'].includes(value) || !cmd.accessRevision)
          throw new Error('Choose an access policy and reload settings if they changed');
        await this.action('access.set', {
          sessionId, scope: 'session', mode: value, expectedRevision: cmd.accessRevision,
        });
        break;
      default:
        throw new Error('Unknown Unified execution setting');
    }
    return this.options();
  }

  async select(cmd) {
    if (cmd.executionSetting) return this.selectExecution(cmd);
    if (cmd.mode && cmd.mode !== 'agent') throw new Error('Unified mode is managed by its bundle');
    const options = await this.options(cmd.provider);
    if (cmd.configurationRevision !== '' && cmd.configurationRevision !== undefined &&
        cmd.configurationRevision !== String(options.configurationRevision))
      throw new Error('Unified settings changed. Reload the options before selecting again.');
    const selection = checkedSelection(options, cmd.model, cmd.effort);
    await this.action('conversation.configure', { sessionId: this.nativeId,
      expectedRevision: options.configurationRevision, selection });
    return this.options(options.provider);
  }

  async title(cmd) {
    await this.ready;
    if (cmd.mode === 'suggest') return { name: this.lastRow?.title || '' };
    if (cmd.mode === 'manual' || cmd.mode === 'generated') {
      const result = await this.request('POST', `/api/sessions/${encodeURIComponent(this.nativeId)}/commands`, {
        id: randomUUID(), action: 'session.rename', args: { title: cmd.name },
      }, 'session rename');
      if (result.session) this.applySnapshot(result);
      return { name: cmd.name, source: cmd.mode };
    }
    return { name: this.lastRow?.title || '', source: 'native' };
  }

  async prepareContinuationAttachment(history) {
    await this.ready;
    const name = 'Previous Chiso conversation.json';
    let error;
    try {
      await this.action('attachment.add', { sessionId: this.nativeId, name,
        base64: Buffer.from(JSON.stringify({ description: 'Historical conversation for reference', messages: history })).toString('base64') });
    } catch (failure) { error = failure; }
    const snapshot = await this.request('GET', `/api/sessions/${encodeURIComponent(this.nativeId)}`, undefined, 'session read');
    const attachment = snapshot.session?.draftAttachments?.find(item => item.name === name);
    if (!attachment?.id) throw error || new Error('Amplifier did not retain the conversation attachment');
    return attachment.id;
  }

  async verifyContinuationBoundary() {
    await this.ready;
    const snapshot = await this.request('GET', `/api/sessions/${encodeURIComponent(this.nativeId)}`, undefined, 'session read');
    if (!['idle', 'stopped'].includes(snapshot.session?.status) || snapshot.session?.approvals?.some(item => item.status === 'pending') ||
        snapshot.session?.questions?.some(item => item.status === 'pending'))
      throw new Error('Finish the Amplifier turn and any pending approvals before switching');
  }

  async attachmentDraft() {
    const snapshot = await this.request('GET', `/api/sessions/${encodeURIComponent(this.nativeId)}`,
      undefined, 'attachment draft read');
    return snapshot.session?.draftAttachments || [];
  }

  async stageAttachment(inputId, item, bytes) {
    // The released upload action returns state but no attachment-specific receipt.
    // Use a deterministic name to recover this upload from the private draft.
    const key = createHash('sha256').update(JSON.stringify([this.nativeId, inputId, item.id])).digest('hex');
    const name = `${key.slice(0, 24)}-${Array.from(item.name).slice(0, 175).join('')}`;
    let failure;
    try {
      await this.request('POST', '/api/actions', {
        id: `chiso-upload-${key}`, action: 'attachment.add',
        args: { sessionId: this.nativeId, name, base64: bytes.toString('base64') },
      }, 'attachment upload');
    } catch (error) {
      failure = error;
    }
    const draft = await this.attachmentDraft();
    const attachment = draft.find(row => row.name === name && row.size === bytes.length);
    if (!attachment?.id) throw failure || new Error('Unified did not retain the uploaded attachment');
    return attachment;
  }

  async prepareUserAttachments(input, ids, configuration) {
    const items = input.attachments || [];
    if (!items.length) return;
    if (input.kind !== 'user' || this.session.busy)
      throw new Error('Send attachments after the current Amplifier turn finishes');
    if (items.length + ids.length > 8)
      throw new Error('Amplifier allows up to 8 attachments per message, including any continuation context');
    if (items.some(item => item.kind === 'image')) {
      const options = await this.readOptions('', configuration);
      if (options.models.find(model => model.id === options.model)?.vision === false)
        throw new Error('The selected Amplifier model does not support images. Choose a vision-capable model or remove the image.');
    }
    for (const item of items) {
      const bytes = readFileSync(item.path);
      if (bytes.length === 0 || bytes.length > 20 * 1024 * 1024)
        throw new Error('Choose a nonempty attachment up to 20 MiB');
      const staged = await this.stageAttachment(input.id, item, bytes);
      ids.push(staged.id);
      if (item.kind === 'image' && !staged.mime?.startsWith('image/'))
        throw new Error('Amplifier accepts PNG, JPEG, GIF, and WebP images');
    }
  }

  scopeRecordPath() {
    return join(instanceStateDir(), 'sdk-chat', 'unified-scopes', this.session.id + '.json');
  }

  writeScopeRecord(record) {
    const path = this.scopeRecordPath();
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    const temporary = path + '.' + randomUUID();
    try {
      writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
      renameSync(temporary, path);
    } finally { rmSync(temporary, { force: true }); }
  }

  refreshScopedOrigin(path) {
    const originFile = path.replace(/\.json$/, '.token');
    if (!this.session.originFile) throw new Error('Chiso session tools require a scoped connector. Reopen this chat.');
    const token = readFileSync(this.session.originFile, 'utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Chiso session tools capability is invalid. Reopen this chat.');
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    const temporary = originFile + '.' + randomUUID();
    try {
      writeFileSync(temporary, token, { mode: 0o600 });
      renameSync(temporary, originFile);
    } finally { rmSync(temporary, { force: true }); }
  }

  scopedServer() {
    const originFile = this.scopeRecordPath().replace(/\.json$/, '.token');
    const command = chisoEnv('MUXTERM_CHAT_MCP_BIN');
    if (!this.session.originFile || !command)
      throw new Error('Chiso session tools require a scoped connector. Reopen this chat from Chiso.');
    this.refreshScopedOrigin(this.scopeRecordPath());
    return { command, args: ['mcp'], env: { ...instanceMcpEnv(),
      CHISO_CHAT_ORIGIN_FILE: originFile, MUXTERM_CHAT_ORIGIN_FILE: originFile,
      CHISO_CHAT_MCP_LOCAL_ONLY: '1', MUXTERM_CHAT_MCP_LOCAL_ONLY: '1',
      CHISO_MCP_GUIDANCE: 'coordination', CHISO_SESSION_MCP_GENERATION: new URL('.', import.meta.url).pathname } };
  }

  scopedBundle(baseBundle, record) {
    record ||= JSON.parse(readFileSync(this.scopeRecordPath(), 'utf8'));
    if (record.nativeId !== this.nativeId || record.base !== this.connection.base)
      throw new Error('Restore this chat’s original Unified connection');
    const server = this.scopedServer();
    // Native bundle references are relative to the project, while the overlay
    // lives in Chiso's private state. Preserve those original path semantics.
    let included = baseBundle;
    if (baseBundle.startsWith('~/')) included = join(homedir(), baseBundle.slice(2));
    else if (!isAbsolute(baseBundle) && !baseBundle.includes('://') &&
        (baseBundle.startsWith('.') || baseBundle.includes('/')))
      included = resolve(this.session.cwd, baseBundle);
    // JSON is YAML too. This immutable, per-chat overlay contains capability
    // file paths, never tokens. Unified qualifies its module before mounting it.
    const manifest = JSON.stringify({ bundle: { name: 'chiso-session-tools', version: '1.0.0' },
      includes: [{ bundle: included }], tools: [{ module: 'tool-mcp', source: policy.mcpModuleSource,
        config: { servers: { ...userMcpServerMap(this.session.cwd), chiso: server } } }] }, null, 2) + '\n';
    const digest = createHash('sha256').update(manifest).digest('hex');
    const bundle = join(instanceStateDir(), 'sdk-chat', 'unified-bundles', digest, 'bundle.yaml');
    mkdirSync(join(bundle, '..'), { recursive: true, mode: 0o700 });
    try { writeFileSync(bundle, manifest, { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if (error.code !== 'EEXIST' || readFileSync(bundle, 'utf8') !== manifest) throw error;
    }
    record.bundles = { ...record.bundles, [bundle]: baseBundle };
    record.server = server;
    this.writeScopeRecord(record);
    return { bundle, record };
  }

  async configureScopedMcp() {
    const path = this.scopeRecordPath();
    let record;
    try { record = JSON.parse(readFileSync(path, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('Could not read Chiso session tools ownership. Reopen this chat.'); }
    if (record && (record.nativeId !== this.nativeId || record.base !== this.connection.base))
      throw new Error('This chat has a different Unified tools owner. Restore its original connection before changing session tools.');
    if (this.connection.sessionMcp) {
      try { accessSync(chisoEnv('MUXTERM_CHAT_MCP_BIN') || '', constants.X_OK); }
      catch { throw new Error('The scoped Chiso connector is missing or cannot run. Reopen this chat from an available Chiso installation.'); }
    }
    if (record?.server || record?.previousServer) this.refreshScopedOrigin(path);
    if (!this.connection.sessionMcp && !record) return;
    const snapshot = await this.request('GET', `/api/sessions/${encodeURIComponent(this.nativeId)}`, undefined, 'session tools boundary');
    const row = snapshot.session;
    if (['working', 'starting', 'running', 'stopping', 'busy'].includes(row?.status) ||
        row?.collaborationGeneration?.id && !row.collaborationGeneration.terminal ||
        row?.pendingConfiguration && !['ready', 'error'].includes(row.pendingConfiguration.phase) &&
          row.pendingConfiguration.commandId !== record?.commandId)
      throw new Error('Chiso session tools are waiting for existing Unified work or settings to finish. No input was sent or worker stopped.');
    if (record?.commandId) {
      // Never repeat an uncertain mutation, including after a sidecar restart.
      // Its original host receipt remains the only completion authority.
      try { await this.waitManagement('session tools configuration', record.commandId, true); }
      catch (error) {
        if (error.confirmedManagementFailure) {
          delete record.commandId;
          this.writeScopeRecord(record);
        }
        throw error;
      }
      delete record.commandId;
      delete record.previousServer;
      this.writeScopeRecord(record);
    }
    await this.prepareSessionTools();
    if (!record) {
      // Stock Unified can retire a released legacy ephemeral owner but rejects
      // a live worker that never had MCP. Both paths use existing host APIs;
      // configuration.apply below owns that worker's normal idle restart.
      let attachment;
      try {
        attachment = await attachChisoMcp(this.connection, this.session, this.nativeId);
        await attachment.retire();
      } catch (error) {
        if (error.attachmentReason !== 'MCP attachment requires a fresh native worker; existing work was not stopped') throw error;
      } finally { await attachment?.close(); }
    }
    const state = await this.managementAction('configuration.inspect', { id: this.nativeId });
    const report = state.runtimeControl?.[this.nativeId]?.['configuration.inspect'];
    const inspected = report?.plan ? report : (await this.request('GET',
      `/api/sessions/${encodeURIComponent(this.nativeId)}`, undefined, 'session tools configuration')).session?.configuration;
    if (!inspected?.capabilities?.configuration || !Array.isArray(inspected.plan?.tools) || !inspected.plan.tools.length)
      throw new Error('The selected Unified bundle does not support Chiso session tools. Choose a supported bundle in Unified.');
    if (Object.values(inspected.disabledModules || {}).some(items => items?.length))
      throw new Error('Unified has disabled runtime modules. Chiso preserved those restrictions; review the conversation configuration in Unified before enabling session tools.');
    let module = inspected.plan.tools.find(item => item.module === 'tool-mcp');
    if (module?.enabled === false)
      throw new Error('The selected Unified bundle disables tool-mcp. Enable it in Unified before using Chiso session tools.');
    if (!module) {
      if (!this.connection.sessionMcp) return;
      // Root replacement resets saved module edits, modes and budgets. Never
      // discard an existing conversation's settings to install a connector.
      throw new Error('Start a new chat with session tools enabled');
    }
    const plan = structuredClone(inspected.plan);
    module = plan.tools.find(item => item.module === 'tool-mcp');
    const servers = module.config?.servers || {};
    const existing = servers.chiso;
    if (managedLegacyMcp(servers.muxterm)) delete servers.muxterm;
    const owned = existing && (managedLegacyMcp(existing) || record &&
      (isDeepStrictEqual(existing, record.server) || isDeepStrictEqual(existing, record.previousServer)));
    if (existing && !owned)
      throw new Error('This Unified conversation already has a custom chiso MCP server. Chiso preserved it; review that server in Unified before enabling session tools.');
    if (this.connection.sessionMcp) {
      // The host owns this stdio process across connected-client reconnects.
      // Only instance routing and a per-chat capability path cross the boundary.
      // The file rotates atomically; chiso mcp reads it anew for every request.
      servers.chiso = this.scopedServer();
    } else { delete servers.chiso; }
    module.config = { ...module.config, servers };
    record ||= { nativeId: this.nativeId, base: this.connection.base };
    if (!isDeepStrictEqual(plan, inspected.plan)) {
      record.commandId = randomUUID();
      record.previousServer = existing;
      record.server = servers.chiso;
      this.writeScopeRecord(record);
      // The host validates provenance, restores redacted fields and fences
      // concurrent work. It alone decides when the saved plan may restart.
      await this.managementAction('configuration.apply', { id: this.nativeId, config: plan, whenIdle: true }, record.commandId);
      delete record.commandId;
      delete record.previousServer;
    }
    this.writeScopeRecord(record);
    const discovered = await this.managementAction('runtime.control', {
      sessionId: this.nativeId, operation: 'catalog.inspect', args: {},
    });
    const tools = discovered.runtimeControl?.[this.nativeId]?.['catalog.inspect']?.tools;
    const names = new Set((tools || []).map(tool => tool.name));
    if (!Array.isArray(tools) || (this.connection.sessionMcp
      ? ['list_workspaces', 'list_chat_sessions', 'list_work_items'].some(name => !names.has('mcp_chiso_' + name))
      : [...names].some(name => name.startsWith('mcp_chiso_'))))
      throw new Error('Unified did not confirm the requested Chiso tools in its worker catalog. Check the scoped connector and bundle in Unified, then reopen this chat.');
  }

  async restoreMcp() {
    if (!this.mountMcp) return;
    const current = connection();
    if (current.base !== this.connection.base || current.token !== this.connection.token || current.ca !== this.connection.ca)
      throw new Error('The Unified connection changed. Reopen this chat before sending another input.');
    if (current.sessionMcp !== this.connection.sessionMcp) {
      this.connection = current;
      this.mcpConfigured = false;
    }
    if (!this.connection.sameHost || this.mcpConfigured) return;
    this.mcpReconnect ??= this.configureScopedMcp()
      .then(() => { this.mcpConfigured = true; this.mcpError = ''; })
      .catch(error => { this.mcpError = error.message; throw error; })
      .finally(() => { this.mcpReconnect = undefined; });
    await this.mcpReconnect;
  }

  async send(input) {
    // Capture the run and Stop fence before yielding. A later snapshot can
    // describe a different turn by the time the command reaches Unified.
    const row = this.lastRow;
    const generation = row?.collaborationGeneration;
    const steering = input.kind === 'steer';
    if (steering && (!generation?.id || generation.terminal || row.status === 'stopping' ||
        !Number.isInteger(row.interruptionRevision))) {
      throw new Error('No active Amplifier turn is ready to steer. Your message was not sent.');
    }
    await this.ready;
    // Steering an existing turn must remain available while its worker owns
    // the old configuration. Ordinary sends require the scoped bridge first.
    if (!steering) await this.restoreMcp();
    // Persist attribution and display text before Unified can publish its snapshot.
    const configuration = steering ? null : await this.configuration();
    if (input.expectedConfigurationRevision != null && !steering &&
        input.expectedConfigurationRevision !== configuration.nextMessageRevision)
      throw new Error('Chat settings changed. Review controls before sending again.');
    if (input.expectedAccessRevision) {
      const access = await this.action('access.get', { sessionId:this.nativeId });
      if (access.revision !== input.expectedAccessRevision)
        throw new Error('Access policy changed. Review controls before sending again.');
    }
    const path = this.inputPath(input.id);
    const attachment = this.session.continuationAttachment;
    const metadata = { kind: input.kind, source: input.source, text: input.displayContent ?? input.content,
      ...(attachment ? { continuationContext: true } : {}),
      ...(input.attachments?.length ? { attachments: input.attachments.map(({ id, name, kind }) => ({ id, name, kind })) } : {}) };
    mkdirSync(this.inputDir, { recursive: true, mode: 0o700 });
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(metadata), { mode: 0o600 });
      linkSync(temporary, path);
    } catch (error) {
      // A retry with this input ID uses the original projection.
      if (error.code !== 'EEXIST') throw error;
    } finally {
      rmSync(temporary, { force: true });
    }
    const sessionPath = `/api/sessions/${encodeURIComponent(this.nativeId)}`;
    const attachmentIds = attachment ? [attachment] : [];
    const continuationCount = attachmentIds.length;
    let sending = false;
    let result;
    try {
      await this.prepareUserAttachments(input, attachmentIds, configuration);
      const command = {
        id: input.id, action: 'conversation.send', args: { text: input.content,
          ...(steering ? { expectedGenerationId: generation.id,
            expectedInterruptionRevision: row.interruptionRevision } : {}),
          ...(attachmentIds.length ? { attachmentIds } : {}),
          ...(configuration ? { expectedConfigurationRevision: configuration.nextMessageRevision } : {}) },
      };
      sending = true;
      result = await this.request('POST', `${sessionPath}/commands`, command, 'message acceptance');
      if (!result.accepted) throw new Error('Unified did not confirm message acceptance');
    } catch (error) {
      // Reconcile a dropped send response by stable input ID before removing
      // staged files. An accepted command consumes its draft attachment IDs.
      const latest = sending
        ? await this.request('GET', sessionPath, undefined, 'session read').catch(() => null)
        : null;
      if (latest) this.applySnapshot(latest);
      if (!this.emittedInputs.has(input.id)) {
        if (!sending || latest) {
          for (const id of attachmentIds.slice(continuationCount)) {
            await this.action('attachment.remove', { sessionId: this.nativeId, id }).catch(() => {});
          }
        }
        throw error;
      }
    }
    if (result?.session) this.applySnapshot(result);
    if (this.acceptInput(input.id, input.content)) this.currentInputId = input.id;
    return { status: 'accepted', inputId: input.id };
  }

  async archiveTurn() {
    const path = `/api/sessions/${encodeURIComponent(this.nativeId)}`;
    const read = async () => {
      const snapshot = await this.request('GET', path, undefined, 'archive session read');
      if (snapshot.protocolVersion !== 1 || snapshot.session?.id !== this.nativeId)
        throw new Error('Unified returned an invalid archive session snapshot');
      return snapshot.session;
    };
    const active = row => ['working', 'starting', 'running', 'stopping'].includes(row.status);
    const row = await read();
    if (!active(row)) return { status: 'no-active-turn' };
    const generation = row.collaborationGeneration;
    const identity = (!generation?.terminal && generation?.id) || this.currentInputId;
    const commandId = `chiso-stop-${this.session.id}-${identity || randomUUID()}`;
    try {
      await this.request('POST', `${path}/commands`, {
        id: commandId, action: 'conversation.stop', args: {},
      }, 'archive turn interruption');
    } catch (error) {
      // The command can take effect even when its response is lost.
      const latest = await read().catch(() => null);
      if (latest?.status === 'stopped' && latest.lastInterruption?.commandId === commandId)
        return { status: 'confirmed' };
      throw error;
    }
    for (let attempt = 0; attempt < 20; attempt++) {
      const latest = await read();
      if (!active(latest)) {
        return { status: latest.status === 'stopped' && latest.lastInterruption?.commandId === commandId
          ? 'confirmed' : 'unconfirmed' };
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return { status: 'unconfirmed' };
  }

  async interrupt(canInterrupt = () => true) {
    const row = this.lastRow;
    const generation = row?.collaborationGeneration;
    const inputId = this.currentInputId;
    const activeGeneration = generation?.terminal ? undefined : generation?.id;
    await this.ready;
    if (!canInterrupt()) return { status: 'not-current' };
    if (!this.session.busy || row?.status === 'stopping' ||
        (activeGeneration && this.lastRow?.collaborationGeneration?.id !== activeGeneration) ||
        (!activeGeneration && this.currentInputId !== inputId)) {
      return { status: 'accepted' };
    }
    const result = await this.request('POST', `/api/sessions/${encodeURIComponent(this.nativeId)}/commands`, {
      id: `chiso-stop-${this.session.id}-${activeGeneration || inputId || randomUUID()}`,
      action: 'conversation.stop', args: {},
    }, 'turn interruption');
    if (result.session) this.applySnapshot(result);
    return { status: 'accepted' };
  }

  inputPath(inputId) {
    return join(this.inputDir, createHash('sha256').update(inputId).digest('hex'));
  }

  acceptInput(inputId, text) {
    if (!inputId || this.emittedInputs.has(inputId)) return false;
    let metadata = { kind: 'user', source: 'unified', text };
    try {
      metadata = JSON.parse(readFileSync(this.inputPath(inputId), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const native = this.lastRow?.messages?.find(message => message.role === 'user' &&
      (message.inputId || message.id) === inputId);
    if (metadata.continuationContext) this.session.continuationAttachment = '';
    this.emittedInputs.add(inputId);
    this.emit(this.session.id, 'input.accepted', { id: `unified:input:${inputId}`, inputId, ...metadata, generationId: inputId,
      ...(Number.isFinite(native?.createdAt) ? { at: new Date(native.createdAt * 1000).toISOString() } : {}) });
    return true;
  }

  questionKey(question) {
    return 'unified:question:' + createHash('sha256')
      .update(JSON.stringify([this.nativeId, question.id, question.revision])).digest('hex');
  }

  emitQuestionEvents(questions) {
    for (const question of questions) {
      if (typeof question.id !== 'string' || !Number.isInteger(question.revision)) continue;
      const pending = question.status === 'pending';
      const itemId = this.questionKey(pending ? question : { ...question, revision: question.revision - 1 });
      const type = pending ? 'question.requested' : 'question.resolved';
      const delivery = question.status === 'answered' ? question.delivery?.status : undefined;
      const id = delivery ? `${itemId}:${type}:${delivery}` : `${itemId}:${type}`;
      if (this.emittedQuestionEvents.has(id)) continue;
      this.emittedQuestionEvents.add(id);
      if (pending) {
        this.emit(this.session.id, type, { id, itemId, raw: {
          unavailable: question.artifacts?.length ? 'Review the attached material and respond in Amplifier Unified.' : undefined,
          questions: [{
            id: 'answer', header: 'Amplifier question', question: question.prompt,
            isOther: question.allowFreeText, isSecret: false, distinguishChoice: true,
            options: (question.options || []).map(option => ({
              label: option.label, value: option.id, description: option.description || '',
            })),
          }], isBlocking: true,
        } });
      } else {
        const answerStatus = { accepted: 'Answer delivered to Amplifier', sending: 'Answer saved in Amplifier. Delivery pending.',
          rejected: 'Answer saved in Amplifier. Delivery rejected.' }[delivery] ||
          'Answer saved in Amplifier. Delivery unconfirmed.';
        const message = { answered: answerStatus, cancelled: 'Question cancelled',
          superseded: 'Question replaced' }[question.status] || 'Question closed in Amplifier';
        this.emit(this.session.id, type, { id, itemId, message });
      }
    }
  }

  approvalKey(approval) {
    return 'unified:approval:' + createHash('sha256')
      .update(JSON.stringify([this.nativeId, approval.id, approval.prompt, approval.options, approval.toolScope?.descriptor?.key])).digest('hex');
  }

  approvalChoices(approval) {
    if (approval.id.includes(':') || typeof approval.prompt !== 'string' || !approval.prompt.trim() ||
        !Array.isArray(approval.options) || !approval.options.length ||
        !approval.options.every(option => option === 'allow' || option === 'deny')) return [];
    const scope = approval.toolScope?.descriptor;
    if (approval.toolScope && (scope?.authorityLifetime !== 'request' ||
        !/^[a-f0-9]{64}$/.test(scope.key) || !scope.description)) return [];
    return [...new Set(approval.options)].map(value => ({
      value, label: value === 'allow' ? 'Allow this request' : 'Deny this request', description: '',
    }));
  }

  emitApprovalEvents(approvals) {
    for (const approval of approvals) {
      if (typeof approval.id !== 'string') continue;
      const itemId = this.approvalKey(approval);
      const pending = approval.status === 'pending';
      const type = pending ? 'question.requested' : 'question.resolved';
      const id = `${itemId}:${type}`;
      if (this.emittedQuestionEvents.has(id)) continue;
      this.emittedQuestionEvents.add(id);
      if (pending) {
        const options = this.approvalChoices(approval);
        this.emit(this.session.id, type, { id, itemId, raw: {
          unavailable: options.length ? undefined : 'Review and respond in Amplifier Unified.',
          questions: [{ id: 'decision', header: 'Permission request',
            question: [approval.prompt, approval.toolScope?.descriptor?.description].filter(Boolean).join('\n') || 'Amplifier requested permission.',
            isOther: false, isSecret: false, options }], isBlocking: true,
        } });
      } else {
        const message = { allow: 'Allowed in Amplifier', deny: 'Denied in Amplifier',
          expired: 'Permission request expired' }[approval.status] || 'Permission request closed';
        this.emit(this.session.id, type, { id, itemId, message });
      }
    }
  }

  async answerApproval(snapshot, itemId, answers, dismiss) {
    const approval = snapshot.session?.id === this.nativeId && snapshot.session.approvals?.find(
      approval => approval.status === 'pending' && this.approvalKey(approval) === itemId);
    if (!approval) throw new Error('This permission request is no longer waiting for a response');
    const decision = answers?.decision;
    if (dismiss || Object.keys(answers || {}).length !== 1 ||
        !this.approvalChoices(approval).some(choice => choice.value === decision) ||
        !Number.isInteger(snapshot.revision)) throw new Error('Review this permission request in Amplifier Unified');
    const args = { id: approval.id, decision,
      ...(approval.toolScope ? { expectedApprovalScope: approval.toolScope.descriptor.key } : {}) };
    const commandId = createHash('sha256').update(JSON.stringify([this.nativeId, args])).digest('hex');
    const receipt = await this.request('POST', `/api/sessions/${encodeURIComponent(this.nativeId)}/commands`,
      { id: `chiso-${commandId}`, action: 'approval.respond', args, expectedRevision: snapshot.revision },
      'permission response');
    if (receipt.accepted !== true) throw new Error('Unified did not confirm this permission response');
    return { status: 'accepted' };
  }

  async answerQuestion(itemId, answers, dismiss) {
    await this.ready;
    const snapshot = await this.request('GET', `/api/sessions/${encodeURIComponent(this.nativeId)}`,
      undefined, 'question read');
    if (itemId.startsWith('unified:approval:')) return this.answerApproval(snapshot, itemId, answers, dismiss);
    const question = snapshot.session?.id === this.nativeId && snapshot.session.questions?.find(
      question => question.status === 'pending' && this.questionKey(question) === itemId);
    if (!question) throw new Error('This question is no longer waiting for an answer');
    if (question.artifacts?.length) throw new Error('Review the attached material and respond in Amplifier Unified');
    const args = { sessionId: this.nativeId, id: question.id, expectedRevision: question.revision };
    if (!dismiss) {
      const { option, text } = answers || {};
      const answer = option ?? text;
      if (Object.keys(answers || {}).length !== 1 || typeof answer !== 'string' || !answer.trim())
        throw new Error('Select an offered answer or enter an answer');
      if (option !== undefined && (question.options || []).some(choice => choice.id === option)) args.optionId = option;
      else if (text !== undefined && question.allowFreeText) args.text = text;
      else throw new Error('Select an offered answer');
    }
    const action = dismiss ? 'question.cancel' : 'question.answer';
    const commandId = createHash('sha256').update(JSON.stringify([action, args])).digest('hex');
    const receipt = await this.request('POST', '/api/actions', { id: `chiso-${commandId}`, action, args },
      'question response');
    if (receipt.accepted !== true || receipt.result?.id !== question.id ||
        receipt.result.status !== (dismiss ? 'cancelled' : 'answered'))
      throw new Error('Unified did not confirm this question response');
    return { status: 'accepted' };
  }

  applySnapshot(frame) {
    if (frame.protocolVersion !== 1) {
      this.emit(this.session.id, 'error', { id: `unified:protocol-error:${this.nativeId}`,
        message: 'Unified session protocol changed; update the Unified adapter' });
      this.controller?.abort();
      return;
    }
    const row = frame.session;
    if (!row || row.id !== this.nativeId || this.closed) return;
    if (Number.isInteger(frame.revision)) {
      if (frame.revision < this.lastRevision) return;
      this.lastRevision = frame.revision;
    }
    this.lastRow = row;
    const messages = this.projectMessages(row);
    const toolsAfterMessages = this.toolsAfterMessages(row, messages);
    let replyCommitted = !this.currentInputId;
    for (const message of messages) {
      if (message.role === 'user') {
        const inputId = message.inputId || message.id;
        if (this.acceptInput(inputId, message.text ?? '')) this.currentInputId = inputId;
      } else if (message.role === 'assistant' && message.text) {
        if (message.inputId === this.currentInputId) replyCommitted = true;
        this.emitAssistant(message.streamId || message.id, message.text, message);
      } else if (message.role === 'assistant' && message.inputId === this.currentInputId) {
        replyCommitted = true;
      }
      for (const tool of toolsAfterMessages.get(message.id) || []) this.emitTool(tool);
    }
    if (row.streaming && row.streamingId) this.emitAssistant(row.streamingId, row.streaming, {
      inputId: row.collaborationGeneration?.inputIds?.[0],
    });
    for (const [alias, reply] of this.messageAliases) {
      if (this.emittedAliases.has(alias)) continue;
      this.emittedAliases.add(alias);
      this.emit(this.session.id, 'assistant.reconciled', { id: `unified:alias:${alias}`,
        itemId: `unified:${reply.streamId || reply.id}`, raw: { aliases: [`unified:${alias}`] } });
    }
    this.emitQuestionEvents(row.questions || []);
    this.emitApprovalEvents(row.approvals || []);
    const working = ['working', 'starting', 'running', 'stopping'].includes(row.status);
    const observedGeneration = row.collaborationGeneration;
    const generation = working && observedGeneration?.terminal ? undefined : observedGeneration;
    const inputIds = generation?.inputIds?.length ? generation.inputIds
      : this.currentInputId ? [this.currentInputId] : [];
    const turnId = generation?.id || this.currentInputId;
    const eventTurnId = this.currentInputId || turnId;
    const turn = row.execution?.turns?.findLast(item => inputIds.includes(item.inputId || item.id));
    const completed = generation?.completed === true || turn?.phase === 'completed';
    const terminal = !working && (generation?.terminal || replyCommitted || completed ||
      ['stopped', 'error', 'interrupted'].includes(row.status));
    const usageInputId = inputIds[0];
    if (working && !this.session.busy) {
      this.session.busy = true;
      this.emit(this.session.id, 'turn.started', { id: `unified:turn:${eventTurnId}:started`,
        generationId: usageInputId, inputIds });
    }
    this.emitUsage(row, usageInputId, terminal);
    if (row.status === 'error') {
      this.session.busy = false;
      const error = row.error || row.activity?.label || 'Unified reported a failed turn';
      let message = error;
      if (this.mcp && !this.mcp.listening) {
        message = 'Unified could not reach the scoped Chiso tool listener. Let active work finish, then send a new message to reconnect Chiso tools. Your saved input was not replayed.';
      } else if (this.mcp && error.includes('The selected bundle did not install the requested ephemeral MCP servers.')) {
        message = 'The selected Amplifier bundle did not load Chiso session tools. Choose a Unified bundle with amplifier-module-tool-mcp and ephemeral HTTP MCP support.';
      } else if (this.mcp && !this.mcp.discovered && error.startsWith('The conversation worker could not start.')) {
        message += ' Unified did not discover the Chiso session tools. Check the Unified startup diagnostic and confirm the bundle loads amplifier-module-tool-mcp with ephemeral HTTP MCP support and the worker shares Chiso’s network namespace.';
      }
      this.emit(this.session.id, 'error', { id: `unified:error:${eventTurnId || this.nativeId}`, inputIds, message });
      return;
    }
    // A reconnect can begin with the terminal snapshot and no local busy flag.
    if (!turnId || this.lastTerminalId === turnId || !terminal ||
        (!generation?.terminal && !this.session.busy)) return;
    this.session.busy = false;
    this.lastTerminalId = turnId;
    if (row.status === 'interrupted' && !completed) {
      this.emit(this.session.id, 'session.uncertain', { id: `unified:turn:${eventTurnId}:interrupted`, inputIds,
        message: 'Unified lost the active turn. Its saved inputs were not replayed.' });
      return;
    }
    const stopped = !completed && row.status === 'stopped';
    const stopPrefix = `chiso-stop-${this.session.id}-`;
    const stopCommand = row.lastInterruption?.commandId;
    const stoppedByUser = [turnId, ...inputIds].some(identity => stopCommand === stopPrefix + identity);
    this.emit(this.session.id, stopped ? 'turn.cancelled' : 'turn.completed', {
      id: `unified:turn:${eventTurnId}:${stopped ? 'cancelled' : 'completed'}`,
      generationId: usageInputId, inputIds,
      ...(stopped ? { cancelReason: stoppedByUser ? 'user' : 'agent' } : {}) });
  }

  emitUsage(row, inputId, terminal) {
    if (!inputId) return;
    const calls = new Map();
    for (const call of row.execution?.nodes || []) {
      if (call.id && call.kind === 'llm' && call.rootSessionId === this.nativeId &&
          call.turnId === inputId && !['background', 'voice'].includes(call.lifecycle)) calls.set(call.id, call);
    }
    const count = value => Number.isSafeInteger(value) && value >= 0;
    const receipts = [...calls.values()].filter(call => call.provider && call.model && call.usage);
    const observed = receipts.filter(call => count(call.usage.inputTokens) && count(call.usage.outputTokens));
    if (!receipts.length && !terminal) return;
    const raw = {
      unavailable: !observed.length,
      partial: !terminal || observed.length < calls.size,
      costSource: 'unavailable',
      costUnavailableReason: 'Unified did not report a USD cost for every attributed model call.',
    };
    if (observed.length) {
      for (const [source, target] of Object.entries({
        outputTokens: 'outputTokens', cacheReadTokens: 'cachedInputTokens',
        cacheWriteTokens: 'cacheWriteInputTokens', reasoningTokens: 'reasoningOutputTokens',
      })) {
        const values = observed.map(call => call.usage[source]);
        if (values.every(count)) raw[target] = values.reduce((total, value) => total + value, 0);
      }
      // Unified Core input includes cache reads and excludes cache writes.
      raw.inputTokens = observed.reduce((total, { usage }) => total +
        (count(usage.grossInputTokens) ? usage.grossInputTokens : usage.inputTokens + (usage.cacheWriteTokens ?? 0)), 0);
      raw.totalTokens = raw.inputTokens + raw.outputTokens;
      raw.tokenSource = 'reported';
    }
    raw.attribution = [...new Set(receipts.map(call => `${call.provider} / ${call.model}`))];
    if (receipts.length && receipts.length === calls.size && receipts.every(({ usage }) =>
      ['estimated', 'reported'].includes(usage.costType) && Number.isFinite(usage.costUsd) && usage.costUsd >= 0)) {
      raw.costSource = receipts.some(call => call.usage.costType === 'estimated') ? 'estimated' : 'reported';
      const field = raw.costSource === 'estimated' ? 'estimatedCostUsd' : 'reportedCostUsd';
      raw[field] = receipts.reduce((total, call) => total + call.usage.costUsd, 0);
      raw.pricingSources = [...new Set(receipts.map(call => call.usage.costSource || 'Unified execution node usage'))];
      raw.billingContext = 'USD cost attributed by the Unified provider adapter.';
      delete raw.costUnavailableReason;
    } else {
      raw.nativeCostUnavailableReasons = [...new Set(receipts.map(call => call.usage.costUnavailableReason).filter(Boolean))];
    }
    const fingerprint = JSON.stringify([inputId, raw]);
    if (fingerprint === this.usageSnapshot) return;
    this.usageSnapshot = fingerprint;
    this.emit(this.session.id, 'usage.observed', { kind: 'turn-total', generationId: inputId,
      inputIds: [inputId], raw });
  }

  // These are native identity receipts, not text matches. In particular, the
  // native final can have a trailing newline absent from the streamed reply.
  // Work on a display copy: Unified's authored history stays untouched.
  projectMessages(row) {
    const messages = (row.messages || []).map(message => ({ ...message }));
    const aliases = new Map();
    for (const event of row.generations || []) {
      const terminal = event.nativeTerminal;
      const refs = event.finalMessageRefs;
      if (event.event !== 'generation.finished' || terminal?.rootSessionId !== this.nativeId ||
          terminal.generationId !== event.generation_id || refs?.generationId !== event.generation_id ||
          refs.sequences?.length !== 1 || !terminal.messageId) continue;
      const matches = messages.filter(message => message.role === 'assistant' && message.source === 'amplifier' &&
        message.generationId === event.generation_id && message.runtimeMessage?.sequence === refs.sequences[0]);
      if (matches.length !== 1) continue;
      const reply = matches[0];
      aliases.set(terminal.messageId, reply);
      reply.nativeIndex ??= terminal.nativeIndex;
    }
    this.messageAliases = aliases;
    const generations = new Map((row.generations || []).filter(event => event.event === 'generation.started')
      .map(event => [event.generation_id, event.initial_input_id]));
    const anchors = new Map((row.collaborationMessageAnchors || []).map(anchor => [anchor.messageId, anchor.generationId]));
    let inputId;
    return messages.filter(message => message.source !== 'native' || !aliases.has(message.id)).map(message => {
      if (message.role === 'user') inputId = message.inputId || message.id;
      const generation = message.generationId || message.steering?.generationId ||
        message.inputStatus?.generationId || anchors.get(message.id);
      return { ...message, inputId: message.inputId || generations.get(generation) || inputId,
        displayGeneration: generations.get(generation) || message.inputId || inputId };
    });
  }

  toolsAfterMessages(row, messages) {
    const users = new Map(messages.filter(message => message.role === 'user').map(message => [message.id, message]));
    const turns = new Map((row.execution?.turns || []).map(turn => [turn.id, turn]));
    const rootSessions = new Set([row.id, row.runtimeSessionId || row.id]);
    const tools = new Map();
    for (const node of row.execution?.nodes || []) {
      // Descendant tools belong to their own native sessions.
      if (node.kind !== 'tool' || !node.toolCallId || !rootSessions.has(node.sessionId)) continue;
      const turn = turns.get(node.turnId);
      const anchor = users.get(turn?.anchorMessageId);
      if (!anchor) continue;
      const inputId = anchor.displayGeneration;
      // A native turn spans its human steers. Search all its reply segments,
      // including segments attributed to a later input in that same turn.
      const preceding = messages.filter(message => message.role === 'assistant' && message.text &&
        message.displayGeneration === inputId && message.timestampKnown !== false &&
        message.createdAt <= node.startedAt).sort((a, b) => a.createdAt - b.createdAt).at(-1);
      const messageId = preceding?.id || anchor.id;
      const itemId = preceding ? `unified:${preceding.streamId || preceding.id}` : undefined;
      if (!tools.has(messageId)) tools.set(messageId, []);
      tools.get(messageId).push({ inputId, itemId, node });
    }
    for (const nodes of tools.values()) nodes.sort((a, b) => a.node.startedAt - b.node.startedAt);
    return tools;
  }

  emitTool({ inputId, itemId, node }) {
    const toolId = 'unified:tool:' + createHash('sha256')
      .update(JSON.stringify([this.nativeId, inputId, node.toolCallId])).digest('hex');
    const name = node.tool || node.label || 'Tool';
    const outcomes = { completed: false, error: true, interrupted: true, cancelled: true };
    const emit = (type, details) => {
      const id = `${toolId}:${type}`;
      if (this.emittedToolEvents.has(id)) return;
      this.emittedToolEvents.add(id);
      this.emit(this.session.id, `tool.${type}`, { id, toolId, inputId, itemId, name,
        ...(Number.isFinite(node.startedAt) ? { at: new Date(node.startedAt * 1000).toISOString() } : {}), ...details });
    };
    // Use the host's bounded, redacted projection. Full inspection data is
    // governed separately by Unified and does not belong in the journal.
    emit('started', { raw: node.inputSummary || node.inputPreview });
    if (Object.hasOwn(outcomes, node.phase)) {
      emit('completed', { failed: outcomes[node.phase], raw: node.outcomeSummary });
    }
  }

  emitAssistant(identity, text, message) {
    if (!identity || !text) return;
    if (this.emittedText.get(identity) === text) return;
    this.emittedText.set(identity, text);
    // Full snapshots may repeat after reconnect. Go appends only the suffix it
    // has not journaled, keyed by this stable item ID.
    this.emit(this.session.id, 'assistant.delta', { itemId: `unified:${identity}`,
      text, cumulative: true, inputId: message?.inputId, generationId: message?.displayGeneration || message?.inputId,
      ...(message?.timestampKnown !== false && Number.isFinite(message?.createdAt)
        ? { at: new Date(message.createdAt * 1000).toISOString() } : {}) });
  }

  async openEventStream() {
    const controller = new AbortController();
    this.controller = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
      response = await fetch(this.connection.base +
        `/api/sessions/${encodeURIComponent(this.nativeId)}/events`, {
        dispatcher: this.dispatcher,
        redirect: 'manual',
        signal: controller.signal,
        headers: { Authorization: `Bearer ${this.connection.token}`,
          'X-Amplifier-Client': this.clientId },
      });
    } catch {
      if (this.controller === controller) this.controller = null;
      throw stageError('event stream', 0);
    } finally { clearTimeout(timeout); }
    if (!response.ok || !response.body) {
      if (this.controller === controller) this.controller = null;
      throw response.ok
        ? new Error('Unified event stream has no body. Check the Unified host version in AI settings.')
        : stageError('event stream', response.status);
    }
    return { response, controller };
  }

  async follow(initialStream) {
    let delay = 250;
    let stream = initialStream;
    while (!this.closed) {
      let controller = stream?.controller;
      try {
        stream ||= await this.openEventStream();
        controller = stream.controller;
        delay = 250;
        const reader = stream.response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary;
          while ((boundary = buffer.indexOf('\n\n')) >= 0) {
            const packet = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const lines = packet.split('\n');
            if (!lines.some(line => line === 'event: snapshot')) continue;
            const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
            if (!data) continue;
            let snapshot;
            try { snapshot = JSON.parse(data); }
            catch { throw new Error('Unified event stream sent an invalid snapshot. Check the Unified host version in AI settings.'); }
            if (snapshot.deleted) return;
            this.applySnapshot(snapshot);
          }
        }
      } catch (error) {
        if (this.closed || controller?.signal.aborted) return;
        this.emit(this.session.id, 'error', { id: `unified:stream:${this.nativeId}`,
          message: error instanceof Error && error.message.startsWith('Unified ')
            ? error.message : stageError('event stream', 0).message });
        if (error.status && error.status >= 400 && error.status < 500) return;
      } finally {
        if (this.controller === controller) this.controller = null;
        stream = null;
      }
      if (this.closed) return;
      await new Promise(resolve => setTimeout(resolve, delay));
      delay = Math.min(5000, delay * 2);
    }
  }

  async close() {
    this.closed = true;
    this.controller?.abort();
    await this.ready.catch(() => {});
    await this.followPromise?.catch(() => {});
    await this.mcpReconnect?.catch(() => {});
    await this.mcp?.close();
    await this.dispatcher?.close();
    // Closing a Chiso view never stops Unified execution.
  }
}
