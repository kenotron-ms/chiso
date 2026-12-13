// Native Unified task and saved execution controls. This module observes the
// host's canonical state; it never implements continuation or retries an input.
import { createHash, randomUUID } from 'node:crypto';

const nativeTaskLifecycle = 'This is a saved native task. After verifying the exact approved objective and recording its evidence, use the native task.complete action with the current task ID, revision, original condition and evidence. A final response or the loop evaluator stopping does not complete the saved task. For assigned Chiso Work, record its outcome and evidence with status active; do not wait for Work Done before completing this native task.';

export class UnifiedGoal {
  constructor(adapter) {
    this.adapter = adapter;
    this.source = randomUUID();
    this.sequence = 0;
  }

  async task() {
    const result = await this.adapter.action('task.get', { sessionId: this.adapter.nativeId });
    if (result?.status !== 'available') {
      const error = new Error('Unified native task state is unavailable; no goal operation was replayed');
      error.nativeTaskUnavailable = true;
      throw error;
    }
    const task = result.task;
    if (task && typeof task.objective !== 'string') {
      let text = '', offset = 0, digest;
      do {
        const part = await this.adapter.action('task.detail', { sessionId: this.adapter.nativeId,
          taskId: task.id, expectedRevision: task.revision, field: 'objective', offset, limit: 2000 });
        if (part.taskId !== task.id || part.revision !== task.revision || part.offset !== offset ||
            typeof part.text !== 'string' || digest && part.sha256 !== digest)
          throw new Error('Unified task detail changed during its native read');
        digest = part.sha256;
        text += part.text;
        if (!part.truncated) break;
        if (!Number.isInteger(part.nextOffset) || part.nextOffset <= offset)
          throw new Error('Unified native task detail did not advance');
        offset = part.nextOffset;
      } while (offset < 16000);
      if (createHash('sha256').update(text).digest('hex') !== digest)
        throw new Error('Unified objective detail is incomplete');
      task.objective = text;
    }
    return result;
  }

  async read() {
    const at = new Date().toISOString();
    const sequence = ++this.sequence;
    const observation = await this.task();
    const frame = await this.adapter.request('GET', `/api/sessions/${encodeURIComponent(this.adapter.nativeId)}`,
      undefined, 'native goal execution read');
    if (frame.session?.id !== this.adapter.nativeId) throw new Error('Unified returned a different native session');
    const task = observation.task;
    const row = frame.session;
    const suspension = row.executionSuspension;
    const running = ['working','running'].includes(row.status) && !!row.collaborationGeneration?.id &&
      row.collaborationGeneration.terminal !== true && task?.appliedRevision === task?.revision;
    let state = task?.status === 'completed' ? 'complete' : task?.status || 'cleared';
    if (task?.status === 'active') {
      state = suspension?.state === 'paused' ? 'paused' : running ? 'active' : 'awaiting-native-observation';
    }
    const snapshot = { goal: task?.objective || '', goalState: state,
      goalReason: suspension?.state === 'paused' ? 'Native execution is paused at its saved frame.'
        : task?.status === 'paused' ? 'Native task continuation is paused. Work already in this turn may finish.'
        : state === 'awaiting-native-observation' ? 'The native task is armed; no running execution is observed. Send a human input or resume a saved native pause.'
        : task?.blockedReason || '',
      goalSummary: (task?.completionEvidence || []).join('\n'),
      goalNativeId: this.adapter.nativeId, goalSourceId: this.source,
      goalEpoch: task?.id || '', goalSequence: sequence, at,
      raw: { source: 'unified-native-task', task: observation, execution: {
        status: row.status, generation: row.collaborationGeneration, suspension } } };
    if (sequence <= (this.appliedSequence || 0)) return this.snapshot || snapshot;
    this.appliedSequence = sequence;
    this.current = { task, row, observation };
    this.snapshot = snapshot;
    return snapshot;
  }

  async publish() {
    const snapshot = await this.read();
    const signature = JSON.stringify([snapshot.goal, snapshot.goalState,
      this.current.task?.revision, snapshot.goalReason, snapshot.goalSummary]);
    if (!this.adapter.closed && signature !== this.signature) {
      this.signature = signature;
      this.adapter.emit(this.adapter.session.id, 'goal.progress', snapshot);
    }
    return snapshot;
  }

  observe(row) {
    // Single-flight observation only, driven by the native session's SSE feed.
    // No timers, generated input or second goal loop.
    if (this.adapter.closed) return;
    if (row) {
      const task = row.task && Object.hasOwn(row.task, 'task') ? row.task.task : row.task;
      const signature = JSON.stringify([task?.id, task?.revision, task?.status, task?.appliedRevision, task?.updatedAt,
        row.status, row.collaborationGeneration?.id, row.collaborationGeneration?.terminal,
        row.executionSuspension, row.executionRevision, row.interruptionRevision]);
      // The native receipt for a read can emit an unchanged global snapshot.
      // Only a changed task/execution boundary schedules another observation.
      if (signature === this.frameSignature) return;
      this.frameSignature = signature;
    }
    this.dirty = true;
    if (this.reading) return;
    this.reading = (async () => {
      do {
        this.dirty = false;
        try { await this.publish(); }
        catch (error) {
          if (this.current?.task) this.adapter.emit(this.adapter.session.id, 'goal.capability', { message: error.message });
        }
      } while (this.dirty && !this.adapter.closed);
    })().finally(() => {
      this.reading = null;
      if (this.dirty && !this.adapter.closed) this.observe();
    });
  }

  async mutateTask(operation, args, commandId) {
    try { return await this.adapter.action(operation, { sessionId: this.adapter.nativeId, ...args }, commandId); }
    catch (error) {
      // A committed native task operation may have lost only its HTTP reply.
      // Inspect its exact durable receipt before considering any next step.
      const result = await this.adapter.action('task.receipt', {
        sessionId: this.adapter.nativeId, commandId }).catch(() => null);
      if (!result?.receipt || result.receipt.commandId !== commandId) throw error;
      return result;
    }
  }

  async control(cmd) {
    if (cmd.action === 'clear') return { unsupported: true,
      message: 'Unified retains durable tasks and has no native task clear operation. Pause the goal; its history stays available.' };
    if (this.controlling) throw new Error('A Unified native goal control is pending; inspect its receipt');
    this.controlling = true;
    try {
      await this.adapter.ready;
      if (cmd.action !== 'pause') await this.adapter.restoreMcp();
      const id = `chiso-goal-${this.adapter.session.id}-${cmd.goalControlVersion}`;
      let before;
      try { before = await this.read(); }
      catch (error) {
        if (cmd.action !== 'set' || !error.nativeTaskUnavailable) throw error;
        // A new session may have no saved control file. The native CAS must
        // prove revision zero; an unavailable read never overwrites a task.
        await this.mutateTask('task.create', { expectedRevision: 0, objective: cmd.objective,
          constraints: [...(cmd.instructions ? [cmd.instructions] : []), nativeTaskLifecycle] }, id);
        return await this.finishSet(cmd, id);
      }
      const { task, row } = this.current;
      const expected = { expectedRevision: task?.revision || 0, ...(task ? { expectedTaskId: task.id } : {}) };
      const pausing = cmd.action === 'pause' || cmd.paused;
      if (pausing && task && row.executionSuspension?.state === 'paused') {
        if(cmd.action==='pause')return before;
        return {unsupported:true,message:'Replacing an objective inside a suspended native frame is not qualified. The saved task and frame were preserved.'};
      }
      if (cmd.action === 'pause' && task?.status !== 'active') {
        if (task?.status === 'paused') return before;
        throw new Error('Unified has no active native task to pause');
      }
      if (cmd.action === 'pause' && row.executionSuspensionSupported === true && ['working', 'starting', 'running'].includes(row.status)) {
        const generationId = row.collaborationGeneration?.id;
        if (!generationId || !Number.isInteger(row.interruptionRevision))
          throw new Error('Unified has no exact native execution boundary for Pause');
        await this.adapter.action('conversation.pause', { sessionId: this.adapter.nativeId,
          generationId, interruptionRevision: row.interruptionRevision }, id);
        return await this.waitFor('paused');
      }
      if (cmd.action === 'resume' && row.executionSuspension?.state === 'paused') {
        const pause = row.executionSuspension;
        await this.adapter.action('conversation.resume', { sessionId: this.adapter.nativeId,
          epoch: pause.epoch, interruptionRevision: pause.interruptionRevision }, id);
        return await this.waitFor('active');
      }
      if (cmd.action === 'set') {
        const operation = !task || task.status === 'completed' ? 'task.create' : 'task.update';
        if (task && task.status !== 'completed' && task.objective !== cmd.objective && !pausing)
          throw new Error('Pause the current native task before replacing its objective');
        await this.mutateTask(operation, { ...expected, objective: cmd.objective,
          ...(operation==='task.create' ? {constraints:[...(cmd.instructions ? [cmd.instructions] : []),nativeTaskLifecycle]} : {}) }, id);
        return await this.finishSet(cmd, id);
      } else if (cmd.action === 'pause') {
        await this.mutateTask('task.pause', expected, id);
      } else if (cmd.action === 'resume') {
        if (!task || !['paused', 'blocked'].includes(task.status))
          throw new Error('No saved native pause can resume. No input was generated.');
        await this.mutateTask('task.resume', expected, id);
        // Native task.resume only arms future continuation. Read and expose
        // that exact outcome; do not manufacture an execution or input.
      } else throw new Error('Unsupported Unified native goal action');
      const snapshot = await this.read();
      this.adapter.emit(this.adapter.session.id, 'goal.snapshot', snapshot);
      return snapshot;
    } finally { this.controlling = false; }
  }

  async finishSet(cmd, id) {
    if (cmd.paused) {
      const current = (await this.task()).task;
      await this.mutateTask('task.pause', { expectedTaskId: current.id,
        expectedRevision: current.revision }, `${id}-pause`);
    } else {
      // Admit the original human objective once. The native task and driver
      // own every subsequent turn; this is never a keep-going instruction.
      await this.adapter.send({ id: `${id}-objective`, kind: 'user',
        source: 'goal-control', content: cmd.objective });
    }
    const snapshot = await this.read();
    this.adapter.emit(this.adapter.session.id, 'goal.snapshot', snapshot);
    return snapshot;
  }

  async waitFor(state) {
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const snapshot = await this.read();
      if (snapshot.goalState === state || state === 'active' && snapshot.goalState === 'complete') {
        this.adapter.emit(this.adapter.session.id, 'goal.snapshot', snapshot);
        return snapshot;
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error(`Unified native ${state} acknowledgement is uncertain; inspect the saved control and execution before retrying`);
  }
}
