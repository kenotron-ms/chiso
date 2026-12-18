import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMemoryOutput, processHarnessMemory } from './harness-memory.mjs';

test('parseMemoryOutput accepts raw, fenced, and preamble-wrapped JSON', () => {
  assert.deepEqual(parseMemoryOutput('{"pages":[]}'), { pages: [] });
  assert.deepEqual(parseMemoryOutput('```json\n{"pages":[{"path":"learning/a.md"}]}\n```'), {
    pages: [{ path: 'learning/a.md' }],
  });
  assert.deepEqual(parseMemoryOutput('Here is the JSON:\n{"pages":[]}'), { pages: [] });
  assert.throws(() => parseMemoryOutput('not json'), /Invalid learning result/);
  assert.throws(() => parseMemoryOutput(JSON.stringify({ pages: Array(13).fill({}) })), /Invalid learning result/);
  assert.throws(() => parseMemoryOutput('x'.repeat(65 * 1024)), /exceeded bound/);
});

test('processHarnessMemory runs one isolated turn for each default harness and cleans up', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chiso-harness-memory-test-'));
  try {
    const cases = [
      { harness: 'antigravity', key: 'ACPStream', expectCatalog: true, model: 'gemini-3-pro' },
      { harness: 'opencode', key: 'ACPStream', expectCatalog: true, model: 'gpt-5', expectPurge: 'opencode' },
      { harness: 'copilot', key: 'CopilotStream', expectCatalog: true, model: 'claude-sonnet', expectPurge: 'copilot' },
      { harness: 'pi', key: 'PiStream', expectCatalog: true, model: 'openai/gpt-5' },
      { harness: 'deepseek', key: 'DeepSeekStream', expectCatalog: true, model: 'deepseek-v4-flash' },
      { harness: 'amplifier-unified', key: 'UnifiedStream', expectCatalog: false, expectMountMcpFalse: true, model: 'unified-model', usageAttribution: ['anthropic / unified-model'] },
    ];

    for (const tc of cases) {
      let closed = false;
      let purged = '';
      let capturedSession = null;
      let capturedOpts = null;

      class FakeAdapter {
        constructor(session, emit, opts) {
          capturedSession = session;
          capturedOpts = opts;
          this.session = session;
          this.emit = emit;
          session.nativeId = `native-${tc.harness}`;
          this.ready = Promise.resolve();
        }
        async options() {
          return { model: tc.usageAttribution ? '' : tc.model };
        }
        async send(input) {
          assert.equal(input.kind, 'user');
          assert.equal(typeof input.persistSubmission, 'function');
          queueMicrotask(() => {
            if (tc.usageAttribution) {
              this.emit(this.session.id, 'usage.observed', { kind: 'turn-total', raw: { attribution: tc.usageAttribution } });
            }
            this.emit(this.session.id, 'assistant.delta', { text: '{"pages":[]}' });
            this.emit(this.session.id, 'turn.completed', { inputIds: [input.id] });
          });
          return { status: 'accepted', inputId: input.id };
        }
        async close() {
          closed = true;
        }
      }

      const result = await processHarnessMemory(
        { harness: tc.harness, provider: 'configured', model: '', effort: '', purpose: 'learn', cwd: root, content: '{"lens":"test"}' },
        'Return JSON.\n',
        Date.now() + 5000,
        {
          [tc.key]: FakeAdapter,
          purgeCopilotSession: async id => { purged = `copilot:${id}`; },
          purgeOpenCodeSession: async ({ nativeId }) => { purged = `opencode:${nativeId}`; },
        },
      );

      assert.deepEqual(result, { output: { pages: [] }, model: tc.model });
      assert.equal(capturedSession.memoryOnly, true);
      assert.equal(capturedSession.catalog, tc.expectCatalog);
      if (tc.expectMountMcpFalse) assert.deepEqual(capturedOpts, { mountMcp: false });
      assert.equal(closed, true);
      if (tc.expectPurge) assert.equal(purged, `${tc.expectPurge}:native-${tc.harness}`);
    }

    assert.deepEqual(await readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('processHarnessMemory fails fast on interactive questions and timeouts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chiso-harness-memory-err-'));
  try {
    let interrupted = false;
    class QuestionAdapter {
      constructor(session, emit) {
        this.session = session;
        this.emit = emit;
        this.ready = Promise.resolve();
      }
      async send() {
        queueMicrotask(() => this.emit(this.session.id, 'question.requested', { itemId: 'q1' }));
        return { status: 'accepted' };
      }
      async interrupt() { interrupted = true; }
      async close() {}
    }
    await assert.rejects(
      processHarnessMemory(
        { harness: 'antigravity', provider: 'configured', model: '', effort: '', purpose: 'learn', cwd: root, content: '{}' },
        'Return JSON.\n',
        Date.now() + 5000,
        { ACPStream: QuestionAdapter },
      ),
      /interactive input/,
    );
    assert.equal(interrupted, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
