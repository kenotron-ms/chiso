// Integration verification: real noVNC, GoVNC, Chromium and CDP.
import {withSharedContext} from '../../web/scripts/browser/client.mjs';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const base=process.env.PROTOTYPE_URL||'http://127.0.0.1:18335/';
const password=(await readFile(process.env.PROTOTYPE_PASSWORD_FILE,'utf8')).trim();
const wait=ms=>new Promise(r=>setTimeout(r,ms));
for(const mode of (process.env.PROTOTYPE_INPUT_MODE?[process.env.PROTOTYPE_INPUT_MODE]:['polished','stock']))await withSharedContext({owner:'govnc-'+mode,contextOptions:{viewport:{width:1280,height:804},deviceScaleFactor:2}},async({context,artifactDir})=>{
 const p=await context.newPage();await p.addInitScript(()=>{window.lastWheel=0;addEventListener('wheel',e=>{window.lastWheel=e.deltaY},{capture:true})});p.on('pageerror',e=>console.log('pageerror',e.message));
 const until=async(label,fn,timeout=20000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await fn())return;await wait(50)}throw Error('Timed out: '+label)};
 const inspect=async()=>{const r=await context.request.get(new URL('inspect',base).href);if(!r.ok())return null;const d=await r.json();return JSON.parse(d.result.value)};
 const reset=async()=>{const old=await inspect();await p.getByRole('button',{name:'Browser options',exact:true}).click();await p.getByRole('button',{name:'Open field notes',exact:true}).click();await until('new source',async()=>{const s=await inspect();return s&&s.id!==old.id})};
 const point=async(x,y)=>{const b=await p.locator('#stream canvas').boundingBox(),s=await inspect();return{x:b.x+x/s.width*b.width,y:b.y+y/s.height*b.height}};
 const click=async(x,y)=>{const a=await point(x,y);await p.mouse.move(a.x,a.y);await wait(50);await p.mouse.click(a.x,a.y,{delay:20})};
 try{
  const unauth=await context.request.get(new URL('state',base).href);assert.equal(unauth.status(),401);
  await p.goto(base+'?input='+mode+'#key='+encodeURIComponent(password));await until('VNC connection',()=>p.evaluate(()=>govncSpike.stats().connected));
  await p.getByRole('button',{name:'Take control',exact:true}).click();await until('Retina',()=>p.evaluate(()=>govncSpike.stats().width===2560&&govncSpike.stats().height===1440));await reset();await wait(700);
  let s=await inspect();const r=s.rect;await click(r.x+100,r.y+40);await p.keyboard.type('native browser input',{delay:40});await until('typing',async()=>((await inspect()).draft||'')==='native browser input');
  await p.keyboard.press('Control+a',{delay:30});await wait(150);s=await inspect();const selectAll=s.selectionEnd-s.selectionStart===s.draft.length;
  if(mode==='polished')assert.ok(selectAll,'Control+A');
  await p.keyboard.press('ArrowRight');await p.keyboard.down('Shift');await p.keyboard.press('ArrowLeft');await p.keyboard.press('ArrowLeft');await p.keyboard.press('ArrowLeft');await p.keyboard.up('Shift');await wait(150);s=await inspect();const shiftSelection=s.selectionEnd-s.selectionStart;if(mode==='polished')assert.equal(shiftSelection,3);
  const a=await point(r.x+20,r.y+25),b=await point(r.x+170,r.y+25);await p.mouse.move(a.x,a.y);await p.mouse.down();await p.mouse.move(b.x,b.y,{steps:12});await p.mouse.up();await wait(150);s=await inspect();assert.ok(s.selectionEnd>s.selectionStart,'drag selection');
  await click(1100,600);await p.mouse.wheel(0,90);await wait(500);const wheelDelta=await p.evaluate(()=>window.lastWheel),scroll=(await inspect()).y;if(mode==='polished')assert.ok(Math.abs(scroll-wheelDelta)<=1,'preserved DOM pixel scroll');

  await p.mouse.wheel(0,-5000);await until('scroll top',async()=>(await inspect()).y===0);await wait(500);
  const textPoint=await point(r.x+50,r.y+50);await p.mouse.move(textPoint.x,textPoint.y);await wait(500);const cursor=await p.evaluate(()=>govncSpike.stats().cursor);if(mode==='polished')assert.equal(cursor.shape,'text');
  const stateA=await(await context.request.get(new URL('state',base).href)).json(),at=Date.now(),updatesA=await p.evaluate(()=>govncSpike.stats().painted);await wait(8000);const stateB=await(await context.request.get(new URL('state',base).href)).json(),seconds=(Date.now()-at)/1000,updatesB=await p.evaluate(()=>govncSpike.stats().painted);
  const marker=await point(1190,55);await p.mouse.move(marker.x,marker.y);await wait(150);
  const pixel=()=>p.evaluate(()=>{const c=document.querySelector('#stream canvas'),t=document.createElement('canvas');t.width=t.height=1;const x=t.getContext('2d');x.drawImage(c,c.width*1190/1280,c.height*55/720,1,1,0,0,1,1);return [...x.getImageData(0,0,1,1).data]});
  const latency=[];for(let i=0;i<3;i++){const old=await pixel(),start=Date.now();await p.mouse.click(marker.x,marker.y,{delay:20});await until('visible response',async()=>Math.abs((await pixel())[0]-old[0])>80,5000);latency.push(Date.now()-start);await wait(100)}
  const result={mode,width:stateB.width,height:stateB.height,capturedFPS:(stateB.frames-stateA.frames)/seconds,receivedJPEGUpdatesFPS:(updatesB-updatesA)/seconds,jpegMbps:(stateB.bytes-stateA.bytes)*8/seconds/1e6,latencyMs:latency,input:{typing:true,selectAll,shiftSelection,drag:true,wheelDOMDelta:wheelDelta,wheelPageDelta:scroll,cursor:cursor.shape}};
  await p.screenshot({path:artifactDir+'/browser.png'});await writeFile(artifactDir+'/results.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
  if(mode==='polished'){
   const before=await inspect(),peer=await context.newPage();await peer.setViewportSize({width:800,height:684});await peer.goto(base+'#key='+encodeURIComponent(password));await until('peer connected',()=>peer.evaluate(()=>govncSpike.stats().connected));await wait(300);assert.equal((await inspect()).width,before.width,'passive viewer did not resize');
   await peer.getByRole('button',{name:'Take control',exact:true}).click();await until('peer viewport',async()=>(await inspect()).width===800);assert.equal((await inspect()).draft,before.draft);assert.equal((await inspect()).id,before.id);await peer.close();await p.bringToFront();await until('owner released',()=>p.evaluate(()=>!govncSpike.stats().owner));
   await p.getByRole('button',{name:'Take control',exact:true}).click();await until('restored viewport',async()=>(await inspect()).width===1280);
  }
 }catch(e){console.log('viewer',await p.evaluate(()=>window.govncSpike?.stats()).catch(()=>null));console.log('source',await inspect().catch(()=>null));await p.screenshot({path:artifactDir+'/failure.png'}).catch(()=>{});throw e}
});
