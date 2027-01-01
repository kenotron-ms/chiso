import {attachCursor} from './cursor.js';
import {attachInput} from './input.js';
let clientID='',clientProof='',owner=null;
const $=id=>document.getElementById(id),video=$('video');
let authToken,control,media,peer,settings,viewport={width:1280,height:720},sequence=0,signedIn=false,moves=null,scheduled=false;
const pending=new Map();
function status(s){$('status').textContent=s;}
function finishPending(id,result){const p=pending.get(id);if(!p)return;pending.delete(id);p.resolve(result);return p.at;}
function send(type,params){
 if(control?.readyState!==WebSocket.OPEN){status('Control disconnected');return Promise.resolve({confirmed:false});}
 const now=performance.now();for(const [id,p] of pending)if(now-p.at>10000)finishPending(id,{confirmed:false});
 const id=++sequence;return new Promise(resolve=>{pending.set(id,{at:now,resolve});control.send(JSON.stringify({id,type,params}));});
}
const base=new URL('./',location.href);
function socket(path){const u=new URL(path,base);u.protocol=location.protocol==='https:'?'wss:':'ws:';return new WebSocket(u,["chiso-native","bearer."+authToken,"client."+clientProof]);}
function connect(){
 control=socket('control?client='+clientID);control.onmessage=e=>{const m=JSON.parse(e.data);const at=finishPending(m.id,{confirmed:!m.error});if(m.error)status(m.error);else if(at)$('delay').textContent=`Input ack ${Math.round(performance.now()-at)} ms`;};control.onclose=()=>{for(const id of pending.keys())finishPending(id,{confirmed:false});status('Control disconnected');};
 status('Connecting live WebRTC…');const pc=peer=new RTCPeerConnection({iceServers:[]});const signal=media=socket('media?client='+clientID);
 pc.ontrack=e=>{video.srcObject=e.streams[0];video.play().catch(()=>{});};
 pc.onconnectionstatechange=()=>{if(pc.connectionState==='connected')status(owner===clientID?'Controlling':'Viewing');else if(pc.connectionState==='failed')status('Check the private-network connection');};
 signal.onmessage=async e=>{try{const m=JSON.parse(e.data);if(m.type==='state'){updateRoom(m);return;}if(m.type==='error'){status(m.message);return;}if(signal!==media)return;settings=m.settings;viewport=m.viewport;await pc.setRemoteDescription({type:'offer',sdp:m.sdp});await pc.setLocalDescription(await pc.createAnswer());if(pc.iceGatheringState!=='complete')await new Promise(resolve=>{pc.addEventListener('icegatheringstatechange',()=>{if(pc.iceGatheringState==='complete')resolve();});});signal.send(JSON.stringify({type:'answer',sdp:pc.localDescription.sdp}));}catch(e){status('WebRTC connection failed');console.error(e);}};
 signal.onclose=()=>{pc.close();if(!document.hidden)status('Stream disconnected');};
}
$('login').onsubmit=async e=>{
 e.preventDefault();const r=await fetch(new URL('login',base),{method:'POST',headers:{'Content-Type':'application/json','X-Prototype-Request':'1'},body:JSON.stringify({password:$('password').value})});
 if(!r.ok){status('Sign-in failed');return;}const credentials=await r.json();authToken=credentials.token;clientID=credentials.clientID;clientProof=credentials.clientProof;$('password').value='';$('login').hidden=true;$('browser').hidden=false;signedIn=true;connect();
};
video.onplaying=()=>status(owner===clientID?'Controlling':'Viewing');
$('reset').onclick=()=>send('reset',{});
function displaySize(){const r=video.getBoundingClientRect();return{width:Math.round(r.width),height:Math.round(r.height),scale:Math.min(2,Math.max(1,window.devicePixelRatio||1))};}
function updateRoom(m){const previous=owner;owner=m.owner;viewport=m.viewport;$('control').disabled=false;$('reset').disabled=owner!==clientID;$('control').textContent=owner===clientID?'Release control':'Take control';if(previous===clientID&&owner!==clientID)inputs.release();inputs.element.style.pointerEvents=owner===clientID?'auto':'none';inputs.element.tabIndex=owner===clientID?0:-1;status(owner===clientID?'Controlling':'Viewing');}
$('control').onclick=()=>send(owner===clientID?'releaseControl':'takeControl',displaySize());
let resizeTimer;function reportDisplay(){clearTimeout(resizeTimer);if(owner===clientID)resizeTimer=setTimeout(()=>send('resize',displaySize()),200);}
new ResizeObserver(reportDisplay).observe(video);window.addEventListener('resize',reportDisplay);
let dpiQuery;function watchDpi(){dpiQuery?.removeEventListener('change',dpiChanged);dpiQuery=matchMedia(`(resolution: ${devicePixelRatio}dppx)`);dpiQuery.addEventListener('change',dpiChanged);}function dpiChanged(){reportDisplay();watchDpi();}watchDpi();
const inputs=attachInput({video,send,getViewport:()=>viewport,canControl:()=>owner===clientID});
const cursors=attachCursor({video,input:inputs.element,getState:()=>({owner,clientID}),getPointer:()=>inputs.pointer(),getAuth:()=>authToken});
document.addEventListener('visibilitychange',()=>{if(!signedIn)return;if(document.hidden){inputs.release();media?.close();control?.close();}else connect();});
window.addEventListener('pagehide',()=>{inputs.release();media?.close();control?.close();});
window.liveSpike={stats:()=>({width:video.videoWidth,height:video.videoHeight,frames:video.getVideoPlaybackQuality().totalVideoFrames,currentTime:video.currentTime,connection:peer?.connectionState,settings,viewport,devicePixelRatio:window.devicePixelRatio,owner,clientID,input:inputs.stats(),cursor:cursors.state()})};

const supplied=new URLSearchParams(location.hash.slice(1)).get('key');
if(supplied){history.replaceState(null,'',location.pathname+location.search);$('password').value=supplied;$('login').requestSubmit();}
