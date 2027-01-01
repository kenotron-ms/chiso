const $=id=>document.getElementById(id),video=$('video');
let authToken,control,media,source,sourceURL,buffer,queue=[],sequence=0,signedIn=false,moves=null,scheduled=false;
const pending=new Map();
const boundedPending=()=>{const now=performance.now();for(const [id,at] of pending)if(now-at>10000)pending.delete(id);};
function status(s){$('status').textContent=s;}
function send(type,params){
 if(document.hidden||control?.readyState!==WebSocket.OPEN){status('Control disconnected');return;}
 boundedPending();const id=++sequence;pending.set(id,performance.now());control.send(JSON.stringify({id,type,params}));
}
const base=new URL('./',location.href);
function socket(path){const u=new URL(path,base);u.protocol=location.protocol==='https:'?'wss:':'ws:';return new WebSocket(u,["chiso-native","bearer."+authToken]);}
function append(){if(!buffer||buffer.updating||!queue.length)return;try{buffer.appendBuffer(queue.shift());}catch(e){status('Video decode failed');console.error(e);}}
function connect(){
 control=socket('control');control.onmessage=e=>{const m=JSON.parse(e.data);const at=pending.get(m.id);pending.delete(m.id);if(m.error)status(m.error);else if(at)$('delay').textContent=`Input ack ${Math.round(performance.now()-at)} ms`;};control.onclose=()=>status('Control disconnected');
 status('Starting native video…');if(sourceURL)URL.revokeObjectURL(sourceURL);source=new MediaSource();sourceURL=URL.createObjectURL(source);video.src=sourceURL;queue=[];buffer=null;
 source.addEventListener('sourceopen',()=>{
  media=socket('media');media.binaryType='arraybuffer';
  media.onmessage=e=>{
   if(typeof e.data==='string'){
    const m=JSON.parse(e.data);if(m.type==='error'){status(m.message);return;}
    const mime=`video/mp4; codecs="${m.codec}"`;
    if(!MediaSource.isTypeSupported(mime)){status('Use a browser with AV1 support');media.close();return;}
    buffer=source.addSourceBuffer(mime);buffer.addEventListener('updateend',()=>{if(buffer.buffered.length&&video.currentTime-buffer.buffered.start(0)>30){buffer.remove(0,video.currentTime-10);return;}append();if(video.paused)video.play().catch(()=>{});});status('Buffering native video…');return;
   }
   queue.push(e.data);if(queue.length>4){status('Video client too slow');media.close();return;}append();
  };
  media.onclose=()=>{if(!document.hidden)status('Stream disconnected');};
 });
}
$('login').onsubmit=async e=>{
 e.preventDefault();const r=await fetch(new URL('login',base),{method:'POST',headers:{'Content-Type':'application/json','X-Prototype-Request':'1'},body:JSON.stringify({password:$('password').value})});
 if(!r.ok){status('Sign-in failed');return;}authToken=(await r.json()).token;$('password').value='';$('login').hidden=true;$('browser').hidden=false;signedIn=true;connect();
};
video.onplaying=()=>status('Native AV1 video');
$('reset').onclick=()=>send('reset',{});
function point(e){const r=video.getBoundingClientRect(),w=video.videoWidth||1280,h=video.videoHeight||720,s=Math.min(r.width/w,r.height/h),dx=(r.width-w*s)/2,dy=(r.height-h*s)/2;return{x:Math.max(0,Math.min(w,(e.clientX-r.left-dx)/s)),y:Math.max(0,Math.min(h,(e.clientY-r.top-dy)/s))};}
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
window.nativeSpike={stats:()=>({width:video.videoWidth,height:video.videoHeight,frames:video.getVideoPlaybackQuality().totalVideoFrames,currentTime:video.currentTime,buffered:video.buffered.length?video.buffered.end(video.buffered.length-1)-video.currentTime:0})};

const supplied=new URLSearchParams(location.hash.slice(1)).get('key');
if(supplied){history.replaceState(null,'',location.pathname+location.search);$('password').value=supplied;$('login').requestSubmit();}
