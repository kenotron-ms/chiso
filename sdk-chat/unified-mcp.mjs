// Keep Unified's transient MCP attachment separate from the connected client's
// commands and event feed. Only same-host workers can reach this listener.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListPromptsRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import WebSocket from 'ws';
import { chisoEnv, instanceMcpEnv } from './instance-xdg.mjs';
import { userMcpServers } from './user-mcp.mjs';

function acpRequest(socket, id, method, params) {
  return new Promise((resolve, reject) => {
    const fail = () => finish(new Error('Unified MCP attachment connection closed'));
    const timer = setTimeout(() => finish(new Error('Unified MCP attachment timed out')), 10000);
    function finish(error, result) {
      clearTimeout(timer);
      socket.off('message', receive);
      socket.off('close', fail);
      if (error) reject(error);
      else resolve(result);
    }
    function receive(data) {
      let message;
      try { message = JSON.parse(data); }
      catch { return finish(new Error('Unified returned invalid MCP attachment data')); }
      if (message.id !== id) return;
      if (message.error) {
        const reason = message.error.message;
        const action = new Map([
          ['MCP attachment requires a fresh native worker; existing work was not stopped',
            'Let active Unified work finish, then reopen this chat.'],
          ['The existing worker still owns another MCP attachment; wait for its retirement before reattaching',
            'Wait for the previous worker to retire, then reopen this chat.'],
          ['This native session already has an MCP attachment',
            'Close the other attachment for this chat, then reopen it.'],
        ]).get(reason);
        const error = new Error(action
          ? 'Unified could not attach Chiso tools. ' + action
          : 'Unified rejected the MCP attachment. Check that the chat workspace exists on the Unified host and reopen the chat.');
        error.attachmentReason = reason;
        return finish(error);
      }
      finish(null, message.result);
    }
    socket.on('message', receive);
    socket.once('close', fail);
    socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), error => {
      if (error) fail();
    });
  });
}

export async function attachChisoMcp(connection, session, nativeId) {
  const base = new URL(connection.base);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
    throw new Error('Unified session tools require the worker and Chiso to share a network namespace. Connect to a same-host loopback Unified origin.');
  }
  if (!session.originFile || !chisoEnv('MUXTERM_CHAT_MCP_BIN')) {
    throw new Error('Unified session tools require a scoped Chiso connector. Reopen the chat from Chiso.');
  }

  const credential = Buffer.from('Bearer ' + randomBytes(32).toString('base64url'));
  const client = new Client({ name: 'chiso-unified-bridge', version: '1' });
  const child = new StdioClientTransport({
    command: chisoEnv('MUXTERM_CHAT_MCP_BIN'), args: ['mcp'], stderr: 'ignore',
    env: { ...instanceMcpEnv(), CHISO_CHAT_ORIGIN_FILE: session.originFile, MUXTERM_CHAT_ORIGIN_FILE: session.originFile, CHISO_CHAT_MCP_LOCAL_ONLY: '1', MUXTERM_CHAT_MCP_LOCAL_ONLY: '1' },
  });
  let connected;
  let discovered = false;
  function ready() {
    connected ??= client.connect(child);
    return connected;
  }
  const targets = new Map([['/mcp', { name: 'chiso', client, child, ready }]]);
  for (const { name, command, args } of userMcpServers()) {
    const userClient = new Client({ name: 'chiso-unified-user-bridge', version: '1' });
    const userChild = new StdioClientTransport({ command, args, cwd: session.cwd, stderr: 'ignore' });
    let pending;
    targets.set('/mcp/' + name, { name, client: userClient, child: userChild,
      ready() { return pending ??= userClient.connect(userChild); } });
  }

  const listener = createServer(async (req, res) => {
    const target = targets.get(req.url);
    const presented = Buffer.from(req.headers.authorization || '');
    if (!target || req.headers.origin || presented.length !== credential.length ||
        !timingSafeEqual(credential, presented)) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    const server = new Server({ name: target.name, version: '1' }, { ...(target.name === 'chiso' ? { instructions: session.developerInstructions } : {}), capabilities: { tools: {}, prompts: {}, resources: {} } });
    server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: [] }));
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [] }));
    server.setRequestHandler(ListToolsRequestSchema, async ({ params }, { signal }) => {
      await target.ready();
      const tools = await target.client.listTools(params, { signal });
      if (target.name === 'chiso') discovered = true;
      return tools;
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
      await target.ready();
      return target.client.callTool(params, undefined, { signal });
    });
    res.once('close', () => { void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });

  let socket;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    socket?.terminate();
    listener.closeAllConnections();
    await Promise.allSettled([
      new Promise(resolve => listener.close(resolve)),
      ...[...targets.values()].map(target => target.child.close()),
    ]);
  }
  try {
    await new Promise((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', resolve);
    });
    const url = new URL('/api/acp', base);
    url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('workspace', session.cwd);
    if (session.bundle) url.searchParams.set('bundle', session.bundle);
    socket = new WebSocket(url, { headers: { Authorization: 'Bearer ' + connection.token },
      ca: connection.ca,
      handshakeTimeout: 10000, maxPayload: 1024 * 1024 });
    await new Promise((resolve, reject) => {
      socket.on('error', () => reject(new Error('Unified MCP attachment is unavailable on this host')));
      socket.once('open', resolve);
    });
    const initialized = await acpRequest(socket, 1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
    if (initialized?.protocolVersion !== 1 || !initialized.agentCapabilities?.mcpCapabilities?.http ||
        !initialized.agentCapabilities?.sessionCapabilities?.resume) {
      throw new Error('Unified does not support session-scoped HTTP MCP attachments');
    }
    await acpRequest(socket, 2, 'session/resume', {
      sessionId: nativeId, cwd: session.cwd, mcpServers: [...targets].map(([path, target]) => ({
        type: 'http', name: target.name, url: 'http://127.0.0.1:' + listener.address().port + path,
        headers: [{ name: 'Authorization', value: credential.toString() }],
      })),
    });
    let retirement;
    let nextRequest = 3;
    socket.on('message', data => {
      let message;
      try { message = JSON.parse(data); } catch { return; }
      if (message.method !== '_amplifier/retirementRequested' ||
          message.params?.sessionId !== nativeId || retirement || closed) return;
      // Unified alone authorizes quiescence, including child work. Retain the
      // listener and capability until its exact owner confirms retirement.
      retirement = acpRequest(socket, nextRequest++, '_amplifier/retire', { sessionId: nativeId })
        .then(result => { if (result?.sessionId === nativeId && result.disposition === 'retired') return close(); })
        .catch(() => {})
        .finally(() => { retirement = undefined; });
    });
    socket.once('close', () => { void close(); });
    return { close, async retire() {
      if (initialized?._meta?.['com.microsoft.amplifier.retirement']?.version !== 1)
        throw new Error('Unified does not advertise safe attachment retirement. Finish work and reopen this chat.');
      const result = await acpRequest(socket, nextRequest++, '_amplifier/retire', { sessionId: nativeId });
      if (result?.sessionId !== nativeId || result.disposition !== 'retired')
        throw new Error('Unified has not retired the previous attachment. Active work was preserved; retry after it finishes.');
      await close();
    }, get attached() { return socket.readyState === WebSocket.OPEN; },
      get listening() { return listener.listening; },
      get discovered() { return discovered; } };
  } catch (error) {
    await close();
    throw error;
  }
}
