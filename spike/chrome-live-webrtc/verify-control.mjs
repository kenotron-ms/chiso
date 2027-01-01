// Two real browser viewers share one native capture track and authoritative viewport.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {withSharedContext} from '../../web/scripts/browser/client.mjs';
const base=process.env.PROTOTYPE_URL||'http://127.0.0.1:18316/';
const password=(await readFile(process.env.PROTOTYPE_PASSWORD_FILE,'utf8')).trim();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
await withSharedContext({owner:'live-two-clients',contextOptions:{viewport:{width:1280,height:900},deviceScaleFactor:2}},async({context,artifactDir})=>{
 const a=await context.newPage(),b=await context.newPage();await b.addInitScript(()=>{const Native=WebSocket;window.__sockets=[];window.WebSocket=class extends Native{constructor(url,protocols){super(url,protocols);window.__sockets.push({url:String(url),protocols});}};});let bCDP;
 const wait=async(label,fn,timeout=20000)=>{const end=Date.now()+timeout;while(Date.now()<end){const v=await fn();if(v)return v;await delay(50);}throw Error('Timed out: '+label);};
 const inspect=async()=>{const r=await b.request.get(new URL('inspect',base).href);assert.ok(r.ok());return JSON.parse((await r.json()).result.value);};
 const stats=p=>p.evaluate(()=>window.liveSpike.stats());
 const login=async p=>{await p.goto(base);await p.getByLabel('Room password').fill(password);await p.getByRole('button',{name:'Open browser',exact:true}).click();await wait('viewer connected',async()=>(await stats(p)).connection==='connected');};
 const owns=async p=>{const s=await stats(p);return s.owner===s.clientID;};
 const sourceSize=(w,h,dpr)=>wait('source geometry',async()=>{const s=await inspect();return s.width===w&&s.height===h&&s.dpr===dpr&&s;});
 const setB=async(width,height)=>{await b.setViewportSize({width,height});bCDP??=await context.newCDPSession(b);await bCDP.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});};
 try{
  await login(a);await a.getByRole('button',{name:'Take control',exact:true}).click();await wait('A owns',()=>owns(a));await sourceSize(1280,800,2);
  const old=(await inspect()).id;await a.getByRole('button',{name:'Reset demo'}).click();await wait('fresh document',async()=>{try{return(await inspect()).id!==old;}catch{return false;}});
  const before=await inspect();
  await setB(640,600);await login(b);await delay(300);let s=await inspect();assert.equal(s.width,before.width);assert.equal(s.height,before.height);assert.equal(s.dpr,2);assert.equal(s.focusLosses,before.focusLosses,'A passive join must not focus the capture controller');assert.equal(s.id,before.id);assert.ok(await owns(a));assert.ok(!(await owns(b)));
  await setB(900,700);await delay(400);s=await inspect();assert.equal(s.width,1280);assert.equal(s.height,800);assert.equal(s.dpr,2);
  const rejection=await b.evaluate(async()=>{const u=new URL('control',location.href);u.protocol=location.protocol==='https:'?'wss:':'ws:';u.searchParams.set('client',window.liveSpike.stats().clientID);const protocols=window.__sockets.find(s=>new URL(s.url).pathname.endsWith('/control')).protocols;const ws=new WebSocket(u,protocols);return new Promise((resolve,reject)=>{ws.onopen=()=>ws.send(JSON.stringify({id:1,type:'text',params:{text:'must not appear'}}));ws.onmessage=e=>{ws.close();resolve(JSON.parse(e.data).error);};ws.onerror=()=>reject(Error('Control probe failed'));});});assert.equal(rejection,'Take control');assert.equal((await inspect()).draft,'');const ownerID=(await stats(a)).clientID;const spoof=await b.evaluate(async id=>{const u=new URL('control',location.href);u.protocol=location.protocol==='https:'?'wss:':'ws:';u.searchParams.set('client',id);const protocols=window.__sockets.find(s=>new URL(s.url).pathname.endsWith('/control')).protocols;return new Promise(resolve=>{const ws=new WebSocket(u,protocols);ws.onopen=()=>{ws.close();resolve(true);};ws.onerror=()=>resolve(false);});},ownerID);assert.equal(spoof,false,'A spectator proof must not impersonate the controller');
  // Transfer while a modifier is held: its key-up must not be lost or leak to B.
  const v=await a.locator('video').boundingBox();await a.mouse.click(v.x+330,v.y+255);await a.keyboard.down('Shift');
  await b.getByRole('button',{name:'Take control',exact:true}).click();await wait('B owns',()=>owns(b));await sourceSize(900,600,1);await wait('A relinquishes local keys',async()=>(await stats(a)).input.heldKeys===0);
  const held={start:(await inspect()).selectionStart,end:(await inspect()).selectionEnd};assert.ok(!(await owns(a)));
  await a.setViewportSize({width:860,height:600});await delay(400);s=await inspect();assert.equal(s.width,900);assert.equal(s.height,600);assert.equal(s.dpr,1);
  await b.getByRole('button',{name:'Release control',exact:true}).click();await wait('B releases',async()=>(await stats(b)).owner==='');s=await inspect();assert.equal(s.width,900);assert.equal(s.height,600);
  await a.getByRole('button',{name:'Take control',exact:true}).click();await wait('A retakes',()=>owns(a));await sourceSize(860,500,2);await wait('retina transfer frames',async()=>{const sa=await stats(a),sb=await stats(b);return sa.width===1720&&sa.height===1000&&sb.width===1720&&sb.height===1000;});
  await a.screenshot({path:artifactDir+'/controller-retina.png'});await b.screenshot({path:artifactDir+'/passive-fit.png'});
  const imageBefore=await stats(b);await a.close();await wait('owner leaves',async()=>(await stats(b)).owner==='');await wait('peer remains live',async()=>(await stats(b)).frames>imageBefore.frames);s=await inspect();assert.equal(s.width,860);assert.equal(s.height,500);assert.equal(s.dpr,2);assert.equal(s.id,before.id);
  const result={passiveJoinPreservesViewport:true,passiveResizeIgnored:true,passiveInputRejected:true,controllerImpersonationRejected:true,controlTransfersViewport:true,controllerDpiApplied:true,sharedFrameSize:{width:1720,height:1000},ownerDeparturePreservesPage:true,finalSource:s,held};await writeFile(artifactDir+'/results.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));console.log('Artifacts:',artifactDir);
 }catch(e){console.log('source',await inspect().catch(()=>null));console.log('A',await stats(a).catch(()=>null));console.log('B',await stats(b).catch(()=>null));await b.screenshot({path:artifactDir+'/failure.png'}).catch(()=>{});throw e;}
});
