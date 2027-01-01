// Real native WKWebView scrolling: independent panes, shadow DOM and iframe.
import {withSharedContext} from '../../web/scripts/browser/client.mjs';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const base=process.env.PROTOTYPE_URL||'http://127.0.0.1:18340/';
const password=(await readFile(process.env.PROTOTYPE_PASSWORD_FILE,'utf8')).trim();
const wait=ms=>new Promise(r=>setTimeout(r,ms));
for(const [scale,background] of [[1,false],[2,false],[2,true]])await withSharedContext({owner:`native-scroll-${scale}-${background}`,contextOptions:{viewport:{width:1280,height:804},deviceScaleFactor:scale}},async({context,artifactDir})=>{
 const p=await context.newPage();let input={x:0,y:0};
 await p.addInitScript(()=>{globalThis.lastWheel={};addEventListener('wheel',e=>{lastWheel={x:e.deltaX,y:e.deltaY}},{capture:true})});
 const until=async(label,fn)=>{const end=Date.now()+15000;while(Date.now()<end){if(await fn())return;await wait(50)}throw Error('Timed out: '+label)};
 const state=async()=>{const r=await context.request.get(base+'fixture-scroll');assert.ok(r.ok());return JSON.parse((await r.json()).result.value)};
 const host=async()=>await(await context.request.get(base+'fixture-host')).json();
 try {
  await p.goto(base+'#key='+encodeURIComponent(password));await until('connected',()=>p.evaluate(()=>window.govncSpike?.stats().connected));await p.getByRole('button',{name:'Take control',exact:true}).click();
  await until('controller pixels',()=>p.evaluate(s=>govncSpike.stats().width===1280*s&&govncSpike.stats().height===720*s,scale));
  await p.getByRole('button',{name:'Browser options',exact:true}).click();await p.getByRole('button',{name:'Open field notes',exact:true}).click();
  await until('local fixture origin',async()=>{const h=(await(await context.request.get(base+'state')).json()).history;return new URL(h.entries[h.currentIndex].url).pathname==='/source'});
  const history=await(await context.request.get(base+'state')).json();const sourceURL=new URL('/scroll-fixture',history.history.entries[history.history.currentIndex].url).href;
  await p.locator('#url').fill(sourceURL);await p.locator('#url').press('Enter');await until('all nested panes',async()=>(await state()).scrollers.length===4);
  await context.request.post(base+'fixture-host',{headers:{'X-Prototype-Request':'1'},data:{button:background?'peer':'source'}});await until('host tab selected',async()=>(await host()).peerSelected===background);
  const results=[];
  for(const key of ['left-pane','right-pane','shadow/shadow-pane','frame/frame-pane']){
   const before=await state(),pane=before.scrollers.find(r=>r.key===key);assert.ok(pane,key);
   const b=await p.locator('#stream canvas').boundingBox(),x=pane.x+pane.width*.55,y=pane.y+pane.height*.5;
   await p.mouse.move(b.x+x/before.width*b.width,b.y+y/before.height*b.height);await p.mouse.wheel(0,240);input=await p.evaluate(()=>lastWheel);
   await until(key+' scroll',async()=>(await state()).scrollers.find(r=>r.key===key).top>pane.top);
   const after=await state(),target=after.scrollers.find(r=>r.key===key);
   assert.ok(Math.abs((target.top-pane.top)-input.y)<=1,key+' pixel delta');assert.equal(after.y,0,'page stayed fixed');
   assert.ok(Math.abs(after.wheel.x-x)<2 && Math.abs(after.wheel.y-y)<2,key+' wheel hit position');assert.equal(after.wheel.trusted,true);
   for(const other of before.scrollers.filter(r=>r.key!==key))assert.equal(after.scrollers.find(r=>r.key===other.key).top,other.top,'peer pane stayed fixed');
   results.push({key,delta:target.top-pane.top,domDelta:input.y,x:after.wheel.x,y:after.wheel.y});
  }
  const before=await state(),pane=before.scrollers.find(r=>r.key==='right-pane'),b=await p.locator('#stream canvas').boundingBox();
  await p.mouse.move(b.x+(pane.x+pane.width*.5)/before.width*b.width,b.y+(pane.y+pane.height*.5)/before.height*b.height);await p.mouse.wheel(240,0);input=await p.evaluate(()=>lastWheel);
  await until('horizontal nested scrolling',async()=>(await state()).scrollers.find(r=>r.key==='right-pane').left>0);const after=await state(),right=after.scrollers.find(r=>r.key==='right-pane');assert.ok(Math.abs(right.left-input.x)<=1);assert.equal(right.top,pane.top);
  assert.equal((await host()).peerSelected,background);
  const result={scale,background,panes:results,horizontalDelta:right.left,horizontalDOMDelta:input.x,pageY:after.y,independentPanes:true,trusted:true};console.log(JSON.stringify(result,null,2));await writeFile(artifactDir+'/scroll-results.json',JSON.stringify(result,null,2));await p.screenshot({path:artifactDir+'/nested-scroll.png'});
 } catch(e){console.log('scroll state',await state().catch(()=>null));await p.screenshot({path:artifactDir+'/failure.png'}).catch(()=>{});throw e}
});
