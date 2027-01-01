const $=id=>document.getElementById(id),video=$('video');
let authToken,control,media,peer,settings,viewport={width:1280,height:720},sequence=0,signedIn=false,moves=null,scheduled=false;
const pending=new Map();
const boundedPending=()=>{const now=performance.now();for(const [id,at] of pending)if(now-at>10000)pending.delete(id);};
function status(s){$('status').textContent=s;}
function send(type,params){
 if(document.hidden||control?.readyState!==WebSocket.OPEN){status('Control disconnected');return;}
 boundedPending();const id=++sequence;pending.set(id,performance.now());control.send(JSON.stringify({id,type,params}));
}
const base=new URL('./',location.href);
function socket(path){const u=new URL(path,base);u.protocol=location.protocol==='https:'?'wss:':'ws:';return new WebSocket(u,["chiso-native","bearer."+authToken]);}
function connect(){
 control=socket('control');control.onmessage=e=>{const m=JSON.parse(e.data);const at=pending.get(m.id);pending.delete(m.id);if(m.error)status(m.error);else if(at)$('delay').textContent=`Input ack ${Math.round(performance.now()-at)} ms`;};control.onclose=()=>status('Control disconnected');
 status('Connecting live WebRTC…');const pc=peer=new RTCPeerConnection({iceServers:[]});const signal=media=socket('media');
 pc.ontrack=e=>{video.srcObject=e.streams[0];video.play().catch(()=>{});};
 pc.onconnectionstatechange=()=>{if(pc.connectionState==='connected')status('Live WebRTC');else if(pc.connectionState==='failed')status('Check the private-network connection');};
 signal.onmessage=async e=>{try{const m=JSON.parse(e.data);if(m.type==='error'){status(m.message);return;}if(signal!==media)return;settings=m.settings;viewport=m.viewport;await pc.setRemoteDescription({type:'offer',sdp:m.sdp});await pc.setLocalDescription(await pc.createAnswer());if(pc.iceGatheringState!=='complete')await new Promise(resolve=>{pc.addEventListener('icegatheringstatechange',()=>{if(pc.iceGatheringState==='complete')resolve();});});signal.send(JSON.stringify({type:'answer',sdp:pc.localDescription.sdp}));}catch(e){status('WebRTC connection failed');console.error(e);}};
 signal.onclose=()=>{pc.close();if(!document.hidden)status('Stream disconnected');};
}
$('login').onsubmit=async e=>{
 e.preventDefault();const r=await fetch(new URL('login',base),{method:'POST',headers:{'Content-Type':'application/json','X-Prototype-Request':'1'},body:JSON.stringify({password:$('password').value})});
 if(!r.ok){status('Sign-in failed');return;}authToken=(await r.json()).token;$('password').value='';$('login').hidden=true;$('browser').hidden=false;signedIn=true;connect();
};
video.onplaying=()=>status('Live WebRTC');
$('reset').onclick=()=>send('reset',{});
function point(e){const r=video.getBoundingClientRect(),w=video.videoWidth||1280,h=video.videoHeight||720,s=Math.min(r.width/w,r.height/h),dx=(r.width-w*s)/2,dy=(r.height-h*s)/2;return{x:Math.max(0,Math.min(viewport.width,(e.clientX-r.left-dx)/s*viewport.width/w)),y:Math.max(0,Math.min(viewport.height,(e.clientY-r.top-dy)/s*viewport.height/h))};}
function modifiers(e){return(e.altKey?1:0)|(e.ctrlKey?2:0)|(e.metaKey?4:0)|(e.shiftKey?8:0);}
function flush(){scheduled=false;if(moves){if((control?.bufferedAmount||0)<4096)send('mouse',moves);moves=null;}}
video.onpointermove=e=>{moves={type:'mouseMoved',...point(e),buttons:e.buttons,modifiers:modifiers(e)};if(!scheduled){scheduled=true;requestAnimationFrame(flush);}};
for(const [event,type] of [['pointerdown','mousePressed'],['pointerup','mouseReleased']])video.addEventListener(event,e=>{e.preventDefault();flush();video.focus({preventScroll:true});send('mouse',{type,...point(e),button:['left','middle','right'][e.button]||'none',buttons:e.buttons,clickCount:1,modifiers:modifiers(e)});});
video.onwheel=e=>{e.preventDefault();send('mouse',{type:'mouseWheel',...point(e),deltaX:e.deltaX,deltaY:e.deltaY,modifiers:modifiers(e)});};
for(const [event,type] of [['keydown','keyDown'],['keyup','keyUp']])video.addEventListener(event,e=>{
 e.preventDefault();const p={type,key:e.key,code:e.code,windowsVirtualKeyCode:e.keyCode,modifiers:modifiers(e),autoRepeat:e.repeat};
 if(type==='keyDown'&&!e.ctrlKey&&!e.metaKey&&!e.altKey){if(e.key.length===1)p.text=e.key;else if(e.key==='Enter')p.text='\r';}
 send('key',p);
});
video.onpaste=e=>{e.preventDefault();send('text',{text:e.clipboardData.getData('text/plain')});};
document.addEventListener('visibilitychange',()=>{if(!signedIn)return;if(document.hidden){media?.close();control?.close();}else connect();});
window.addEventListener('pagehide',()=>{media?.close();control?.close();});
window.liveSpike={stats:()=>({width:video.videoWidth,height:video.videoHeight,frames:video.getVideoPlaybackQuality().totalVideoFrames,currentTime:video.currentTime,connection:peer?.connectionState,settings,viewport})};

const supplied=new URLSearchParams(location.hash.slice(1)).get('key');
if(supplied){history.replaceState(null,'',location.pathname+location.search);$('password').value=supplied;$('login').requestSubmit();}
