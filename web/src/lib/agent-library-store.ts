import { apiPath } from './base-path.js';
import { remoteChatPath } from './remote-chat-routes.js';
import type { SDKHarnessName } from './sdk-chats.js';

export interface AgentOperation { id:string; kind:string; state:string; authConfirmed?:boolean; workspace?:string; pane?:number; error?:string; commandRequested?:boolean; ptyKnown?:boolean; ptyAlive?:boolean; outputAvailable?:boolean; canRestartAuth?:boolean }
export interface AgentRecovery { code:string; title:string; message:string; actions:{kind:string;label:string}[] }
export interface LibraryAgent {
  id:string; name:string; installation:'unknown'|'absent'|'present'; enabled:boolean;
  auth:string; runtime:string; revision:number; ready?:boolean; checking?:boolean;
  version?:string; latestVersion?:string; updateError?:string; updateTarget?:string; updateAvailable:boolean; uncertainty?:string; error?:string;
  operation?:AgentOperation;
  recovery?:AgentRecovery;
}
export interface AgentChoice { harness:SDKHarnessName; provider:'openai'|'anthropic'|'github'|'configured' }
export interface AgentFavorite { id:string; harness:string; state:string; stage:string; error?:string }
interface Snapshot { agents:LibraryAgent[]; choices?:AgentChoice[]; epoch?:string; sequence?:number; full?:boolean; favorite?:AgentFavorite|null }

// One authoritative metadata subscription per host, shared by every surface.
// Catalog/model requests remain selected-only in the consuming controls.
class AgentLibraryStore {
  agents:LibraryAgent[] = [];
  ready = false;
  choices?:AgentChoice[];
  favorite?:AgentFavorite|null;
  connectionError='';
  connectionAuthRequired=false;
  private listeners = new Set<() => void>();
  private source?:EventSource;
  private pending?:Promise<void>;
  private optionsPending?:Promise<AgentChoice[]>;
  private retry?:number;
  private epoch = '';
  private sequence = 0;
  private seenEpochs = new Set<string>();
  constructor(readonly host:string) {}
  get availabilityKey():string {
    return JSON.stringify([this.choices,this.agents.map(a=>[a.id,a.installation,a.enabled,!!a.uncertainty,a.ready,a.auth,a.checking,a.operation?.kind,a.operation?.state,a.operation?.authConfirmed])]);
  }
  subscribe(listener:()=>void):()=>void {
    this.listeners.add(listener);
    if(this.listeners.size===1){
      window.addEventListener('focus',this.wake);
      document.addEventListener('visibilitychange',this.visibility);
      this.connect(); void this.refresh();
    }
    return ()=>{
      this.listeners.delete(listener);
      if(!this.listeners.size){this.source?.close();this.source=undefined;window.clearTimeout(this.retry);window.removeEventListener('focus',this.wake);document.removeEventListener('visibilitychange',this.visibility);}
    };
  }
  private visibility=():void=>{
    if(document.hidden){this.source?.close();this.source=undefined;}
    else this.wake();
  };
  private wake=():void=>{this.connect();void this.refresh();};
  private connect():void {
    // Local state rides the app's existing chat-name event stream. Keep the
    // dedicated stream only for remote hosts, which have no local app channel.
    if(!this.host)return;
    if(this.source||document.hidden||!this.listeners.size)return;
    const source=new EventSource(apiPath(remoteChatPath(this.host,'/api/ai/library/events')));
    this.source=source;
    source.onmessage=event=>{
      if(this.source!==source)return;
      try{this.adopt(JSON.parse(event.data) as Snapshot);}catch{/* Retain the last authoritative snapshot. */}
    };
    source.onerror=()=>{
      if(this.source===source){this.setConnectionError('The connection to Chiso was interrupted. Your setup and running agents are kept.');window.clearTimeout(this.retry);this.retry=window.setTimeout(()=>void this.refresh(),2000);}
    };
  }
  connectionInterrupted():void {this.setConnectionError('The connection to Chiso was interrupted. Your setup and running agents are kept.');}
  adopt(snapshot:Snapshot):void {
    if(!Array.isArray(snapshot.agents))return;
    if(snapshot.epoch){
      if(snapshot.epoch!==this.epoch){
        if(this.seenEpochs.has(snapshot.epoch))return;
        this.epoch=snapshot.epoch;this.seenEpochs.add(snapshot.epoch);this.sequence=0;
      }
      if((snapshot.sequence||0)<this.sequence)return;
      this.sequence=snapshot.sequence||0;
    }
    const rows=new Map(this.agents.map(a=>[a.id,a]));
    if(snapshot.full)rows.clear();
    for(const a of snapshot.agents)rows.set(a.id,a);
    const next=[...rows.values()];
    const changed=JSON.stringify(next)!==JSON.stringify(this.agents)||JSON.stringify(snapshot.choices)!==JSON.stringify(this.choices)||JSON.stringify(snapshot.favorite)!==JSON.stringify(this.favorite)||!this.ready||!!this.connectionError;
    this.connectionError='';
    this.connectionAuthRequired=false;
    this.agents=next;this.ready=true;
    if(snapshot.choices)this.choices=snapshot.choices;
    if('favorite' in snapshot)this.favorite=snapshot.favorite;
    if(changed)for(const listener of this.listeners)listener();
  }
  private setConnectionError(message:string,authRequired=false):void {
    if(this.connectionError===message&&this.connectionAuthRequired===authRequired)return;
    this.connectionError=message;this.connectionAuthRequired=authRequired;for(const listener of this.listeners)listener();
  }
  startOptions():Promise<AgentChoice[]> {
    if(this.ready&&this.choices)return Promise.resolve(this.choices);
    if(this.optionsPending)return this.optionsPending;
    this.optionsPending=(async()=>{
      try{
        const response=await fetch(apiPath(remoteChatPath(this.host,'/api/sdk-chat-start-options')),{cache:'no-store'});
        if(!response.ok)throw Object.assign(Error((await response.text()).trim()||'Available agents could not be loaded'),{status:response.status});
        const options=await response.json() as AgentChoice[];
        return this.choices||options;
      }finally{this.optionsPending=undefined;}
    })();
    return this.optionsPending;
  }
  refresh():Promise<void> {
    if(this.pending)return this.pending;
    this.pending=(async()=>{
      try{
        const response=await fetch(apiPath(remoteChatPath(this.host,'/api/ai/library')),{cache:'no-store'});
        if(response.ok)this.adopt(await response.json() as Snapshot);
        else this.setConnectionError(response.status===401||response.status===403?'Reconnect to Chiso to continue managing your agents.':'Chiso couldn’t refresh agent status. Your last known settings are kept.',response.status===401||response.status===403);
      }catch{this.setConnectionError('Chiso couldn’t be reached. Your setup and running agents are kept.');}
      finally{this.pending=undefined;}
    })();
    return this.pending;
  }
}
const hosts=new Map<string,AgentLibraryStore>();
export function agentLibraryFor(host=''):AgentLibraryStore {
  let value=hosts.get(host);
  if(!value){value=new AgentLibraryStore(host);hosts.set(host,value);}
  return value;
}
export const agentLibrary=agentLibraryFor();
