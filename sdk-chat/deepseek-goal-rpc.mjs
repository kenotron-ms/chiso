// Transport adapter for the installed native DeepSeek goal service/driver.
// There is no goal policy, continuation prompt, timer or execution loop here.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { HarnessSdkJsonRpcServer } from '@deepseek-ai/dsh-sdk-jsonrpc-server';
import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol';

export const name = 'chiso-deepseek-native-goal-transport';
export const inject = ['agents', 'goals', 'sessions'];
const require = createRequire(import.meta.url);

export function apply(ctx, config = {}) {
  const pkg = JSON.parse(readFileSync(require.resolve('@deepseek-ai/dsh-sdk-jsonrpc-server/package.json'), 'utf8'));
  if (pkg.version !== '0.2.0-rc.2') throw new Error('This DeepSeek SDK version has not been qualified for native goal transport');
  const transport = new JsonRpcLineTransport(process.stdin, process.stdout);
  const server = new HarnessSdkJsonRpcServer(ctx, transport, { maxTokensAsSuccess: config.maxTokensAsSuccess });
  // The upstream SDK exports its server but not a session-open operation.
  // Bind this source-pinned native owner; fail closed if its shape changes.
  if (typeof server.getOrCreateSession !== 'function' || !(server.sessions instanceof Map))
    throw new Error('DeepSeek native SDK session owner changed; goal transport is unsupported');
  let initialized = false;
  let configuration;
  const opened = new Set();
  const snapshot = agent => ({ goal: ctx.goals.get(agent) || null, running: agent.status === 'running' });
  const publish = agent => {
    if (opened.has(String(agent.id))) transport.notify('goal.snapshot', { sessionId: String(agent.id), ...snapshot(agent) });
  };
  ctx.on('goal/changed', ({ agent }) => publish(agent));
  ctx.on('goal/activation-changed', ({ agent }) => { if (agent) publish(agent); });
  ctx.on('agent/status', ({ agent }) => publish(agent));
  ctx.on('agent/error', ({ agent, error }) => {
    if (opened.has(String(agent.id))) transport.notify('goal.error', {sessionId:String(agent.id),message:error?.message || 'Native DeepSeek model request failed'});
  });
  ctx.on('session/event', (session, event) => {
    if (event.type === 'user/message' || event.type === 'goal/change') {
      const agent = ctx.agents.get(session.id);
      if (agent) publish(agent);
    }
  });

  async function open(params) {
    if (!initialized || typeof params.sessionId !== 'string' || params.sessionId.length > 200 || !params.sessionId)
      throw new Error('An initialized exact native session is required');
    if (!opened.has(params.sessionId)) {
      if (params.resume) {
        // Native resume restores the session log and deliberately leaves any
        // retained goal disarmed. It never receives a replacement prompt.
        const handle = await ctx.agents.resume({ resumeSessionId: params.sessionId,
          agentOptions: { provider: configuration.provider, model: configuration.model,
            ...(configuration.reasoningEffort ? { reasoningEffort: configuration.reasoningEffort } : {}) } });
        server.sessions.set(params.sessionId, { handle });
      } else await server.getOrCreateSession(params.sessionId);
      opened.add(params.sessionId);
    }
    const agent = ctx.agents.get(params.sessionId);
    if (!agent || String(agent.session.id) !== params.sessionId) throw new Error('Native DeepSeek session owner is unavailable');
    return agent;
  }

  transport.onRequest(async (method, params = {}) => {
    if (method === 'initialize') {
      await ctx.get('loader')?.await();
      const result = await server.handleRequest(method, params);
      configuration = params;
      initialized = true;
      return { ...result, nativeGoals: { service: 'dsh-goal', driver: 'dsh-goal-round-driver', version: pkg.version } };
    }
    if (method === 'goal/open') {
      const agent = await open(params);
      return snapshot(agent);
    }
    if (method === 'goal/get' || method === 'goal/control') {
      if (!opened.has(params.sessionId)) throw new Error('Open the exact native session before goal control');
      const agent = ctx.agents.get(params.sessionId);
      if (!agent) throw new Error('The native goal agent is no longer live');
      if (method === 'goal/get') return snapshot(agent);
      let goal = ctx.goals.get(agent);
      if (params.action === 'clear' && !goal && !params.ref) return snapshot(agent);
      if (params.action === 'set') {
        if (goal && goal.phase !== 'complete') {
          if (goal.id !== params.ref?.id || goal.revision !== params.ref?.revision)
            throw new Error('Native goal changed before edit');
          goal = ctx.goals.edit(agent, params.ref, { objective: params.objective });
        } else {
          goal = ctx.goals.create(agent, { objective: params.objective });
        }
        if (params.paused && goal.phase === 'active') ctx.goals.pause(agent, { id: goal.id, revision: goal.revision });
        else if (!params.paused && goal.activation === 'disarmed' && ['active', 'paused', 'blocked'].includes(goal.phase))
          ctx.goals.resume(agent, { id: goal.id, revision: goal.revision });
      } else {
        if (!goal || goal.id !== params.ref?.id || goal.revision !== params.ref?.revision)
          throw new Error('Native goal changed before control');
        if (!['pause', 'resume', 'clear'].includes(params.action)) throw new Error('Unsupported native goal control');
        ctx.goals[params.action](agent, params.ref);
      }
      await ctx.sessions.flush(agent.session);
      return snapshot(agent);
    }
    const result = await server.handleRequest(method, params);
    if (method === 'shutdown') setImmediate(async () => {
      await transport.flush();
      await ctx.root.fiber.dispose();
      process.exit(0);
    });
    return result;
  });
  ctx.effect(() => {
    transport.start();
    return async () => { await server.shutdown(); transport.close(); };
  }, 'chiso.native-goal-transport');
}
