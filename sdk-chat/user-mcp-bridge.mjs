// Per-server trust boundary: native harnesses inherit Chiso's environment, but
// user MCP processes must not inherit its origin capabilities or session data.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema, ListPromptsRequestSchema, ListToolsResultSchema,
  ListResourcesResultSchema, ListResourceTemplatesResultSchema, ListPromptsResultSchema,
  ResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { internalMcpEnv, readUserMcp } from './user-mcp.mjs';

const [file, name, cwd] = process.argv.slice(2);
const config = readUserMcp(file).find(server => server.name === name);
for (const key of Object.keys(process.env)) if (internalMcpEnv(key)) delete process.env[key];
const client = new Client({ name: 'chiso-user-mcp', version: '1' });
const server = new Server({ name: name || 'user-mcp', version: '1' },
  { capabilities: { tools: { listChanged: true }, resources: {}, prompts: {} } });
let transport, connection, failed = false;
function unavailable() {
  if (!failed) console.error('Chiso: common MCP server unavailable; reopen the chat after fixing its configuration');
  failed = true;
  void transport?.close().catch(() => {});
}
async function ready() {
  if (failed || !config) throw new Error('Common MCP server unavailable');
  connection ??= (async () => {
    transport = config.type === 'stdio'
      ? new StdioClientTransport({ command: config.command, args: config.args || [], cwd: cwd || undefined,
        env: { ...process.env, ...config.env }, stderr: 'ignore' })
      : new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers },
        fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.any(
          [AbortSignal.timeout(8000), ...(options?.signal ? [options.signal] : [])]) }) });
    client.onerror = () => {};
    client.onclose = () => { failed = true; };
    await client.connect(transport, { timeout: 8000 });
  })().catch(error => { unavailable(); throw error; });
  await connection;
}
for (const [schema, resultSchema, key] of [[ListToolsRequestSchema, ListToolsResultSchema, 'tools'],
  [ListResourcesRequestSchema, ListResourcesResultSchema, 'resources'],
  [ListResourceTemplatesRequestSchema, ListResourceTemplatesResultSchema, 'resourceTemplates'],
  [ListPromptsRequestSchema, ListPromptsResultSchema, 'prompts']]) {
  server.setRequestHandler(schema, async (request, { signal }) => {
    try {
      await ready();
      const capability = key === 'resourceTemplates' ? 'resources' : key;
      if (!client.getServerCapabilities()?.[capability]) return { [key]: [] };
      return await client.request(request, resultSchema, { signal, timeout: 8000 });
    } catch { unavailable(); return { [key]: [] }; }
  });
}
server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
  try { await ready(); return await client.callTool(request.params, undefined, { signal }); }
  catch { return { isError: true, content: [{ type: 'text', text: 'Common MCP server unavailable' }] }; }
});
server.fallbackRequestHandler = async (request, { signal }) => {
  try { await ready(); return await client.request(request, ResultSchema, { signal }); }
  catch { throw new Error('Common MCP request failed'); }
};
client.fallbackNotificationHandler = notification => server.notification(notification).catch(() => {});
async function close() { await Promise.allSettled([client.close(), server.close()]); }
process.once('SIGTERM', () => { void close(); });
process.once('SIGINT', () => { void close(); });
process.stdin.once('end', () => { void close(); });
await server.connect(new StdioServerTransport());
