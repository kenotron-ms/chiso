import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {withSharedContext} from '../../web/scripts/browser/client.mjs';
const base=process.env.PROTOTYPE_URL||'http://127.0.0.1:18316/';
const key=(await readFile(process.env.PROTOTYPE_PASSWORD_FILE,'utf8')).trim();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
await withSharedContext({owner:'live-cursors',contextOptions:{viewport:{width:1280,height:900},deviceScaleFactor:2}},async({context,artifactDir})=>{
 const a=await context.newPage(),b=await context.newPage();
 const wait=async(label,f)=>{const end=Date.now()+15000;while(Date.now()<end){if(await f())return;await delay(50);}throw Error('Timed out: '+label);};
 const inspect=async()=>JSON.parse((await(await a.request.get(new URL('inspect',base).href)).json()).result.value);
 const login=async p=>{await p.goto(base+'#key='+encodeURIComponent(key));await wait('connected',()=>p.evaluate(()=>window.liveSpike?.stats().connection==='connected'));};
 const move=async(x,y)=>{const b=await a.locator('video').boundingBox(),v=await a.evaluate(()=>window.liveSpike.stats().viewport),s=Math.min(b.width/v.width,b.height/v.height);await a.mouse.move(b.x+(b.width-v.width*s)/2+x*s,b.y+(b.height-v.height*s)/2+y*s);};
 const cursor=shape=>wait('cursor '+shape,()=>a.locator('[aria-label="Remote browser input"]').evaluate((el,s)=>el.style.cursor===s,shape));
 try{
  assert.equal((await a.request.get(new URL('cursor',base).href)).status(),401);
  await login(a);await a.getByRole('button',{name:'Take control',exact:true}).click();await wait('controller',()=>a.evaluate(()=>{const s=window.liveSpike.stats();return s.owner===s.clientID&&s.width===2560&&s.height===1600;}));
  const old=(await inspect()).id;await a.getByRole('button',{name:'Reset demo'}).click();await wait('fresh cursor fixture',async()=>{try{return(await inspect()).id!==old;}catch{return false;}});
  const s=await inspect(),r=s.rect,l=s.linkRect;assert.ok(l);
  await move(r.x+40,r.y+30);await cursor('text');
  await move(l.x+l.width/2,l.y+l.height/2);await cursor('pointer');
  await move(r.right-5,r.bottom-5);await cursor('ns-resize');
  await move(1100,500);await cursor('default');
  await login(b);await move(r.x+70,r.y+40);await cursor('text');await wait('spectator cursor visible',()=>b.locator('[aria-hidden="true"]').evaluateAll(els=>els.some(e=>!e.hidden&&e.querySelector('svg'))));
  const before=await inspect();await a.screenshot({path:artifactDir+'/controller-cursor.png'});await b.screenshot({path:artifactDir+'/spectator-cursor.png'});const after=await inspect();assert.equal(after.id,before.id);assert.equal(after.focusLosses,before.focusLosses);
  const result={standardCursors:['text','pointer','ns-resize','default'],spectatorPointer:true,pageIdentityPreserved:true,focusPreserved:true};await writeFile(artifactDir+'/results.json',JSON.stringify(result,null,2));console.log(result);console.log('Artifacts:',artifactDir);
 }catch(e){console.log('cursor',await a.evaluate(()=>window.liveSpike?.stats().cursor).catch(()=>null));await a.screenshot({path:artifactDir+'/failure.png'}).catch(()=>{});throw e;}
});
