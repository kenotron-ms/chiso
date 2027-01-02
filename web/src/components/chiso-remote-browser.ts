import {LitElement,html,nothing,type PropertyValues} from 'lit';
import {customElement,property,state} from 'lit/decorators.js';
import type RFB from '@novnc/novnc';
import {attachInput} from '../lib/browser/input.js';
import {attachCursor} from '../lib/browser/cursor.js';
import type {BrowserClientState,BrowserTabState} from '../lib/browser/types.js';

@customElement('chiso-remote-browser')
export class ChisoRemoteBrowser extends LitElement {
 @property() endpoint='';
 @property() tabId='';
 @property({attribute:false}) initial?:BrowserTabState;
 @state() private connected=false;
 @state() private error='';
 private room?:BrowserTabState;
 private clientID='';
 private proof='';
 private sequence=0;
 private version=0;
 private attempts=0;
 private control?:WebSocket;
 private rfb?:RFB;
 private input?:ReturnType<typeof attachInput>;
 private cursor?:ReturnType<typeof attachCursor>;
 private surface?:HTMLElement;
 private observer?:ResizeObserver;
 private visibility?:IntersectionObserver;
 private abort?:AbortController;
 private reconnectTimer?:number;
 private resizeTimer?:number;
 private visible=true;
 private firstUpdate=true;
 private pending=new Map<number,{resolve:(v:{confirmed:boolean})=>void;timer:number}>();
 override createRenderRoot(){return this;}
 override connectedCallback(){super.connectedCallback();document.addEventListener('visibilitychange',this.changedVisibility);}
 override firstUpdated(){this.surface=this.querySelector<HTMLElement>('.browser-remote-surface')!;this.observer=new ResizeObserver(this.resize);this.observer.observe(this.surface);this.visibility=new IntersectionObserver(entries=>{const next=entries[0]?.isIntersecting!==false;if(next!==this.visible){this.visible=next;this.changedVisibility();}});this.visibility.observe(this);void this.connect();}
 override updated(changes:PropertyValues){if(this.firstUpdate){this.firstUpdate=false;return;}if((changes.has('endpoint')||changes.has('tabId'))&&this.surface){this.disposeConnection();void this.connect();}}
 override disconnectedCallback(){document.removeEventListener('visibilitychange',this.changedVisibility);this.observer?.disconnect();this.visibility?.disconnect();this.disposeConnection();super.disconnectedCallback();}
 override render(){const problem=this.error||this.room?.error||'';return html`<style>
 chiso-remote-browser{display:flex;position:relative;flex:1;height:100%;width:100%;min-height:0;min-width:0;overflow:hidden;background:var(--ui-surface-raised,var(--ui-surface-base));}
 chiso-remote-browser .browser-remote-surface{position:absolute;inset:0;overflow:hidden;}
 /* noVNC renders pixels; Chiso owns the pointer in both viewing modes. */
 chiso-remote-browser .browser-remote-surface canvas{cursor:default !important;}
 chiso-remote-browser .browser-remote-wait{position:absolute;inset:0;display:grid;place-items:center;background:var(--ui-surface-base);color:var(--ui-text-muted);font-size:var(--ui-text-sm);pointer-events:auto;}
 chiso-remote-browser .browser-remote-error{position:absolute;inset:0;display:flex;flex-direction:column;gap:var(--ui-space-5);justify-content:center;align-items:center;background:var(--ui-surface-base);font-size:var(--ui-text-sm);}
 </style><div class="browser-remote-surface"></div>${(!this.connected||!this.room?.ready)&&!problem?html`<div class="browser-remote-wait" role="status">Working…</div>`:nothing}${problem?html`<div class="browser-remote-error"><span>${problem}</span><chiso-ui-button size="small" @click=${()=>{this.disposeConnection();this.error='';void this.connect();}}>Reconnect</chiso-ui-button></div>`:nothing}`;}
 private url(suffix=''){return `${this.endpoint}/${encodeURIComponent(this.tabId)}${suffix}`;}
 private wsURL(suffix:string){const u=new URL(this.url(suffix),location.href);u.protocol=u.protocol==='https:'?'wss:':'ws:';return u.href;}
 private mine(){return !!this.clientID&&this.room?.owner?.id===this.clientID&&this.connected&&!this.room?.error;}
 private size(){const r=this.surface?.getBoundingClientRect();return {width:Math.round(r?.width||1280),height:Math.round(r?.height||720),scale:Math.max(1,Math.min(2,devicePixelRatio||1))};}
 private emitState(){if(!this.room)return;this.dispatchEvent(new CustomEvent<BrowserClientState>('browser-client-state',{detail:{tab:this.room,clientID:this.clientID,connected:this.connected,error:this.error||undefined},bubbles:true,composed:true}));}
 private async connect(){
  if(!this.isConnected||!this.surface||!this.endpoint||!this.tabId||document.hidden||!this.visible)return;
  const version=++this.version;this.abort=new AbortController();this.room=this.initial;this.error='';
  try {
   // Loading the optional renderer must not block chat or local-browser modules.
   const {default:RemoteFrameBuffer}=await import('@novnc/novnc');
   if(version!==this.version||!this.isConnected)return;
   const platform=/Mac|iPhone|iPad/i.test(navigator.userAgent)?'Mac browser':/Windows/i.test(navigator.userAgent)?'Windows browser':'Web browser';
   const r=await fetch(this.url('/clients'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:platform}),signal:this.abort.signal});
   if(!r.ok){if(r.status===404){this.error='Browser tab closed';this.emitState();return;}throw Error('Browser unavailable');}
   const registration=await r.json() as {clientID:string;clientProof:string;state:BrowserTabState;hostOS:string};if(version!==this.version||!this.isConnected)return;
   this.clientID=registration.clientID;this.proof=registration.clientProof;this.room=registration.state;
   const protocols=['chiso-browser','client.'+this.proof],control=this.control=new WebSocket(this.wsURL('/control?client='+encodeURIComponent(this.clientID)),protocols);
   control.onmessage=e=>{if(version!==this.version||control!==this.control)return;const m=JSON.parse(String(e.data)) as BrowserTabState&{id?:number;error?:string};if(m.type==='state'){const wasMine=this.mine();this.room=m;if(wasMine&&!this.mine())this.input?.release();this.updateInput();this.requestUpdate();this.emitState();return;}const pending=this.pending.get(Number(m.id));if(pending){clearTimeout(pending.timer);this.pending.delete(Number(m.id));pending.resolve({confirmed:!m.error});}if(m.error&&m.error!=='Take control')this.dispatchEvent(new CustomEvent('browser-operation-error',{detail:{error:m.error},bubbles:true,composed:true}));};
   control.onclose=()=>{if(version===this.version)this.retry();};
   const viewer=this.rfb=new RemoteFrameBuffer(this.surface,this.wsURL('/rfb?client='+encodeURIComponent(this.clientID)),{wsProtocols:protocols});viewer.scaleViewport=true;viewer.resizeSession=false;viewer.viewOnly=true;viewer.showDotCursor=false;
   viewer.addEventListener('connect',()=>{if(version!==this.version)return;this.connected=true;this.attempts=0;const canvas=this.surface!.querySelector('canvas');if(canvas){Object.defineProperties(canvas,{videoWidth:{get:()=>canvas.width},videoHeight:{get:()=>canvas.height}});canvas.parentElement!.style.position='relative';this.input=attachInput({video:canvas,send:(type,params)=>this.send(type,params),getViewport:()=>this.room?.viewport||{width:1280,height:720},canControl:()=>this.mine(),hostOS:registration.hostOS});this.cursor=attachCursor({video:canvas,input:this.input.element,getState:()=>({owner:this.room?.owner?.id||'',clientID:this.clientID}),getPointer:()=>this.input?.pointer()||{x:0,y:0},getURL:()=>this.url('/cursor')});}this.updateInput();this.emitState();});
   viewer.addEventListener('disconnect',()=>{if(version===this.version)this.retry();});this.emitState();
  } catch{if(version!==this.version||this.abort?.signal.aborted)return;this.retry();}
 }
 private updateInput(){if(this.input){this.input.element.style.pointerEvents=this.mine()?'auto':'none';this.input.element.tabIndex=this.mine()?0:-1;}}
 async send(type:string,params:Record<string,unknown>):Promise<{confirmed:boolean}>{
  if(this.control?.readyState!==WebSocket.OPEN||this.pending.size>=128)return {confirmed:false};const id=++this.sequence;
  return new Promise(resolve=>{const timer=window.setTimeout(()=>{this.pending.delete(id);resolve({confirmed:false});},8000);this.pending.set(id,{resolve,timer});this.control!.send(JSON.stringify({id,type,params}));});
 }
 async takeControl(){this.error='';return this.send(this.mine()?'releaseControl':'takeControl',this.size());}
 async navigate(url:string){return this.send('navigate',{url});}
 async action(action:string){return this.send(action,{});}
 private readonly resize=()=>{clearTimeout(this.resizeTimer);if(this.mine())this.resizeTimer=window.setTimeout(()=>void this.send('resize',this.size()),160);};
 private readonly changedVisibility=()=>{if(document.hidden||!this.visible){this.disposeConnection();}else if(!this.control){this.error='';void this.connect();}};
 private retry(){this.disposeConnection();if(!this.isConnected||document.hidden||!this.visible)return;this.attempts++;if(this.attempts>6){this.error='Browser unavailable';this.emitState();return;}this.reconnectTimer=window.setTimeout(()=>void this.connect(),Math.min(5000,300*2**(this.attempts-1)));}
 private disposeConnection(){++this.version;clearTimeout(this.reconnectTimer);clearTimeout(this.resizeTimer);this.input?.dispose();this.cursor?.dispose();this.input=undefined;this.cursor=undefined;this.abort?.abort();const control=this.control;this.control=undefined;control?.close();const rfb=this.rfb;this.rfb=undefined;rfb?.disconnect();this.connected=false;this.surface?.replaceChildren();for(const p of this.pending.values()){clearTimeout(p.timer);p.resolve({confirmed:false});}this.pending.clear();}
}
