// Invoked only from the live browser/sessiond verification case. These are the
// actual harness SDKs and installed ACP agents, with no inference requests.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const [harness, cwd, output] = process.argv.slice(2);
assert.equal(process.env.COMMON_MCP_LIVE_BROWSER, '1');
const session = { id: randomUUID().replaceAll('-', ''), harness, cwd, sourceFolders: [], originFile: process.env.COMMON_MCP_ORIGIN_FILE, model: '', effort: '' };
const until = async inspect => {
  const end = Date.now() + 20000;
  while (Date.now() < end) { const result = await inspect(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error('MCP tools did not become available');
};
let adapter, shutdown, result;
try {
  if (harness === 'unified') {
    const { WebSocketServer } = await import('../../sdk-chat/node_modules/ws/wrapper.mjs');
    const { Client } = await import('../../sdk-chat/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js');
    const { StreamableHTTPClientTransport } = await import('../../sdk-chat/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js');
    const { attachChisoMcp } = await import('../../sdk-chat/unified-mcp.mjs');
    const listener = createServer(), sockets = new WebSocketServer({ server: listener }), clients = [];
    let failure, names;
    shutdown = async () => {
      await Promise.allSettled(clients.map(client => client.close()));
      for (const socket of sockets.clients) socket.terminate();
      await new Promise(resolve => sockets.close(resolve));
      await new Promise(resolve => listener.close(resolve));
    };
    sockets.on('connection', socket => socket.on('message', async data => {
      const message = JSON.parse(data);
      const reply = result => socket.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      if (message.method === 'initialize') return reply({ protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } } });
      if (message.method !== 'session/resume') return;
      try {
        const descriptors = message.params.mcpServers;
        // Validate the exact serialized list with the installed Unified parser.
        const parser = spawn(process.env.CHISO_COMMON_MCP_VERIFY_UNIFIED_PYTHON, ['-c',
          'import json,sys; from amplifier_web.acp_server import _http_servers; print(json.dumps(list(_http_servers(json.load(sys.stdin)))))'],
        { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
        let parsed = ''; parser.stdout.on('data', chunk => { parsed += chunk; });
        parser.stderr.resume(); parser.stdin.end(JSON.stringify(descriptors));
        assert.equal(await new Promise(resolve => parser.once('exit', resolve)), 0, 'Installed Unified must accept HTTP descriptors');
        names = JSON.parse(parsed);
        assert.deepEqual(names.sort(), ['broken', 'broken_response', 'chiso', 'http_echo', 'local_echo']);
        for (const row of descriptors) {
          const client = new Client({ name: 'owned-unified-peer', version: '1' }); clients.push(client);
          await client.connect(new StreamableHTTPClientTransport(new URL(row.url), {
            requestInit: { headers: Object.fromEntries(row.headers.map(({ name, value }) => [name, value])) },
          }));
          const tools = await client.listTools();
          if (row.name.startsWith('broken')) { assert.equal(tools.tools.length, 0); continue; }
          if (row.name === 'chiso') { assert.ok(tools.tools.some(tool => tool.name === 'list_workspaces')); continue; }
          assert.ok(tools.tools.some(tool => tool.name === 'verify_marker'));
          const value = await client.callTool({ name: 'verify_marker', arguments: {} });
          assert.match(JSON.stringify(value), /COMMON_MCP_(STDIO|HTTP)_OK/);
        }
        reply({ sessionId: message.params.sessionId });
      } catch (error) {
        failure = error;
        socket.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Owned attachment verification failed' } }));
      }
    }));
    await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
    try {
      adapter = await attachChisoMcp({ base: 'http://127.0.0.1:' + listener.address().port, token: 'owned-unified-peer-token' }, session, 'owned-native-session');
    } catch (error) { throw failure || error; }
    // Normal Unified chats use the immutable bundle overlay, independently of
    // the legacy ACP attachment. Exercise the production creation path and
    // hand its exact server definitions to Unified's pinned native MCP client.
    const { instanceStateDir } = await import('../../sdk-chat/instance-xdg.mjs');
    const { UnifiedStream } = await import('../../sdk-chat/unified-stream.mjs');
    const directory = join(instanceStateDir(), 'sdk-chat/unified');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'connection.json'), JSON.stringify({ mode: 'existing', url: 'http://127.0.0.1:' + listener.address().port, sessionMcp: true }));
    await writeFile(join(directory, 'control-token'), 'owned-unified-peer-token', { mode: 0o600 });
    const scoped = new UnifiedStream({ ...session, catalog: true, bundle: 'owned-base' }, () => {});
    let bundle;
    try { await scoped.ready; bundle = await scoped.creationBundle(); }
    finally { await scoped.close(); }
    const modulePath = process.env.CHISO_COMMON_MCP_VERIFY_UNIFIED_MCP_MODULE;
    assert.ok(modulePath?.startsWith('/'), 'Supply the pinned Unified MCP module source');
    const native = spawn(process.env.CHISO_COMMON_MCP_VERIFY_UNIFIED_PYTHON,
      [fileURLToPath(new URL('./common-mcp-unified-probe.py', import.meta.url)), bundle, modulePath],
      { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let nativeResult = '', nativeLog = '';
    native.stdout.on('data', chunk => { nativeResult += chunk; }); native.stderr.on('data', chunk => { nativeLog += chunk; });
    const exit = await new Promise(resolve => native.once('exit', resolve));
    await writeFile(output + '.native.log', nativeLog);
    assert.equal(exit, 0, 'Native Unified bundle client failed');
    result = { harness, installedDescriptorParser: true, acpPeer: 'owned protocol fixture', servers: names, liveCalls: true,
      ...JSON.parse(nativeResult) };
  } else if (harness === 'pi') {
    const { PiStream } = await import('../../sdk-chat/pi-stream.mjs');
    adapter = new PiStream(session, () => {}); await adapter.ready;
    const tools = await until(() => {
      const names = adapter.native.getAllTools().map(tool => tool.name);
      return names.includes('mcp__local_echo__verify_marker') && names.includes('mcp__http_echo__verify_marker') && names;
    });
    for (const name of ['mcp__local_echo__verify_marker', 'mcp__http_echo__verify_marker']) {
      const value = await adapter.native.getToolDefinition(name).execute('owned-' + name, {});
      assert.match(JSON.stringify(value), /COMMON_MCP_(STDIO|HTTP)_OK/);
    }
    result = { harness, tools, liveCalls: true };
  } else if (harness === 'deepseek') {
    const { DeepSeekStream } = await import('../../sdk-chat/deepseek-stream.mjs');
    adapter = new DeepSeekStream(session, () => {}); await adapter.ready;
    const patch = JSON.parse(await readFile(adapter.patch, 'utf8'));
    const inserted = patch.flatMap(item => item.insert || []);
    for (const name of ['local_echo', 'http_echo', 'broken']) assert.ok(inserted.some(item => item.config.serverName === name));
    assert.ok(!inserted.some(item => ['disabled', 'GITHUB', 'invalid_env', 'invalid_url'].includes(item.config.serverName)));
    result = { harness, nativeHandshake: true, servers: inserted.map(item => item.config.serverName) };
  } else if (harness === 'copilot') {
    const { CopilotStream, stopCopilotClient } = await import('../../sdk-chat/copilot-stream.mjs');
    shutdown = stopCopilotClient;
    adapter = new CopilotStream(session, () => {}); await adapter.ready;
    const configured = await adapter.native.rpc.mcp.listConfigured();
    await adapter.native.rpc.mcp.list();
    const tools = [];
    for (const name of ['local_echo', 'http_echo']) {
      const value = await adapter.native.rpc.mcp.listTools({ serverName: name });
      assert.match(JSON.stringify(value), /verify_marker/); tools.push(name);
    }
    result = { harness, nativeHandshake: true, tools, configured };
  } else {
    const { ACPStream, stopACPRuntimes } = await import('../../sdk-chat/acp-stream.mjs');
    shutdown = stopACPRuntimes;
    adapter = new ACPStream(session, () => {}); await adapter.ready;
    assert.ok(session.nativeId);
    for (const name of ['local_echo', 'http_echo', 'broken']) assert.ok(adapter.mcpServers.some(server => server.name === name));
    result = { harness, nativeHandshake: true, servers: adapter.mcpServers.map(server => server.name) };
  }
  await writeFile(output, JSON.stringify({ result: 'passed', ...result }, null, 2));
} catch (error) {
  await writeFile(output, JSON.stringify({ result: 'failed', harness, message: error.message }, null, 2));
  process.exitCode = 1;
} finally {
  await adapter?.close().catch(() => {});
  await shutdown?.().catch(() => {});
}
