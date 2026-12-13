// Runs INSIDE the owned OpenCode process. Only native command/RPC/event
// transport lives here. OpenCode's built-in goal plugin owns its entire loop.
import { createServer } from 'node:net';
import { createHash, timingSafeEqual } from 'node:crypto';
import { chmodSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const definition = { id: 'opencode.goal', methods: { get: {
  input: { type: 'object', properties: { sessionID: { type: 'string' } }, required: ['sessionID'] },
  output: {},
} }, events: { changed: { schema: {} } } };
const eventTypes = ['session.execution.started','session.execution.succeeded','session.execution.interrupted','session.execution.failed',
  'session.text.delta','session.reasoning.delta','session.tool.input.started','session.tool.called','session.tool.success','session.tool.failed'];

export default {
  id: 'chiso.native-goal-transport',
  async setup(ctx) {
    const root = process.env.CHISO_OPENCODE_GOAL_SOCKET_ROOT;
    const token = process.env.CHISO_OPENCODE_GOAL_TOKEN;
    if (!root || !token) throw new Error('The native goal transport has no owning Chiso runtime');
    const path = join(root, createHash('sha256').update(ctx.location.directory).digest('hex').slice(0,24)+'.sock');
    const goal = ctx.rpc(definition);
    const clients = new Map();
    const executions = new Map();
    const controller = new AbortController();
    const send = (socket, value) => { if (!socket.destroyed) socket.write(JSON.stringify(value)+'\n'); };
    const publish = (sessionID, value) => {
      for (const [socket, watched] of clients) if (watched === sessionID) send(socket,value);
    };
    const server = createServer(socket => {
      socket.setEncoding('utf8');
      clients.set(socket, null);
      let buffer = '';
      socket.on('close',()=>clients.delete(socket));
      socket.on('error',()=>{});
      socket.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > 32768) { socket.destroy(); return; }
        let index;
        while ((index=buffer.indexOf('\n'))>=0) {
          const line=buffer.slice(0,index);buffer=buffer.slice(index+1);
          void (async()=>{
            let request;
            try {
              request=JSON.parse(line);
              if (typeof request.token !== 'string' || Buffer.byteLength(request.token)!==Buffer.byteLength(token) ||
                  !timingSafeEqual(Buffer.from(request.token),Buffer.from(token))) throw new Error('Invalid native transport owner');
              if (typeof request.sessionId !== 'string' || !request.sessionId.startsWith('ses_')) throw new Error('Exact native session required');
              const session=await ctx.session.get({sessionID:request.sessionId});
              if (session.location?.directory !== ctx.location.directory) throw new Error('The native session moved out of this project');
              if(request.op==='interrupt'){
                const execution=executions.get(request.sessionId);
                if(!request.expectedExecutionId||execution?.type!=='session.execution.started'||execution.id!==request.expectedExecutionId)
                  throw new Error('The native execution ended or changed; no interrupt was sent');
                const result=await ctx.session.interrupt({sessionID:request.sessionId});
                send(socket,{id:request.id,result});return;
              }
              // Subscribe before the read so a native completion during it
              // reaches the client's ordered initial-snapshot buffer.
              if (request.op==='watch') clients.set(socket,request.sessionId);
              const current=await goal.get({sessionID:request.sessionId});
              if (request.op==='watch') {
                send(socket,{id:request.id,result:{goal:current,session,pid:process.pid,execution:executions.get(request.sessionId)}});
                return;
              }
              if (request.op==='read') { send(socket,{id:request.id,result:{goal:current,session,pid:process.pid,execution:executions.get(request.sessionId)}});return; }
              if (request.op!=='control') throw new Error('Unsupported native goal operation');
              if (request.action==='clear'&&!current&&!request.expected) {
                send(socket,{id:request.id,result:{goal:current,session}});return;
              }
              if (current && (request.expected?.id!==current.id || request.expected?.updatedAt!==current.updatedAt))
                throw new Error('Native goal changed; no command was sent');
              if (!current && request.expected) throw new Error('Native goal was cleared; no command was sent');
              let text;
              if (request.action==='set' || request.action==='resume'&&!current) {
                text=request.objective;
                if (typeof text!=='string'||!text.trim()||['pause','resume','clear'].includes(text.trim().toLowerCase()))
                  throw new Error('Choose a nonreserved native goal condition');
                if(request.paused) throw new Error('OpenCode cannot install a new objective paused; keep it as a proposal until explicit Start');
                // The pinned native parser removes one outer quote pair.
                // Encode that layer so literal quotes in the filed objective
                // survive unchanged; this is a command argument, not a prompt.
                text="'"+text+"'";
              } else if (['pause','resume','clear'].includes(request.action)) text=request.action;
              else throw new Error('Unsupported native goal control');
              // This executes OpenCode's real command, never a model prompt.
              await ctx.session.command({sessionID:request.sessionId,name:'goal',text});
              send(socket,{id:request.id,result:{goal:await goal.get({sessionID:request.sessionId}),session:await ctx.session.get({sessionID:request.sessionId})}});
            } catch(error) { send(socket,{id:request?.id,error:error.message||String(error)}); }
          })();
        }
      });
    });
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});
    chmodSync(path,0o600);
    // The only loops here consume authenticated native observations.
    const goals=(async()=>{for await(const event of goal.events.subscribe('changed',{signal:controller.signal}))
      publish(event.data.sessionID,{type:'goal',event});})();
    const events=(async()=>{for await(const event of ctx.event.subscribe({types:eventTypes,signal:controller.signal})){
      if(event.type.startsWith('session.execution.'))executions.set(event.data.sessionID,event);
      publish(event.data.sessionID,{type:'event',event});
    }})();
    void goals.catch(()=>{});void events.catch(()=>{});
    return async()=>{
      controller.abort();
      for(const socket of clients.keys())socket.destroy();
      await new Promise(resolve=>server.close(resolve));
      try{unlinkSync(path);}catch{}
    };
  },
};
