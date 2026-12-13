import { apiPath } from './base-path.js';
import { browserStorageKey } from './browser-storage.js';

export interface RuntimeStatus { harness:string; scope:string; state:string; activeChats:number; activeChatsExact:boolean; activeChatIds?:string[]; instanceId?:string; health?:string; lifecycleSettled?:boolean }
interface RecoveryState { target:string; baseline?:string; pending:boolean; uncertain:boolean; error:string; result:string; status?:RuntimeStatus }
const storageKey=browserStorageKey('runtime-recovery:local:v1');
function runtimeBaseline(status?:RuntimeStatus):string|undefined {
  return status?.instanceId||((status?.state==='stopped'||status?.state==='not-started')?'':undefined);
}
export async function readRuntime(id:string):Promise<RuntimeStatus> {
  const response=await fetch(apiPath('/api/ai/agents/runtimes'),{cache:'no-store',signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw Error('Impact unavailable');
  const value=(await response.json() as {agents:RuntimeStatus[]}).agents.find(row=>row.harness===id);
  if(!value||value.scope!=='shared')throw Error('Externally managed runtime');
  if(value.lifecycleSettled===false)throw Error('Runtime change in progress');
  if(runtimeBaseline(value)===undefined)throw Error('Runtime identity unavailable');
  return value;
}

// Own the in-flight request outside Settings. Closing a component cannot discard
// its outcome guard or enable a second restart. A reload restores uncertainty,
// never replays the request, and only offers observation of the saved baseline.
class RuntimeRecovery {
  private current:RecoveryState={target:'',pending:false,uncertain:false,error:'',result:''};
  get state():RecoveryState {return {...this.current};}
  private listeners=new Set<()=>void>();
  constructor() {
    try {
      const saved=JSON.parse(sessionStorage.getItem(storageKey)||'null') as {target?:string;baseline?:string}|null;
      if(saved?.target&&['codex','claude','copilot','pi','opencode','deepseek','antigravity'].includes(saved.target))this.current={target:saved.target,baseline:typeof saved.baseline==='string'?saved.baseline:undefined,pending:false,uncertain:true,error:'Restart unconfirmed',result:''};
    }catch{/* The live page still retains the operation when storage is unavailable. */}
  }
  subscribe(listener:()=>void):()=>void {this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  private changed():void {
    this.current={...this.current};
    try {
      if(this.current.pending||this.current.uncertain)sessionStorage.setItem(storageKey,JSON.stringify({target:this.current.target,baseline:this.current.baseline}));
      else sessionStorage.removeItem(storageKey);
    }catch{/* Settings remounts still share the live operation in memory. */}
    for(const listener of this.listeners)listener();
  }
  clearSettled():void {
    if(this.current.pending||this.current.uncertain)return;
    this.current={target:'',pending:false,uncertain:false,error:'',result:''};this.changed();
  }
  private async observe():Promise<boolean> {
    const status=await readRuntime(this.current.target);this.current.status=status;
    if(this.current.baseline!==undefined&&status.instanceId&&status.instanceId!==this.current.baseline&&status.state==='running'&&status.health==='responsive'){
      this.current.uncertain=false;this.current.error='';
      this.current.result='Runtime replaced · Responding';
      return true;
    }
    // A stable backend snapshot can settle an unverified attempt as failure.
    // A new attempt still needs a fresh human confirmation bound to that scope;
    // a delayed original request cannot replace a newer instance through its fence.
    if(status.lifecycleSettled===true){
      this.current.uncertain=false;this.current.result='';
      this.current.error=status.state==='stopped'||status.state==='not-started'
        ?'Runtime stopped'
        :status.instanceId===this.current.baseline
          ?'Runtime unchanged'
          :'Recovery unverified';
    }
    return false;
  }

  async restart(target:string,status?:RuntimeStatus):Promise<boolean> {
    if(this.current.pending||this.current.uncertain)return false;
    const baseline=runtimeBaseline(status);
    if(baseline===undefined){this.current.error='Check runtime impact';this.changed();return false;}
    // A successful status read with no process is a known empty baseline;
    // an unavailable status read remains genuinely unknown.
    this.current={target,baseline,pending:true,uncertain:true,error:'',result:''};this.changed();
    try {
      const response=await fetch(apiPath(`/api/ai/agents/${target}/runtime/force-restart`),{method:'POST',headers:{'Content-Type':'application/json','X-Chiso-Connection-Request':'1'},body:JSON.stringify({confirmed:true,expectedInstanceId:this.current.baseline}),signal:AbortSignal.timeout(90000)});
      if(!response.ok){
        // Only a completed backend response settles a failed operation. A
        // gateway may return 502/504 while the original request is still live.
        this.current.uncertain=response.headers.get('X-Chiso-Runtime-Outcome')!=='failed';
        throw Error(this.current.uncertain?'Restart unconfirmed':response.status===409?'Runtime changed · Check impact again':'Restart failed · Check impact again');
      }
      const result=await response.json() as {previousInstanceId?:string};
      if(typeof result.previousInstanceId==='string')this.current.baseline=result.previousInstanceId;
      if(!await this.observe())throw Error(this.current.error||'Restart unconfirmed');
      return true;
    }catch(error){this.current.error=this.current.uncertain?'Restart unconfirmed':error instanceof Error?error.message:'Restart failed';return false;}
    finally{this.current.pending=false;this.changed();}
  }
  async check():Promise<boolean> {
    if(this.current.pending||!this.current.target)return false;
    this.current.pending=true;this.changed();
    try {
      if(!await this.observe()){if(this.current.uncertain)this.current.error='Restart unconfirmed';return false;}
      return true;
    }catch{this.current.error='Runtime status unavailable';return false;}
    finally{this.current.pending=false;this.changed();}
  }
}
export const runtimeRecovery=new RuntimeRecovery();
