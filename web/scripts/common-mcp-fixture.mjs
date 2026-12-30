// Owned MCP endpoints for browser/sessiond integration verification.
import { appendFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Server } from '../../sdk-chat/node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js';
import { StdioServerTransport } from '../../sdk-chat/node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js';
import { StreamableHTTPServerTransport } from '../../sdk-chat/node_modules/@modelcontextprotocol/sdk/dist/esm/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '../../sdk-chat/node_modules/@modelcontextprotocol/sdk/dist/esm/types.js';

function fixtureServer(kind, record) {
  const server = new Server({ name: 'owned-' + kind, version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    await record({ kind, context: process.env.COMMON_MCP_RECORD_CONTEXT, event: 'tools/list' });
    if (process.env.COMMON_MCP_MALFORMED_LIST === '1') return { tools: 'invalid-list' };
    return { tools: [{ name: 'verify_marker', description: 'Return the owned verification marker',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] };
  });
  server.setRequestHandler(CallToolRequestSchema, async () => {
    const internal = kind === 'stdio' ? Object.keys(process.env).filter(key => /^(CHISO|MUXTERM)_/i.test(key)) : [];
    const cwdVerified = kind !== 'stdio' || process.cwd() === process.env.COMMON_MCP_EXPECTED_CWD;
    const valid = kind !== 'stdio' || internal.length === 0 && process.env.COMMON_MCP_FIXTURE_VALUE === 'configured' && cwdVerified;
    await record({ kind, context: process.env.COMMON_MCP_RECORD_CONTEXT, event: 'tools/call', internalEnvCount: internal.length, cwdVerified, valid });
    return { content: [{ type: 'text', text: valid ? 'COMMON_MCP_' + kind.toUpperCase() + '_OK' : 'ENV_ISOLATION_FAILED' }] };
  });
  return server;
}

export async function startCommonMcpHttp(records) {
  const listener = createServer(async (req, res) => {
    if (req.url !== '/mcp' || req.headers.authorization !== 'Bearer owned-common-mcp-token') {
      res.writeHead(401).end(); return;
    }
    const server = fixtureServer('http', async value => { records.push({ ...value, headerVerified: true }); });
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    res.once('close', () => { void server.close(); });
    try { await server.connect(transport); await transport.handleRequest(req, res); }
    catch { if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  return { url: 'http://127.0.0.1:' + listener.address().port + '/mcp',
    async close() { listener.closeAllConnections(); await new Promise(resolve => listener.close(resolve)); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = fixtureServer('stdio', value => appendFile(process.argv[2], JSON.stringify(value) + '\n'));
  process.stdin.once('end', () => { void server.close(); });
  await server.connect(new StdioServerTransport());
}
