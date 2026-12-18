// Ephemeral single-turn memory processing for default chat harnesses.
// Each run uses an isolated empty directory, no MCP connectors, and denies
// interactive permissions/elicitations while collecting one bounded JSON reply.
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ACPStream, isACPHarness, purgeOpenCodeSession } from './acp-stream.mjs';
import { CopilotStream, purgeCopilotSession } from './copilot-stream.mjs';
import { DeepSeekStream } from './deepseek-stream.mjs';
import { PiStream } from './pi-stream.mjs';
import { UnifiedStream } from './unified-stream.mjs';

const MAX_OUTPUT_BYTES = 64 * 1024;

export function parseMemoryOutput(answer) {
  if (typeof answer !== 'string') throw new Error('Memory processor returned an invalid learning result');
  if (Buffer.byteLength(answer) > MAX_OUTPUT_BYTES) throw new Error('Learning output exceeded bound');
  const trimmed = answer.trim();
  const candidates = [trimmed.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim()];
  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(trimmed.slice(firstBrace, lastBrace + 1));

  let output;
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      output = JSON.parse(candidate);
      break;
    } catch { /* try next candidate */ }
  }
  if (!output || typeof output !== 'object' || !Array.isArray(output.pages) || output.pages.length > 12)
    throw new Error('Invalid learning result');
  return output;
}

function createAdapter(harness, session, emit, deps) {
  if (isACPHarness(harness)) return new deps.ACPStream(session, emit);
  if (harness === 'copilot') return new deps.CopilotStream(session, emit);
  if (harness === 'pi') return new deps.PiStream(session, emit);
  if (harness === 'deepseek') return new deps.DeepSeekStream(session, emit);
  if (harness === 'amplifier-unified') return new deps.UnifiedStream(session, emit, { mountMcp: false });
  throw new Error(`Unsupported memory harness: ${harness}`);
}

export async function processHarnessMemory(cmd, instruction, deadline = Date.now() + 85000, overrides = {}) {
  const deps = {
    ACPStream,
    CopilotStream,
    PiStream,
    DeepSeekStream,
    UnifiedStream,
    purgeCopilotSession,
    purgeOpenCodeSession,
    ...overrides,
  };
  let directory = '';
  let adapter = null;
  let timer = null;
  let settled = false;
  let answer = '';
  let observedModel = '';
  let resolveTurn, rejectTurn;
  const turnDone = new Promise((resolve, reject) => {
    resolveTurn = value => { if (!settled) { settled = true; resolve(value); } };
    rejectTurn = error => { if (!settled) { settled = true; reject(error); } };
  });
  const failTurn = error => {
    rejectTurn(error instanceof Error ? error : new Error(String(error)));
    void adapter?.interrupt?.().catch(() => {});
  };

  const emit = (_sessionId, type, data = {}) => {
    if (settled) return;
    if (type === 'assistant.delta') {
      answer += data.text || '';
      if (Buffer.byteLength(answer) > MAX_OUTPUT_BYTES) {
        failTurn(new Error('Learning output exceeded bound'));
      }
      return;
    }
    if (type === 'usage.observed') {
      if (typeof data.model === 'string' && data.model.trim()) {
        observedModel = data.model.trim();
      } else if (Array.isArray(data.raw?.attribution)) {
        const entry = data.raw.attribution.find(item => typeof item === 'string' && item.trim());
        if (entry) {
          const parts = entry.split(' / ');
          observedModel = (parts[parts.length - 1] || entry).trim();
        }
      }
      return;
    }
    if (type === 'turn.completed') {
      resolveTurn();
      return;
    }
    if (type === 'turn.cancelled') {
      rejectTurn(new Error('Memory processing turn was cancelled'));
      return;
    }
    if (type === 'error' || type === 'session.uncertain') {
      rejectTurn(new Error(data.message || 'Memory processing turn failed'));
      return;
    }
    if (type === 'question.requested') {
      failTurn(new Error('Memory processor requested interactive input'));
    }
  };

  const session = {
    id: `memory-${randomUUID()}`,
    harness: cmd.harness,
    cwd: '',
    sourceFolders: [],
    nativeId: '',
    approval: 'never',
    catalog: cmd.harness !== 'amplifier-unified',
    memoryOnly: true,
    originFile: '',
    developerInstructions: 'You synthesize project memory from supplied evidence. Return the requested JSON only. Do not use any tools.',
    provider: cmd.provider || '',
    bundle: '',
    inputs: [],
    pendingInputs: new Map(),
    inFlightInputs: new Set(),
    busy: false,
    closed: false,
    cancelRequested: false,
    model: cmd.model || '',
    effort: cmd.effort || '',
    permission: 'full-permission',
    mode: 'agent',
  };

  const raceDeadline = promise => Promise.race([promise, turnDone.then(() => { throw new Error('Memory turn ended unexpectedly'); })]);

  try {
    await mkdir(cmd.cwd, { recursive: true, mode: 0o700 });
    directory = await mkdtemp(join(cmd.cwd, `${cmd.harness}-`));
    session.cwd = directory;

    timer = setTimeout(() => failTurn(new Error('Memory processing timed out')), Math.max(1, deadline - Date.now()));
    adapter = createAdapter(cmd.harness, session, emit, deps);
    await raceDeadline(adapter.ready);

    const input = {
      id: randomUUID(),
      kind: 'user',
      content: `${instruction}${cmd.content}`,
      persistSubmission: async () => {},
    };
    const sendPromise = adapter.send(input);
    // Avoid an unhandled rejection if the turn fails or times out before send() settles.
    sendPromise.catch(() => {});
    await Promise.race([sendPromise, turnDone]);
    await turnDone;

    let actualModel = observedModel;
    if (!actualModel && typeof adapter.options === 'function') {
      try {
        const opts = await adapter.options();
        if (typeof opts?.model === 'string' && opts.model.trim()) actualModel = opts.model.trim();
      } catch { /* fall back to configured model */ }
    }
    if (!actualModel && typeof cmd.model === 'string' && cmd.model.trim()) actualModel = cmd.model.trim();
    if (!actualModel) throw new Error('Memory processor did not report its model');

    const output = parseMemoryOutput(answer);
    return { output, model: actualModel };
  } finally {
    clearTimeout(timer);
    await adapter?.close?.().catch(() => {});
    if (cmd.harness === 'copilot' && session.nativeId) {
      await deps.purgeCopilotSession(session.nativeId).catch(() => {});
    }
    if (cmd.harness === 'opencode' && session.nativeId && directory) {
      await deps.purgeOpenCodeSession({ cwd: directory, nativeId: session.nativeId }).catch(() => {});
    }
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}
