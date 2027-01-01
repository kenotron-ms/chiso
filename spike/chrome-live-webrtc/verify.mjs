// Real headless tab capture, WebRTC video decode and input-to-visible probe.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {withSharedContext} from '../../web/scripts/browser/client.mjs';
const base=process.env.PROTOTYPE_URL||'http://127.0.0.1:18316/';
const password=(await readFile(process.env.PROTOTYPE_PASSWORD_FILE,'utf8')).trim();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
await withSharedContext({owner:'live-webrtc',contextOptions:{viewport:{width:1280,height:900}}},async({context,artifactDir})=>{
 const p=await context.newPage(),errors=[];p.on('pageerror',e=>errors.push(String(e)));
 const wait=async(fn,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(30);}throw Error('Timed out');};
 const get=async path=>{const r=await p.request.get(new URL(path,base).href);assert.ok(r.ok(),await r.text());return r.json();};
 const inspect=async()=>JSON.parse((await get('inspect')).result.value);
 const ready=()=>p.waitForFunction(()=>window.liveSpike?.stats().frames>3&&window.liveSpike.stats().connection==='connected',null,{timeout:20000});
 const pageControl=async()=>{await p.getByRole('button',{name:'Take control',exact:true}).click();await p.waitForFunction(()=>{const s=window.liveSpike.stats();return s.owner===s.clientID;});};
 const login=async()=>{await p.goto(base);await p.getByLabel('Room password').fill(password);await p.getByRole('button',{name:'Open browser',exact:true}).click();await ready();await pageControl();};
 const click=async(x,y)=>{const b=await p.locator('video').boundingBox(),v=await p.evaluate(()=>window.liveSpike.stats().viewport),s=Math.min(b.width/v.width,b.height/v.height);await p.mouse.click(b.x+(b.width-v.width*s)/2+x*s,b.y+(b.height-v.height*s)/2+y*s);};
 const pixels=()=>p.evaluate(()=>{const v=document.querySelector('video'),c=document.createElement('canvas'),logical=window.liveSpike.stats().viewport;c.width=1;c.height=1;const x=c.getContext('2d');x.drawImage(v,1160/logical.width*v.videoWidth,45/logical.height*v.videoHeight,1,1,0,0,1,1);return [...x.getImageData(0,0,1,1).data];});
 try{
  assert.equal((await p.request.get(new URL('state',base).href)).status(),401);
  await login();await sleep(2500);const identity=(await inspect()).id;
  await click(450,300);await p.keyboard.type('Live WebRTC keeps my draft.',{delay:30});await wait(async()=>((await inspect()).draft==='Live WebRTC keeps my draft.'));
  const latency=[];
  for(let i=0;i<3;i++){
   await sleep(350+i*260);const before=await pixels(),at=Date.now();await click(1160,60);
   await wait(async()=>{const after=await pixels();return Math.abs(after[0]-before[0])>80&&Math.abs(after[1]-before[1])>80;},12000);
   latency.push(Date.now()-at);
  }
  const first=await p.evaluate(()=>window.liveSpike.stats());await sleep(3000);const next=await p.evaluate(()=>window.liveSpike.stats());assert.ok(next.frames>first.frames);
  const streaming=await get('state');await p.screenshot({path:artifactDir+'/live-webrtc.png'});
  const notes=await context.newPage();await notes.goto('about:blank');await notes.bringToFront();
  // Browser visibility events do not fire in every headless build. The explicit
  // event below exercises the same disconnect handler without pausing the server.
  await p.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  await wait(async()=>!(await get('state')).viewing);await sleep(2200);const stopped=await get('state');await sleep(2200);assert.equal((await get('state')).sessions,stopped.sessions);
  const resumedAt=Date.now();await p.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});await p.bringToFront();await ready();await pageControl();const oldPixel=await pixels();await click(1160,60);await wait(async()=>{const c=await pixels();return Math.abs(c[0]-oldPixel[0])>80&&Math.abs(c[1]-oldPixel[1])>80;});const resumeToVisibleInputMs=Date.now()-resumedAt;
  const resumed=await inspect();assert.equal(resumed.id,identity);assert.equal(resumed.draft,'Live WebRTC keeps my draft.');
  await p.setViewportSize({width:390,height:844});await p.screenshot({path:artifactDir+'/native-mobile.png'});
  assert.deepEqual(errors,[]);
  const results={liveWebRTC:true,keyboard:true,latencyMs:latency,inputToVisibleMeanMs:latency.reduce((s,x)=>s+x,0)/latency.length,decodedFPS:(next.frames-first.frames)/3,streaming,resumeToVisibleInputMs,video:next,identityPreserved:true,draftPreserved:true,captureStopsWhenHidden:true,note:'Visibility signal injected; native browser background visibility not qualified.'};
  await writeFile(artifactDir+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));console.log('Artifacts:',artifactDir);
 }catch(e){console.log('status',await p.locator('#status').textContent());console.log('client',await p.evaluate(()=>window.liveSpike?.stats()));console.log('remote',await inspect().catch(()=>null));await p.screenshot({path:artifactDir+'/failure.png'}).catch(()=>{});throw e;}finally{await context.close();}
});
