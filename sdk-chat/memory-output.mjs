// A proposal lives only for this invocation. The tool has no project handle,
// credentials or write API. Go still checks the snapshot and publishes edits.
import { createConnection, createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const name = 'propose_memory_changes';
const description = 'Submit the complete set of evidence-backed changes once. Use an empty pages list for no changes. This does not publish edits.';
const limit = 64 * 1024;
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const string = maxLength => ({ type: 'string', maxLength });

function definition(purpose) {
  if (!['learn', 'dream'].includes(purpose)) throw new Error('Invalid memory purpose');
  const page = object({
    path: { ...string(256), ...(purpose === 'learn' ? { pattern: '^learning/[a-z0-9][a-z0-9/-]{0,160}\\.md$' } : {}) },
    summary: string(500), body: string(12000),
    sources: { type: 'array', minItems: 1, maxItems: 12, items: object({
      EventID: { ...string(256), description: purpose === 'dream' ? 'Snapshot page path or supplied Work #N for factory pages' : 'Exact new evidence ID, or research for a supplemental citation' },
      Quote: { ...string(4000), minLength: 1, description: 'Short exact substring from this source' },
    }) },
    ...(purpose === 'learn' ? { title: string(500), remove: { type: 'boolean', description: 'False for an addition or update' } } : {}),
  });
  return { name, description, inputSchema: object({ pages: { type: 'array', maxItems: 12, items: page } }),
    annotations: { readOnlyHint: true, openWorldHint: false } };
}

function argumentHelp(tool) {
  const fields = tool.inputSchema.properties.pages.items.required.join(', ');
  return 'Use the pages argument, an array of edits with fields ' + fields +
    '. Each sources entry has EventID and Quote. Use empty pages for no changes.';
}

const validator = new AjvJsonSchemaValidator();
const definitions = new Map(['learn', 'dream'].map(purpose => {
  const tool = definition(purpose);
  return [purpose, { tool, validate: validator.getValidator(tool.inputSchema) }];
}));

const factoryPages = new Set(['learning/factory-taste-and-routing.md', 'learning/factory-opportunities.md']);

function containsQuote(value, quote) {
  if (typeof value === 'string') return value.includes(quote);
  return value != null && typeof value === 'object' && Object.values(value).some(field => containsQuote(field, quote));
}

export function memoryProposal(purpose, content) {
  const packet = JSON.parse(content);
  const { tool, validate } = definitions.get(purpose);
  let output, closed = false;
  function submit(args) {
    if (closed || output) throw new Error('Proposal already closed');
    const encoded = JSON.stringify(args);
    if (!encoded || Buffer.byteLength(encoded) > limit) throw new Error('Learning output exceeded bound');
    const value = JSON.parse(encoded);
    if (!validate(value).valid) throw new Error('Invalid proposal arguments. ' + argumentHelp(tool));
    const seen = new Set();
    for (const page of value.pages) {
      const factory = purpose === 'dream' && factoryPages.has(page.path);
      if (seen.has(page.path) || (!factory && purpose === 'dream' && !Object.hasOwn(packet.pages ?? {}, page.path)))
        throw new Error('Use each eligible page path once.');
      seen.add(page.path);
      const fresh = packet.source?.newEvidenceIds;
      if (purpose === 'learn' && fresh?.length && !page.sources.some(s => fresh.includes(s.EventID)))
        throw new Error('Cite new evidence for each change.');
      for (const { EventID, Quote } of page.sources) {
        if (factory && /^Work #[0-9]+$/.test(EventID)) {
          const record = packet.workReceipts?.find(row => row.reference === EventID);
          if (!record || !Quote.trim() || !containsQuote(record, Quote))
            throw new Error('Cite an exact quote from a supplied Work record.');
          continue;
        }
        const source = purpose === 'dream' ? packet.pages?.[EventID] :
          EventID === 'research' ? packet.research?.text : packet.source?.Evidence?.[EventID];
        if (!Quote.trim() || typeof source !== 'string' || !source.includes(Quote))
          throw new Error('Use exact source IDs and verbatim quotes from the supplied evidence.');
      }
    }
    output = value;
    return 'Proposal received. Finish the turn.';
  }
  return { tool, submit, help: argumentHelp(tool), result() {
    closed = true;
    if (!output) throw new Error('Memory proposal tool was not called');
    return output;
  }, close() { closed = true; } };
}

// Stdio-only clients get a short-lived bridge. Each invocation owns a private
// Unix socket, independent of the working folder and any foreground session.
export async function openMemoryTool(purpose, content) {
  const proposal = memoryProposal(purpose, content);
  const dir = await mkdtemp('/tmp/chiso-proposal-');
  const path = join(dir, 'run.sock');
  const sockets = new Set();
  const bridge = createServer({ allowHalfOpen: true }, socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      data += chunk;
      if (Buffer.byteLength(data) > limit) socket.destroy();
    });
    socket.on('end', () => {
      if (socket.destroyed) return;
      try { socket.end(proposal.submit(JSON.parse(data))); }
      catch (error) { socket.end(error instanceof SyntaxError ? 'Invalid arguments' : error.message); }
    });
  });
  async function close() {
    proposal.close();
    for (const socket of sockets) socket.destroy();
    if (bridge.listening) await new Promise(resolve => bridge.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
  try {
    await new Promise((resolve, reject) => bridge.once('error', reject).listen(path, resolve));
    return { ...proposal, close, server: { name: 'chiso_memory', command: process.execPath,
      args: [fileURLToPath(import.meta.url), '--memory-tool', purpose, path], env: [] } };
  } catch (error) { await close(); throw error; }
}

async function serve(purpose, path) {
  const { tool, validate } = definitions.get(purpose);
  const server = new Server({ name: 'chiso_memory', version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [tool] }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const data = JSON.stringify(params.arguments ?? {});
    if (params.name !== name || Buffer.byteLength(data) > limit || !validate(params.arguments).valid)
      return { isError: true, content: [{ type: 'text', text: argumentHelp(tool) }] };
    const text = await new Promise((resolve, reject) => {
      const socket = createConnection(path);
      let reply = '';
      socket.setTimeout(5000, () => socket.destroy(new Error('Proposal timed out')));
      socket.on('error', reject).on('data', chunk => { reply += chunk; }).on('end', () => resolve(reply));
      socket.end(data);
    });
    return { content: [{ type: 'text', text }], isError: !text.startsWith('Proposal received.') };
  });
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--memory-tool')
  await serve(process.argv[3], process.argv[4]);
