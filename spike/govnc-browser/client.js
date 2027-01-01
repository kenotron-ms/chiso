import RFB from './rfb.js';
import {attachInput} from './input.js';
import {attachCursor} from './cursor.js';
const $=id=>document.getElementById(id),surface=$('stream'),base=new URL('./',location.href);
let hostOS='linux';
let clientID='',clientProof='',authToken='',owner='',control,rfb,inputs,cursors,canvas,mode=new URLSearchParams(location.search).get('input')||'polished',viewport={width:1280,height:720},seq=0,painted=0,connected=false,roomState={};
const pending=new Map();
function status(s){$('status').textContent=s}
function socketURL(path){const u=new URL(path,base);u.protocol=location.protocol==='https:'?'wss:':'ws:';return u.href}
function send(type,params){if(control?.readyState!==1)return Promise.resolve({confirmed:false});const id=++seq;return new Promise(resolve=>{pending.set(id,resolve);control.send(JSON.stringify({id,type,params}))})}
function displaySize(){const r=surface.getBoundingClientRect();return{width:Math.round(r.width),height:Math.round(r.height),scale:Math.min(2,Math.max(1,devicePixelRatio))}}
function applyMode(){const mine=owner===clientID;rfb.viewOnly=!mine||mode==='polished';if(inputs){inputs.element.style.pointerEvents=mine&&mode==='polished'?'auto':'none';inputs.element.tabIndex=mine&&mode==='polished'?0:-1}$('polished').setAttribute('aria-checked',mode==='polished');$('stock').setAttribute('aria-checked',mode==='stock')}
function room(m){if(owner===clientID&&m.owner!==clientID)inputs?.release();owner=m.owner;viewport=m.viewport;roomState=m;$('control').textContent=owner===clientID?'Release control':'Take control';$('control').setAttribute('aria-pressed',owner===clientID);status(owner===clientID?'Controlling':'Viewing');applyMode()}
function connect(){
 const channel=control=new WebSocket(socketURL('control?client='+clientID),['chiso-native','bearer.'+authToken,'client.'+clientProof]);
 control.onmessage=e=>{if(channel!==control)return;const m=JSON.parse(e.data);if(m.type==='state'){room(m);return}const resolve=pending.get(m.id);pending.delete(m.id);resolve?.({confirmed:!m.error});if(m.error)status(m.error)};
 control.onclose=()=>{if(channel!==control)return;for(const resolve of pending.values())resolve({confirmed:false});pending.clear();status('Control disconnected')};
 const viewer=rfb=new RFB(surface,socketURL('rfb?client='+clientID),{wsProtocols:['chiso-native','bearer.'+authToken,'client.'+clientProof]});rfb.scaleViewport=true;rfb.resizeSession=false;rfb.showDotCursor=true;rfb.viewOnly=true;
 rfb.addEventListener('connect',()=>{if(rfb!==viewer)return;connected=true;canvas=surface.querySelector('canvas');Object.defineProperties(canvas,{videoWidth:{get:()=>canvas.width},videoHeight:{get:()=>canvas.height}});canvas.parentElement.style.position='relative';
  inputs=attachInput({video:canvas,send,getViewport:()=>viewport,canControl:()=>connected&&owner===clientID&&mode==='polished',hostOS});
  cursors=attachCursor({video:canvas,input:inputs.element,getState:()=>({owner,clientID}),getPointer:()=>inputs.pointer(),getAuth:()=>authToken});
  const d=rfb._display,rect=d.imageRect;d.imageRect=function(...args){painted++;return rect.apply(this,args)};applyMode();status('Viewing')});
 rfb.addEventListener('disconnect',()=>{if(rfb!==viewer)return;inputs?.release();connected=false;control?.close();status('Stream disconnected')});
}
$('login').onsubmit=async e=>{e.preventDefault();const r=await fetch(new URL('login',base),{method:'POST',headers:{'Content-Type':'application/json','X-Prototype-Request':'1'},body:JSON.stringify({password:$('password').value})});if(!r.ok){$('login-status').textContent='Sign-in failed';return}const c=await r.json();hostOS=c.hostOS||'linux';({clientID,clientProof,token:authToken}=c);$('password').value='';$('login').hidden=true;$('browser').hidden=false;connect()};
$('control').onclick=()=>send(owner===clientID?'releaseControl':'takeControl',displaySize());
$('reload').onclick=()=>send('reload',{});$('home').onclick=()=>{send('reset',{});$('menu').hidden=true};
$('navigate').onsubmit=e=>{e.preventDefault();let u=$('url').value.trim();if(!/^[a-z]+:/i.test(u))u='https://'+u;send('navigate',{url:u});canvas?.focus()};
let historyState;
$('back').onclick=()=>{const h=historyState;if(h?.currentIndex>0)send('history',{entryId:h.entries[h.currentIndex-1].id})};
$('forward').onclick=()=>{const h=historyState;if(h?.currentIndex<h?.entries.length-1)send('history',{entryId:h.entries[h.currentIndex+1].id})};
for(const m of ['stock','polished'])$(m).onclick=()=>{inputs?.release();mode=m;applyMode();$('menu').hidden=true};
$('menu-button').onclick=()=>{$('menu').hidden=!$('menu').hidden;$('menu-button').setAttribute('aria-expanded',!$('menu').hidden)};
document.addEventListener('pointerdown',e=>{if(!$('menu').contains(e.target)&&!$('menu-button').contains(e.target))$('menu').hidden=true});
$('details').onclick=()=>{$('diagnostics').hidden=!$('diagnostics').hidden};
$('reconnect').onclick=async()=>{inputs?.release();rfb?.disconnect();control?.close();surface.replaceChildren();for(const resolve of pending.values())resolve({confirmed:false});pending.clear();inputs=null;cursors=null;const r=await fetch(new URL('register',base),{method:'POST',headers:{'X-Prototype-Request':'1'}});if(!r.ok){status('Sign in again');return}const c=await r.json();({clientID,clientProof,token:authToken}=c);connect();$('menu').hidden=true};
let resize;new ResizeObserver(()=>{clearTimeout(resize);if(owner===clientID)resize=setTimeout(()=>send('resize',displaySize()),200)}).observe(surface);
let previousFrames=0,previousAt=performance.now();setInterval(async()=>{if(!authToken||document.hidden)return;try{const r=await fetch(new URL('state',base),{headers:{Authorization:'Bearer '+authToken}});if(!r.ok)return;const s=await r.json();historyState=s.history;const entry=historyState.entries[historyState.currentIndex];$('title').textContent=entry?.title||'Browser';if(document.activeElement!==$('url'))$('url').value=entry?.url||'';$('back').disabled=owner!==clientID||historyState.currentIndex===0;$('forward').disabled=owner!==clientID||historyState.currentIndex===historyState.entries.length-1;$('reload').disabled=owner!==clientID;$('url').disabled=owner!==clientID;const now=performance.now(),fps=(s.frames-previousFrames)/((now-previousAt)/1000);previousFrames=s.frames;previousAt=now;$('diagnostics').textContent=`${s.width} × ${s.height} source pixels\n${fps.toFixed(1)} captured fps\n${mode==='stock'?'Standard RFB input':'Chiso input adapter'}`}catch{}},1000);
window.addEventListener('pagehide',()=>{inputs?.release();rfb?.disconnect();control?.close()});
window.govncSpike={stats:()=>({connected,mode,owner,clientID,viewport,width:canvas?.width,height:canvas?.height,painted,input:inputs?.stats(),cursor:cursors?.state()})};
const supplied=new URLSearchParams(location.hash.slice(1)).get('key');if(supplied){history.replaceState(null,'',location.pathname+location.search);$('password').value=supplied;$('login').requestSubmit()}
