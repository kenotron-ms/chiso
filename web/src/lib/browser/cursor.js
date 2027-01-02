// Native CSS cursors render at the viewer's own pixel density; spectators get
// a small pointer marker in logical source coordinates over the shared video.
export function attachCursor({video,input,getState,getPointer,getURL}){
 const marker=document.createElement('div');marker.setAttribute('aria-hidden','true');marker.hidden=true;
 marker.style.cssText='position:absolute;width:22px;height:26px;pointer-events:none;z-index:3;filter:drop-shadow(0 1px 1px #0008);';video.parentElement.append(marker);
 const abort=new AbortController();let latest=null,busy=false,stopped=false,last=0;
 const shapes={arrow:'<path d="M2 2v19l5-5 4 9 4-2-4-9h8z"/>',text:'<path d="M6 2h10M11 2v22M6 24h10" fill="none"/>',resize:'<path d="M3 13h17M3 13l5-5m-5 5 5 5m12-5-5-5m5 5-5 5" fill="none"/>'};
 function draw(){const s=getState();if(!latest||!s.owner||s.owner===s.clientID||!latest.visible||latest.shape==='none'){marker.hidden=true;return;}const r=video.getBoundingClientRect(),parent=video.parentElement.getBoundingClientRect(),w=video.videoWidth,h=video.videoHeight;if(!w||!h)return;const scale=Math.min(r.width/w,r.height/h),x=r.left-parent.left+(r.width-w*scale)/2+latest.x/latest.width*w*scale,y=r.top-parent.top+(r.height-h*scale)/2+latest.y/latest.height*h*scale;
  if(latest.x<0||latest.y<0||latest.x>latest.width||latest.y>latest.height){marker.hidden=true;return;}marker.hidden=false;marker.style.left=x+'px';marker.style.top=y+'px';const kind=latest.shape.includes('text')?'text':latest.shape.includes('resize')?'resize':'arrow';marker.innerHTML='<svg viewBox="0 0 22 27" width="22" height="27" fill="white" stroke="black" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">'+shapes[kind]+'</svg>';marker.style.transform=['ns-resize','n-resize','s-resize','row-resize'].includes(latest.shape)?'rotate(90deg)':latest.shape==='nwse-resize'?'rotate(45deg)':latest.shape==='nesw-resize'?'rotate(-45deg)':'';
 }
 async function refresh(){if(stopped||busy||document.hidden||!getState().owner)return;busy=true;last=performance.now();try{const u=new URL(getURL(),location.href);if(getState().owner===getState().clientID){const p=getPointer();u.searchParams.set('x',p.x);u.searchParams.set('y',p.y);}const r=await fetch(u,{signal:abort.signal});if(r.ok){latest=await r.json();input.style.cursor=latest.shape;draw();}}catch{}finally{busy=false;}}
 input.addEventListener('pointermove',()=>{if(performance.now()-last>33)void refresh();});input.addEventListener('pointerdown',()=>void refresh());input.addEventListener('pointerup',()=>void refresh());window.addEventListener('resize',draw,{signal:abort.signal});
 const timer=setInterval(()=>{draw();void refresh();},180);window.addEventListener('pagehide',()=>{stopped=true;clearInterval(timer);},{signal:abort.signal});
 return{state:()=>latest,refresh,draw,dispose:()=>{stopped=true;clearInterval(timer);abort.abort();marker.remove();}};
}
