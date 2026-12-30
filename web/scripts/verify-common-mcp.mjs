// Requires a real native Codex, browser and sessiond. Model inference and user
// MCP endpoints are owned fixtures; harness transport/serialization is real.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { withSharedContext } from './browser/client.mjs';
import { startCommonMcpHttp } from './common-mcp-fixture.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = process.env.CHISO_COMMON_MCP_VERIFY_DIR;
const binary = process.env.CHISO_COMMON_MCP_VERIFY_BINARY;
const native = process.env.CHISO_COMMON_MCP_VERIFY_CODEX;
assert.ok([artifacts, binary, native].every(value => value?.startsWith('/')));
assert.ok(!binary.startsWith(join(process.env.HOME, '.local/bin/')), 'Use a disposable build');
await mkdir(artifacts, { recursive: true });
const fixture = await mkdtemp(join(artifacts, 'fixture-'));
const fixtureHome = join(fixture, 'home'), codeRoot = join(fixture, 'codex'), project = join(fixture, 'project');
await Promise.all([fixtureHome, codeRoot, project].map(path => mkdir(path, { recursive: true })));
const profile = 'common-mcp-' + process.pid, runtime = join(tmpdir(), 'chiso-' + profile);
const httpRecords = [], modelRequests = [], stdioRecords = join(fixture, 'stdio.jsonl');
const httpMcp = await startCommonMcpHttp(httpRecords);
let turn = 0, claudeTurn = 0;
const claudeRequests = [];
const provider = createServer(async (req, res) => {
  let data = ''; for await (const chunk of req) data += chunk;
  const pathname = new URL(req.url, 'http://owned.invalid').pathname;
  if (pathname === '/v1/messages/count_tokens') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ input_tokens: 100 })); return; }
  if (pathname === '/v1/messages') {
    const body = JSON.parse(data), serialized = JSON.stringify(body), step = body.tools?.length ? ++claudeTurn : 0;
    claudeRequests.push({ tools: body.tools?.map(tool => tool.name), hasStdioResult: serialized.includes('COMMON_MCP_STDIO_OK'), hasHttpResult: serialized.includes('COMMON_MCP_HTTP_OK') });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type, value) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    send('message_start', { message: { id: 'msg_owned_' + step, type: 'message', role: 'assistant', content: [], model: body.model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 0 } } });
    const tool = step === 1 ? 'ToolSearch' : step === 2 ? 'mcp__local_echo__verify_marker' : step === 3 ? 'mcp__http_echo__verify_marker' : undefined;
    const toolInput = step === 1 ? { query: 'select:mcp__local_echo__verify_marker,mcp__http_echo__verify_marker', max_results: 2 } : {};
    send('content_block_start', { index: 0, content_block: tool ? { type: 'tool_use', id: 'claude_tool_' + step, name: tool, input: {} } : { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(toolInput) } : { type: 'text_delta', text: 'CLAUDE_COMMON_MCP_CONFIRMED' } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
    send('message_stop', {}); res.end(); return;
  }
  if (!req.url.endsWith('/responses')) {
    if (req.url.endsWith('/accounts/check')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ accounts: [{ id: String(req.headers['chatgpt-account-id'] || 'owned-common-mcp'), workspace_backend_origin: providerUrl, account_routing_override: 'NO_CONSTRAINT' }] }));
    } else res.writeHead(404).end();
    return;
  }
  const body = JSON.parse(data), serialized = JSON.stringify(body);
  await writeFile(join(fixture, 'model-request-' + turn + '.json'), JSON.stringify(body, null, 2));
  const names = [...serialized.matchAll(/mcp__[a-zA-Z0-9_]+/g)].map(value => value[0]);
  modelRequests.push({ tools: [...new Set(names)], inputHasStdioResult: serialized.includes('COMMON_MCP_STDIO_OK'), inputHasHttpResult: serialized.includes('COMMON_MCP_HTTP_OK'), builtinResult: body.input?.find(item => item.type === 'function_call_output' && item.call_id === 'call_3')?.output });
  const id = ++turn;
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  let sequence = 0;
  const send = (type, value) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...value })}\n\n`);
  const envelope = { id: 'resp_common_' + id, object: 'response', created_at: Math.floor(Date.now()/1000), model: 'gpt-6.2-sol', status: 'in_progress', output: [] };
  send('response.created', { response: envelope });
  const namespace = id === 1 ? 'mcp__local_echo' : id === 2 ? 'mcp__http_echo' : id === 3 ? 'mcp__chiso' : undefined;
  const tool = namespace && (id === 3 ? 'list_workspaces' : 'verify_marker');
  const namespaced = body.tools?.some(item => item.type === 'namespace' && item.name === namespace);
  const item = tool ? { id: 'fc_' + id, type: 'function_call', call_id: 'call_' + id, name: namespaced ? tool : namespace + '__' + tool, ...(namespaced ? { namespace } : {}), arguments: '{}', status: 'completed' }
    : { id: 'msg_' + id, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'COMMON_MCP_BROWSER_CONFIRMED', annotations: [] }] };
  send('response.output_item.added', { output_index: 0, item: tool ? { ...item, arguments: '', status: 'in_progress' } : { ...item, content: [], status: 'in_progress' } });
  if (tool) {
    send('response.function_call_arguments.delta', { item_id: item.id, output_index: 0, delta: '{}' });
    send('response.function_call_arguments.done', { item_id: item.id, output_index: 0, arguments: '{}' });
  } else {
    send('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
    send('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: item.content[0].text });
    send('response.output_text.done', { item_id: item.id, output_index: 0, content_index: 0, text: item.content[0].text });
  }
  send('response.output_item.done', { output_index: 0, item });
  send('response.completed', { response: { ...envelope, status: 'completed', output: [item], usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 } } });
  res.end();
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const providerUrl = 'http://127.0.0.1:' + provider.address().port;
const catalog = join(fixture, 'models.json');
await writeFile(catalog, JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', display_name: 'Owned verification model', description: 'Owned common MCP verification', base_instructions: 'Use the requested MCP tools.', default_reasoning_level: 'low', supported_reasoning_levels: [{ effort: 'low', description: 'Verification' }], shell_type: 'shell_command', visibility: 'list', supported_in_api: true, priority: 1, support_verbosity: true, default_verbosity: 'low', apply_patch_tool_type: 'freeform', truncation_policy: { mode: 'tokens', limit: 10000 }, experimental_supported_tools: [], input_modalities: ['text'], context_window: 500000 }] }));
await writeFile(join(codeRoot, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'owned-common-mcp-api-key', tokens: null, last_refresh: null }), { mode: 0o600 });
await writeFile(join(codeRoot, 'config.toml'), `chatgpt_base_url = "${providerUrl}/backend-api"\nmodel_catalog_json = ${JSON.stringify(catalog)}\nmodel = "gpt-6.2-sol"\nmodel_provider = "fixture"\ncli_auth_credentials_store = "file"\n[model_providers.fixture]\nname = "Owned MCP verification"\nbase_url = "${providerUrl}/v1"\nwire_api = "responses"\nrequires_openai_auth = true\n`);
const configPath = join(runtime, 'config/chiso/mcp.json');
await mkdir(dirname(configPath), { recursive: true });
const definition = { mcpServers: {
  local_echo: { type: 'stdio', command: process.execPath, args: [join(root, 'web/scripts/common-mcp-fixture.mjs'), stdioRecords], env: { COMMON_MCP_FIXTURE_VALUE: 'configured', COMMON_MCP_RECORD_CONTEXT: 'codex', COMMON_MCP_EXPECTED_CWD: project } },
  http_echo: { type: 'http', url: httpMcp.url, headers: { Authorization: 'Bearer owned-common-mcp-token' } },
  broken: { type: 'stdio', command: '/nonexistent/owned-mcp-executable' },
  broken_response: { type: 'stdio', command: process.execPath, args: [join(root, 'web/scripts/common-mcp-fixture.mjs'), stdioRecords], env: { COMMON_MCP_MALFORMED_LIST: '1' } },
  disabled: { type: 'stdio', command: '/nonexistent/disabled-must-not-start', enabled: false },
  chiso: { type: 'stdio', command: '/nonexistent/reserved-must-not-start' },
  remote: { type: 'stdio', command: '/nonexistent/reserved-must-not-start' },
  microsoft_personal: { type: 'stdio', command: '/nonexistent/reserved-must-not-start' },
  muxterm_session: { type: 'stdio', command: '/nonexistent/reserved-must-not-start' },
  GITHUB: { type: 'stdio', command: '/nonexistent/reserved-must-not-start' },
  invalid_env: { type: 'stdio', command: process.execPath, env: { CHISO_CHAT_ORIGIN_FILE: 'must-not-pass' } },
  invalid_url: { type: 'http', url: 'file:///must-not-load' },
} };
for (const name of ['disabled', 'chiso', 'remote', 'microsoft_personal', 'muxterm_session', 'GITHUB']) {
  definition.mcpServers[name] = { ...definition.mcpServers.local_echo, ...(name === 'disabled' ? { enabled: false } : {}) };
}
await writeFile(configPath, JSON.stringify(definition), { mode: 0o600 });
const env = Object.fromEntries(['PATH', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TERM', 'SHELL'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
Object.assign(env, { HOME: fixtureHome, CODEX_HOME: codeRoot, CHISO_CODEX_COMMAND: native,
  CHISO_DEV_CACHE_HOME: join(fixture, 'cache'),
  ANTHROPIC_API_KEY: 'owned-anthropic-api-key', ANTHROPIC_BASE_URL: providerUrl, CHISO_CLAUDE_COMMAND: process.env.CHISO_COMMON_MCP_VERIFY_CLAUDE || join(process.env.HOME, '.local/bin/claude'),
  CHISO_CHAT_SESSION_ID: 'owned-internal-session-marker', MUXTERM_CHAT_SESSION_ID: 'owned-internal-legacy-marker' });
const air = join(fixture, 'air');
await writeFile(air, '#!/bin/sh\nexec ' + "'" + binary.replaceAll("'", "'\\''") + "'" + ' serve --addr 127.0.0.1:8313 --no-auth\n', { mode: 0o700 });
let stack, log = '', passed = false;
const until = async (label, inspect, timeout = 60000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const result = await inspect(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 250)); }
  throw new Error('Timed out: ' + label);
};
try {
  assert.equal(await fetch('http://127.0.0.1:8313', { signal: AbortSignal.timeout(1000) }).then(() => true).catch(() => false), false, 'Verification port occupied');
  stack = spawn('make', ['-o', 'web-public', '-o', 'sdk-chat-deps', 'dev-local', 'AIR=' + air, 'DEV_LOCAL_NAME=' + profile], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  stack.stdout.on('data', chunk => { log += chunk; }); stack.stderr.on('data', chunk => { log += chunk; });
  await until('dev-local readiness', async () => { if (stack.exitCode !== null) throw new Error('Owned dev-local exited'); return fetch('http://127.0.0.1:8313/api/health').then(result => result.ok).catch(() => false); });
  await withSharedContext({ owner: profile, contextOptions: { viewport: { width: 1280, height: 900 } } }, async ({ context }) => {
    const page = await context.newPage(); page.setDefaultTimeout(45000);
    await page.goto('http://127.0.0.1:8313');
    await page.getByRole('button', { name: 'Skip for now', exact: true }).click();
    await page.getByRole('region', { name: 'AI setup', exact: true }).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await page.getByRole('textbox', { name: 'Terminal input' }).waitFor();
    const terminal = page.getByRole('textbox', { name: 'Terminal input' });
    await terminal.fill('printf "REAL_SESSIOND_COMMON_MCP_OK\\n"'); await terminal.press('Enter');
    await until('real shell output', async () => (await page.locator('.xterm-screen').innerText()).includes('REAL_SESSIOND_COMMON_MCP_OK'));
    const api = (path, body) => page.evaluate(async ({ path, body }) => {
      const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Chiso-Connection-Request': '1' }, body: JSON.stringify(body) });
      const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: response.status, data };
    }, { path, body });
    await until('native Codex catalog readiness', async () => (await api('/api/sdk-chat-catalog?harness=codex')).status === 200);
    const installs = await readdir(join(fixture, 'cache/chiso/sdk-chat'), { withFileTypes: true });
    const embedded = installs.filter(entry => entry.isDirectory() && /^[a-f0-9]{16}$/.test(entry.name));
    assert.equal(embedded.length, 1);
    for (const name of ['user-mcp.mjs', 'user-mcp-bridge.mjs', 'unified-stream.mjs', 'unified-mcp.mjs']) {
      const saved = await readFile(join(fixture, 'cache/chiso/sdk-chat', embedded[0].name, name));
      assert.ok(saved.equals(await readFile(join(root, 'sdk-chat', name))), 'Embedded module differs from verified source: ' + name);
    }
    const create = async (prompt, harness = 'codex') => {
      const result = await api('/api/sdk-chats', { creationId: crypto.randomUUID().replaceAll('-', ''), harness, provider: harness === 'claude' ? 'anthropic' : 'openai', model: harness === 'claude' ? '' : 'gpt-6.2-sol', effort: 'low', projectPath: project, memoryExcluded: true, prompt });
      assert.equal(result.status, 201, JSON.stringify(result));
      await until('chat completion', async () => { const chat = await api('/api/sdk-chats/' + result.data.id); return chat.status === 200 && chat.data.state === 'ready'; });
      return result.data.id;
    };
    const id = await create('Call local_echo verify_marker, then http_echo verify_marker.');
    assert.ok(modelRequests.some(value => value.inputHasStdioResult), 'Native Codex must receive the stdio result');
    assert.ok(modelRequests.some(value => value.inputHasHttpResult), 'Native Codex must receive the HTTP result');
    assert.ok(modelRequests.some(value => value.builtinResult && !value.builtinResult.includes('unsupported call') && JSON.stringify(value.builtinResult).includes('workspace')), 'Built-in Chiso tools must remain usable');
    const exposed = modelRequests[0].tools;
    for (const absent of ['mcp__disabled', 'mcp__GITHUB', 'mcp__remote', 'mcp__microsoft_personal', 'mcp__muxterm_session', 'mcp__invalid_env', 'mcp__invalid_url', 'mcp__broken', 'mcp__broken_response']) assert.ok(!exposed.includes(absent), absent + ' must not expose tools');
    assert.ok(httpRecords.some(value => value.event === 'tools/call' && value.headerVerified));
    const records = (await readFile(stdioRecords, 'utf8')).trim().split('\n').map(value => JSON.parse(value));
    assert.ok(records.some(value => value.event === 'tools/call' && value.valid && value.internalEnvCount === 0));
    await page.goto('http://127.0.0.1:8313/#chat=' + id);
    await page.getByText('COMMON_MCP_BROWSER_CONFIRMED', { exact: true }).first().waitFor();
    await page.screenshot({ path: join(artifacts, 'common-mcp-native-chat.png') });
    // Each probe runs the production adapter against its real SDK/CLI while
    // this browser and sessiond case remains live.
    const probes = [];
    const originDir = join(runtime, 'data/chiso/sdk-chat/origin');
    const origins = await readdir(originDir);
    assert.ok(origins.length);
    const sourceOrigin = join(originDir, origins.find(name => name.includes(id)) || origins[0]);
    // Retain this owned fixture capability for direct adapter probes. Native
    // registry refresh can retire the sidecar's original locator mid-case.
    const originFile = join(fixture, 'probe-origin.token');
    await writeFile(originFile, await readFile(sourceOrigin), { mode: 0o600 });
    const stateDir = join(runtime, 'data/chiso');
    await writeFile(join(stateDir, 'antigravity-auth-mode'), 'api-key');
    for (const harness of ['pi', 'deepseek', 'copilot', 'opencode', 'antigravity', ...(process.env.CHISO_COMMON_MCP_VERIFY_UNIFIED_PYTHON ? ['unified'] : [])]) {
      definition.mcpServers.local_echo.env.COMMON_MCP_RECORD_CONTEXT = harness;
      await writeFile(configPath, JSON.stringify(definition));
      const output = join(artifacts, harness + '.json');
      const child = spawn(process.execPath, [join(root, 'web/scripts/common-mcp-harness-probe.mjs'), harness, project, output], {
        cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env,
          COMMON_MCP_LIVE_BROWSER: '1', CHISO_COMMON_MCP_VERIFY_UNIFIED_PYTHON: process.env.CHISO_COMMON_MCP_VERIFY_UNIFIED_PYTHON,
          CHISO_COMMON_MCP_VERIFY_UNIFIED_MCP_MODULE: process.env.CHISO_COMMON_MCP_VERIFY_UNIFIED_MCP_MODULE,
          COMMON_MCP_ORIGIN_FILE: originFile, CHISO_CHAT_MCP_BIN: binary, GEMINI_API_KEY: 'owned-gemini-api-key', CHISO_INSTANCE_XDG_CONFIG_HOME: join(runtime, 'config'),
          CHISO_INSTANCE_XDG_DATA_HOME: join(runtime, 'data'), CHISO_INSTANCE_XDG_RUNTIME_DIR: runtime,
          CHISO_ACP_OPENCODE_COMMAND: process.env.CHISO_COMMON_MCP_VERIFY_OPENCODE || join(process.env.HOME, '.opencode/bin/opencode'),
          CHISO_ACP_ANTIGRAVITY_COMMAND: process.env.CHISO_COMMON_MCP_VERIFY_AGY || join(process.env.HOME, '.local/bin/agy'),
        } });
      let probeLog = ''; child.stdout.on('data', chunk => { probeLog += chunk; }); child.stderr.on('data', chunk => { probeLog += chunk; });
      const timeout = setTimeout(() => { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }, 30000);
      const completed = setInterval(() => { void readFile(output, 'utf8').then(() => { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }).catch(() => {}); }, 1000);
      await new Promise(resolve => child.once('exit', resolve)); clearTimeout(timeout); clearInterval(completed);
      try { process.kill(-child.pid, 'SIGTERM'); } catch {}
      await writeFile(join(artifacts, harness + '.log'), probeLog);
      probes.push(await readFile(output, 'utf8').then(JSON.parse).catch(() => ({ result: 'failed', harness, message: 'Probe timed out' })));
      console.log('Harness probe: ' + harness + ' ' + probes.at(-1).result);
    }
    await writeFile(join(artifacts, 'harnesses.json'), JSON.stringify(probes, null, 2));
    definition.mcpServers.local_echo.env.COMMON_MCP_RECORD_CONTEXT = 'claude';
    await writeFile(configPath, JSON.stringify(definition));
    await create('Call local_echo verify_marker, then http_echo verify_marker.', 'claude');
    assert.ok(claudeRequests.some(value => value.hasStdioResult));
    assert.ok(claudeRequests.some(value => value.hasHttpResult));
    // Changes apply to new chats without touching the dev stack.
    definition.mcpServers.local_echo.enabled = false;
    await writeFile(configPath, JSON.stringify(definition));
    let before = modelRequests.length;
    await create('Reply with the verification marker.');
    assert.ok(!modelRequests[before].tools.includes('mcp__local_echo'));
    assert.ok(modelRequests[before].tools.includes('mcp__http_echo'));
    definition.mcpServers.local_echo.enabled = true;
    await writeFile(configPath, JSON.stringify(definition));
    before = modelRequests.length;
    await create('Reply with the verification marker.');
    assert.ok(modelRequests[before].tools.includes('mcp__local_echo'));
    // Saving a malformed file must leave Chiso's connector usable in a new chat.
    await writeFile(configPath, '{ invalid JSON');
    const malformed = await create('Reply with the verification marker.');
    const history = await api('/api/sdk-chats/' + malformed + '/history');
    assert.ok(JSON.stringify(history.data).includes('COMMON_MCP_BROWSER_CONFIRMED'));
    // An absent file also leaves the built-in connector available.
    await rm(configPath);
    before = modelRequests.length;
    await create('Reply with the verification marker.');
    assert.deepEqual(modelRequests[before].tools, ['mcp__chiso']);
    assert.ok(probes.every(value => value.result === 'passed'), JSON.stringify(probes.filter(value => value.result !== 'passed')));
    passed = true;
    await writeFile(join(artifacts, 'verification.json'), JSON.stringify({ result: 'passed', nativeHarness: 'codex', realBrowser: true, realSessiond: true, stdio: (await readFile(stdioRecords, 'utf8')).trim().split('\n').map(JSON.parse), harnesses: probes, claudeRequests, http: httpRecords, modelRequests, malformedConfigChatSucceeded: true, absentConfigChatSucceeded: true, liveEnableDisable: true, embeddedSidecar: true }, null, 2));
  });
  console.log('PASS: real browser/sessiond/native Codex; stdio + authenticated HTTP calls; env isolation; broken server and malformed config startup');
} finally {
  await writeFile(join(artifacts, 'server.log'), log);
  await writeFile(join(artifacts, 'claude-observations.json'), JSON.stringify(claudeRequests, null, 2));
  await writeFile(join(artifacts, 'model-observations.json'), JSON.stringify(modelRequests, null, 2));
  if (stack?.exitCode === null) { process.kill(-stack.pid, 'SIGTERM'); await Promise.race([new Promise(resolve => stack.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 5000))]); }
  // Select only this exact supported Make profile, never an installed daemon.
  if (process.platform === 'linux') for (const pid of await readdir('/proc')) if (/^\d+$/.test(pid)) try {
    const vars = (await readFile('/proc/' + pid + '/environ')).toString().split('\0');
    if (vars.includes('XDG_RUNTIME_DIR=' + runtime) || vars.includes('CHISO_INSTANCE_XDG_RUNTIME_DIR=' + runtime)) process.kill(Number(pid), 'SIGTERM');
  } catch {}
  await httpMcp.close(); provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve));
  if (passed) await rm(runtime, { recursive: true, force: true });
}
