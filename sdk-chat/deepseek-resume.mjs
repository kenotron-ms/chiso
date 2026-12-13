// Keep the vendor SDK transport; supply its missing existing-session open seam.
import { HarnessSdkJsonRpcServer } from '@deepseek-ai/dsh-sdk-jsonrpc-server';
import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol';

export const name = 'chiso-deepseek-session-resume';
export const inject = ['agents'];

export function apply(ctx, config) {
  const sessionId = config.sessionId;
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 200 ||
      typeof ctx.agents.resume !== 'function' ||
      typeof HarnessSdkJsonRpcServer.prototype.createSession !== 'function')
    throw new Error('Native DeepSeek session resume is unavailable');
  class ResumingServer extends HarnessSdkJsonRpcServer {
    async createSession(id) {
      if (id !== sessionId) return super.createSession(id);
      if (!(this.sessions instanceof Map)) throw new Error('Native DeepSeek session ownership is unavailable');
      // Native resume restores the same log and leaves retained goals disarmed.
      // This runs only for the explicit new prompt; no historical input is sent.
      const handle = await ctx.agents.resume({ resumeSessionId: id, agentOptions: {
        provider: this.provider, model: this.model,
        ...(this.reasoningEffort === undefined ? {} : { reasoningEffort: this.reasoningEffort }),
        ...(this.maxTokens === undefined ? {} : { maxTokens: this.maxTokens }),
      } });
      const agent = ctx.agents.get(id);
      if (!agent || String(agent.session.id) !== id) throw new Error('Native DeepSeek session owner changed during resume');
      const record = { handle };
      this.sessions.set(id, record);
      return record;
    }
  }
  const transport = new JsonRpcLineTransport(process.stdin, process.stdout);
  const server = new ResumingServer(ctx, transport, {});
  let exitTask;
  transport.onRequest(async (method, params) => {
    if (method === 'initialize') await ctx.get('loader')?.await();
    const result = await server.handleRequest(method, params);
    if (method === 'shutdown') setImmediate(() => {
      exitTask ??= (async () => {
        await Promise.allSettled([Promise.resolve().then(() => transport.flush())]);
        await Promise.allSettled([Promise.resolve().then(() => ctx.root.fiber.dispose())]);
        process.exit(0);
      })();
    });
    return result;
  });
  ctx.effect(() => {
    transport.start();
    return async () => { await server.shutdown(); transport.close(); };
  }, 'chiso.sdk-session-resume');
}
