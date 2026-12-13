import { connect } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';

export class OpenCodeGoalClient {
  constructor(adapter, bridge) {
    this.adapter=adapter;this.bridge=bridge;this.pending=new Map();this.buffer='';
    let cwd=adapter.session.cwd;try{cwd=realpathSync(cwd);}catch{}
    this.path=join(bridge.root,createHash('sha256').update(cwd).digest('hex').slice(0,24)+'.sock');
  }
  async start() {
    this.installingSnapshot=true;
    this.notifications=[];
    const snapshotObservation=this.adapter.reserveOpenCodeGoalObservation();
    const executionObservation=this.adapter.reserveOpenCodeGoalObservation();
    const deadline=Date.now()+10000;
    while(true){
      try{this.socket=await new Promise((resolve,reject)=>{const socket=connect(this.path);socket.once('connect',()=>{socket.removeListener('error',reject);resolve(socket);});socket.once('error',reject);});break;}
      catch(error){if(Date.now()>=deadline)throw new Error(`OpenCode native goal transport is unavailable: ${error.message}`);await new Promise(r=>setTimeout(r,100));}
    }
    this.socket.setEncoding('utf8');
    this.socket.on('error',error=>this.fail(error));
    this.socket.on('close',()=>{this.adapter.openCodeGoalReady=false;this.fail(new Error('OpenCode native goal connection closed; controls were not replayed'));});
    this.socket.on('data',chunk=>{
      this.buffer+=chunk;let index;
      while((index=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,index);this.buffer=this.buffer.slice(index+1);let frame;try{frame=JSON.parse(line);}catch{this.fail(new Error('Malformed native goal event'));return;}
        if(frame.id){const pending=this.pending.get(frame.id);if(!pending)continue;this.pending.delete(frame.id);clearTimeout(pending.timer);frame.error?pending.reject(new Error(frame.error)):pending.resolve(frame.result);}
        else if(frame.type==='goal'||frame.type==='event'){
          const item={frame,observation:this.adapter.reserveOpenCodeGoalObservation()};
          if(this.installingSnapshot)this.notifications.push(item);else this.deliver(item);
        }
      }
    });
    try {
      const current=await this.call('watch');
      this.bridge.pid=current.pid;
      this.adapter.observeOpenCodeGoal(current.goal,undefined,snapshotObservation);
      if(current.execution)this.adapter.observeOpenCodeExecution(current.execution,executionObservation);
      this.installingSnapshot=false;
      for(const item of this.notifications)this.deliver(item);
      this.notifications=[];
      this.adapter.openCodeGoalReady=true;
      return current;
    } catch(error) {
      this.installingSnapshot=false;this.notifications=[];this.socket.destroy();throw error;
    }
  }
  deliver({frame,observation}) {
    if(frame.type==='goal')this.adapter.observeOpenCodeGoal(frame.event.data.goal,frame.event,observation);
    else this.adapter.observeOpenCodeExecution(frame.event,observation);
  }
  call(op,values={}) {
    if(!this.socket||this.socket.destroyed)throw new Error('Native goal transport is not attached');
    const id=randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('Native goal acknowledgement is uncertain; inspect before retrying'));},30000);
      this.pending.set(id,{resolve,reject,timer});
      this.socket.write(JSON.stringify({id,token:this.bridge.token,op,sessionId:this.adapter.session.nativeId,...values})+'\n');
    });
  }
  fail(error){for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(error);}this.pending.clear();}
  close(){this.fail(new Error('Native goal observer detached'));this.socket?.destroy();}
}
