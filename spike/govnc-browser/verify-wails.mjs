// Real Wails/WKWebView + GoVNC integration. Use only the isolated native harness.
import {withSharedContext} from '../../web/scripts/browser/client.mjs';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const base=process.env.PROTOTYPE_URL||'http://127.0.0.1:18339/';
const password=(await readFile(process.env.PROTOTYPE_PASSWORD_FILE,'utf8')).trim();
const wait=ms=>new Promise(r=>setTimeout(r,ms));
await withSharedContext({owner:'wails-native-stream',contextOptions:{viewport:{width:1280,height:804},deviceScaleFactor:2}},async({context,artifactDir})=>{
 const p=await context.newPage();
 const until=async(label,fn,timeout=15000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await fn())return;await wait(50)}throw Error('Timed out: '+label)};
 const inspect=async()=>JSON.parse((await(await context.request.get(base+'inspect')).json()).result.value);
 const host=async()=>await(await context.request.get(base+'fixture-host')).json();
 const hostButton=async button=>{const r=await context.request.post(base+'fixture-host',{headers:{'X-Prototype-Request':'1'},data:{button}});assert.ok(r.ok(),await r.text())};
 const point=async(x,y)=>{const b=await p.locator('#stream canvas').boundingBox(),s=await inspect();return{x:b.x+x/s.width*b.width,y:b.y+y/s.height*b.height}};
 const click=async(x,y)=>{const q=await point(x,y);await p.mouse.move(q.x,q.y);await p.mouse.click(q.x,q.y,{delay:20})};
 try {
  assert.equal((await context.request.get(base+'fixture-host')).status(),401);
  await p.addInitScript(()=>{window.wheelDelta=0;addEventListener('wheel',e=>wheelDelta=e.deltaY,{capture:true})});
  await p.goto(base+'#key='+encodeURIComponent(password));await until('connection',()=>p.evaluate(()=>window.govncSpike?.stats().connected));
  await p.getByRole('button',{name:'Take control',exact:true}).click();await until('2× frame',()=>p.evaluate(()=>govncSpike.stats().width===2560&&govncSpike.stats().height===1440));
  const previous=await inspect();
  await p.getByRole('button',{name:'Browser options',exact:true}).click();await p.getByRole('button',{name:'Open field notes',exact:true}).click();await until('fresh source document',async()=>(await inspect()).id!==previous.id);await wait(500);
  let s=await inspect();assert.equal(s.dpr,2);assert.equal(s.width,1280);
  await hostButton('peer');await until('host peer selected',async()=>(await host()).peerSelected);
  assert.equal((await host()).sourceOffscreen,1);assert.equal((await host()).sourceHidden,false);
  const identity=s.id,r=s.rect;
  await click(r.x+70,r.y+30);await p.keyboard.type('Native Wails draft',{delay:40});await until('native typing',async()=>(await inspect()).draft==='Native Wails draft');
  await p.keyboard.press('Control+a',{delay:30});await until('Mac native Select All',async()=>{const q=await inspect();return q.selectionEnd-q.selectionStart===q.draft.length});
  await p.keyboard.press('ArrowRight');await p.keyboard.down('Shift');for(let n=0;n<3;n++)await p.keyboard.press('ArrowLeft');await p.keyboard.up('Shift');await until('native Shift selection',async()=>{const q=await inspect();return q.selectionEnd-q.selectionStart===3});
  const a=await point(r.x+20,r.y+25),b=await point(r.x+180,r.y+25);await p.mouse.move(a.x,a.y);await p.mouse.down();await p.mouse.move(b.x,b.y,{steps:12});await p.mouse.up();await until('native drag selection',async()=>{const q=await inspect();return q.selectionEnd>q.selectionStart});
  await click(1100,600);await p.mouse.wheel(0,90);await wait(500);const wheel=await p.evaluate(()=>wheelDelta),scroll=(await inspect()).y;assert.ok(Math.abs(scroll-wheel)<=1);
  await p.mouse.wheel(0,-5000);await until('scroll top',async()=>(await inspect()).y===0);
  const text=await point(r.x+50,r.y+30);await p.mouse.move(text.x,text.y);await until('native cursor',()=>p.evaluate(()=>govncSpike.stats().cursor?.shape==='text'));
  const sourceA=await inspect(),stateA=await(await context.request.get(base+'state')).json(),receivedA=await p.evaluate(()=>govncSpike.stats().painted),start=Date.now();
  await wait(5000);
  const sourceB=await inspect(),stateB=await(await context.request.get(base+'state')).json(),receivedB=await p.evaluate(()=>govncSpike.stats().painted),seconds=(Date.now()-start)/1000;
  assert.ok(sourceB.rafFrames-sourceA.rafFrames>100,'real page animation continues');assert.equal(sourceB.id,identity);assert.equal(sourceB.draft,'Native Wails draft');assert.ok((await host()).peerSelected,'remote work did not select host tab');
  const pixel=()=>p.evaluate(()=>{const c=document.querySelector('#stream canvas');return [...c.getContext('2d').getImageData(c.width*1190/1280,c.height*55/720,1,1).data]});
  const marker=await point(1190,55);await p.mouse.move(marker.x,marker.y);await wait(100);
  const latency=[];for(let n=0;n<3;n++){const before=await pixel(),t=Date.now();await p.mouse.click(marker.x,marker.y,{delay:20});await until('visible native response',async()=>Math.abs((await pixel())[0]-before[0])>80,5000);latency.push(Date.now()-t)}
  await p.screenshot({path:artifactDir+'/wails-background.png'});
  const peer=await context.newPage();await peer.setViewportSize({width:800,height:684});await peer.goto(base+'#key='+encodeURIComponent(password));await until('passive peer',()=>peer.evaluate(()=>window.govncSpike?.stats().connected));assert.equal((await inspect()).width,1280);
  await peer.getByRole('button',{name:'Take control',exact:true}).click();await until('new controller size',async()=>(await inspect()).width===800);assert.equal((await inspect()).id,identity);assert.equal((await inspect()).draft,sourceB.draft);assert.ok((await host()).peerSelected);
  await peer.close();await p.bringToFront();await until('peer control released',()=>p.evaluate(()=>!govncSpike.stats().owner));
  await p.getByRole('button',{name:'Take control',exact:true}).click();await until('original size',async()=>(await inspect()).width===1280);
  await hostButton('local');await until('local native takeover',()=>p.evaluate(()=>!govncSpike.stats().owner));assert.equal((await host()).remoteOwned,false);
  await hostButton('source');await until('source reattached',async()=>!(await host()).peerSelected);assert.equal((await inspect()).id,identity);assert.equal((await inspect()).draft,sourceB.draft);
  await p.close();await until('capture sleeps with no viewers',async()=>!(await host()).streaming);
  const paused=(await(await context.request.get(base+'state')).json()).frames;await wait(500);assert.equal((await(await context.request.get(base+'state')).json()).frames,paused);
  const reconnect=await context.newPage();await reconnect.goto(base+'#key='+encodeURIComponent(password));await until('reattached viewer',()=>reconnect.evaluate(()=>window.govncSpike?.stats().connected));
  await reconnect.getByRole('button',{name:'Take control',exact:true}).click();await until('same-size control after native layout restore',()=>reconnect.evaluate(()=>govncSpike.stats().width===2560&&govncSpike.stats().height===1440));assert.equal((await inspect()).id,identity);assert.equal((await inspect()).draft,sourceB.draft);await reconnect.close();
  const result={source:'native WKWebView inside isolated Wails app',width:stateB.width,height:stateB.height,dpr:sourceB.dpr,capturedFPS:(stateB.frames-stateA.frames)/seconds,receivedJPEGUpdatesFPS:(receivedB-receivedA)/seconds,pageAnimationFPS:(sourceB.rafFrames-sourceA.rafFrames)/seconds,jpegMbps:(stateB.bytes-stateA.bytes)*8/seconds/1e6,latencyMs:latency,wheelDOMDelta:wheel,wheelPageDelta:scroll,typing:true,selectAll:true,shiftSelection:true,drag:true,cursor:'text',backgroundTabPreserved:true,controllerTransfer:true,localTakeover:true,documentAndDraftPreserved:true,capturePaused:true,experimentalPrivateWebKitAPI:(await host()).experimental};
  await writeFile(artifactDir+'/results.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
 } catch(e) {console.log('host',await host().catch(()=>null));console.log('source',await inspect().catch(()=>null));await p.screenshot({path:artifactDir+'/failure.png'}).catch(()=>{});throw e}
});
