// Integration verification: real Chromium clients, real WebRTC and a real Neko
// container. No synthetic video, mocked room state or user browser profiles.
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {withSharedContext} from '../../web/scripts/browser/client.mjs';

const exec = promisify(execFile);
const base = 'http://127.0.0.1:18314';
const password = (await readFile(process.env.PROTOTYPE_PASSWORD_FILE,'utf8')).trim();
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
const results = [];

await withSharedContext({owner:'neko-sleep',contextOptions:{viewport:{width:1280,height:900}}},async({context,artifactDir})=>{
  const a = await context.newPage();
  const post = async(path,data) => {
    const r=await a.request.post(base+'/prototype/'+path,{headers:{'X-Prototype-Request':'1'},data,timeout:10000});
    assert.ok(r.ok(),`${path}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  const state = async()=>{const r=await a.request.get(base+'/prototype/state');assert.equal(r.status(),200);return r.json();};
  const wait = async(description,fn,timeout=20000)=>{
    const end=Date.now()+timeout;
    while(Date.now()<end){const value=await fn();if(value)return value;await sleep(200);}
    throw Error('Timed out: '+description);
  };
  const probe='probe_'+crypto.randomUUID();
  const agent='agent_'+crypto.randomUUID();
  const evaluate = async expression=>{
    await post('agent',{id:probe,active:true});
    try {
      const r=await post('command',{agentID:probe,method:'Runtime.evaluate',params:{expression:`JSON.stringify(${expression})`,returnByValue:true}});
      assert.equal(r.exceptionDetails,undefined,JSON.stringify(r.exceptionDetails));
      return JSON.parse(r.result.value);
    } finally {await post('agent',{id:probe,active:false});}
  };
  const snapshot=()=>evaluate('({id:pageIdentity,ticks,marks,draft:document.getElementById("draft").value,y:scrollY,lastFreeze})');
  const ready=async page=>{
    await page.waitForFunction(()=>{const v=document.querySelector('video');return window.nekoPrototype?.state().connection==='connected'&&v?.videoWidth>0&&v.readyState>=2;},null,{timeout:30000});
    const firstFrameAt=Date.now();
    const first=await page.evaluate(()=>window.nekoPrototype.stats());
    await sleep(1000);
    const next=await page.evaluate(()=>window.nekoPrototype.stats());
    assert.ok(next.frames>first.frames,'Actual decoded frames must advance');
    return {...next,firstFrameAt};
  };
  const login=async page=>{
    await page.goto(base);
    await page.getByLabel('Room password').fill(password);
    await page.getByRole('button',{name:'Open browser',exact:true}).click();
    await ready(page);
  };
  const cpu=async()=>{
    const samples=[];
    for(let i=0;i<5;i++){
      const r=await exec('docker',['stats','chiso-neko-sleep-prototype','--no-stream','--format','{{json .}}']);
      const x=JSON.parse(r.stdout);samples.push({cpu:parseFloat(x.CPUPerc),memory:x.MemUsage});
    }
    return {cpu:samples.reduce((sum,x)=>sum+x.cpu,0)/samples.length,memory:samples.at(-1).memory,samples};
  };
  try {
    const unauth=await a.request.get(base+'/prototype/state');assert.equal(unauth.status(),401);
    await login(a);
    await post('navigate',{action:'navigate',url:'http://127.0.0.1:18880/fixture?case='+crypto.randomUUID()});
    await sleep(1000);
    await wait('one visible viewer',async()=>{const s=await state();return s.viewers===1&&s.state==='awake';});
    await a.getByRole('button',{name:'Take control',exact:true}).click();
    await a.getByRole('button',{name:'Release control',exact:true}).waitFor();
    const point=await evaluate('(()=>{const r=document.getElementById("draft").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+35,width:innerWidth,height:innerHeight}})()');
    const video=await a.locator('video').boundingBox();assert.ok(video);
    await a.mouse.click(video.x+point.x/1280*video.width,video.y+point.y/720*video.height);
    await wait('remote field focused',async()=> await evaluate('document.activeElement.id')==='draft');
    await a.keyboard.press('Shift+KeyK');
    await a.keyboard.type('eep this draft while the browser sleeps.');
    await wait('keyboard input through Neko overlay',async()=> (await snapshot()).draft==='Keep this draft while the browser sleeps.');
    await a.mouse.wheel(0,500);
    await wait('remote page scrolled',async()=> (await snapshot()).y>100);
    const inputToVisibleMs=[];
    const pixels=()=>a.evaluate(()=>{const v=document.querySelector('video'),c=document.createElement('canvas');c.width=1;c.height=1;const x=c.getContext('2d');x.drawImage(v,1160,45,1,1,0,0,1,1);return [...x.getImageData(0,0,1,1).data];});
    for(let i=0;i<3;i++){
      const old=await pixels(),at=Date.now();
      await a.mouse.click(video.x+1160/1280*video.width,video.y+60/720*video.height);
      await wait('visible WebRTC input response',async()=>{const p=await pixels();return Math.abs(p[0]-old[0])>80&&Math.abs(p[1]-old[1])>80;},10000);
      inputToVisibleMs.push(Date.now()-at);
    }
    const before=await snapshot();
    const firstFrames=await a.evaluate(()=>window.nekoPrototype.stats());
    const fpsStart=Date.now();
    await sleep(2000);
    const lastFrames=await a.evaluate(()=>window.nekoPrototype.stats());
    const decodedFPS=(lastFrames.frames-firstFrames.frames)/((Date.now()-fpsStart)/1000);
    const awakeCost=await cpu();
    await a.screenshot({path:artifactDir+'/awake.png'});

    const b=await context.newPage();
    await login(b);
    console.log('Client visibility:',await a.evaluate(()=>document.hidden),await b.evaluate(()=>document.hidden));
    await wait('two visible viewers',async()=> (await state()).viewers===2);
    await a.getByRole('tab',{name:'Notes',exact:true}).click();
    await wait('second viewer keeps room awake',async()=>{const s=await state();return s.viewers===1&&s.state==='awake';});
    await sleep(4500);
    assert.equal((await state()).state,'awake');
    await ready(b);
    results.push({case:'one hidden viewer does not sleep another viewer',passed:true});

    await post('agent',{id:agent,active:true});
    await b.getByRole('tab',{name:'Notes',exact:true}).click();
    const busyStart=await snapshot();
    await sleep(4500);
    const busyState=await state();assert.equal(busyState.viewers,0);assert.equal(busyState.agents,1);assert.equal(busyState.state,'awake');
    const busyEnd=await snapshot();assert.ok(busyEnd.ticks>busyStart.ticks+30);
    results.push({case:'background agent keeps page working without viewers',passed:true});
    const agentCost=await cpu();
    const beforeSleep=await snapshot();
    const beforeSleepAt=Date.now();
    await post('agent',{id:agent,active:false});
    await wait('room sleeping',async()=> (await state()).state==='sleeping');
    const asleepAt=Date.now();
    const processes=await exec('docker',['exec','chiso-neko-sleep-prototype','ps','-C','chromium','-o','stat=']);
    const stopped=processes.stdout.trim().split(/\s+/);
    assert.ok(stopped.length>1&&stopped.every(s=>s.startsWith('T')),'Chromium process group must really be stopped');
    await sleep(2000); // Exclude the media pipeline's teardown burst from steady-state samples.
    const asleepCost=await cpu();
    await sleep(4000);
    const wakeStart=Date.now();
    await a.getByRole('tab',{name:'Browser',exact:true}).click();
    const wakeStats=await ready(a);
    const wakeMs=wakeStats.firstFrameAt-wakeStart;
    const after=await snapshot();
    assert.equal(after.id,before.id,'The original live page must survive');
    assert.equal(after.draft,before.draft,'Unsaved form data must survive');
    assert.equal(after.y,before.y,'Scroll position must survive');
    const awakeTicksBudget=Math.ceil((asleepAt-beforeSleepAt+Date.now()-wakeStart)/30)+10;
    assert.ok(after.ticks-beforeSleep.ticks<=awakeTicksBudget,'The page timer must pause during sleep');
    await a.getByRole('button',{name:'Take control',exact:true}).click();
    await a.getByRole('button',{name:'Release control',exact:true}).waitFor();
    // The page intentionally retained focus during sleep. Blur it before the
    // click so this assertion observes delivery rather than stale focus.
    const resumedPoint=await evaluate('(()=>{const d=document.getElementById("draft");d.blur();const r=d.getBoundingClientRect();return {x:r.x+40,y:r.y+35}})()');
    const resumedVideo=await a.locator('video').boundingBox();
    await a.mouse.click(resumedVideo.x+resumedPoint.x/1280*resumedVideo.width,resumedVideo.y+resumedPoint.y/720*resumedVideo.height);
    await wait('resumed field focused',async()=>await evaluate('document.activeElement.id')==='draft');
    await a.keyboard.press('End');
    await wait('remote caret at end',async()=>await evaluate('document.getElementById("draft").selectionStart')===before.draft.length);
    // Forward the physical modifier chord, as a human keyboard does.
    await a.keyboard.press('Shift+Digit1');
    await wait('keyboard works after wake',async()=> (await snapshot()).draft===before.draft+'!');
    await a.keyboard.press('Backspace');
    await wait('draft restored after input check',async()=> (await snapshot()).draft===before.draft);
    await a.screenshot({path:artifactDir+'/resumed.png'});
    results.push({case:'sleep/wake preserves live page identity, form, scroll and JS state',passed:true,wakeMs,beforeSleepTicks:beforeSleep.ticks,afterWakeTicks:after.ticks});
    assert.ok(asleepCost.cpu<awakeCost.cpu,'Sleeping must actually lower container CPU');

    await a.getByRole('tab',{name:'Notes',exact:true}).click();
    await post('agent',{id:agent,active:true});
    await wait('agent-only awake',async()=>{const s=await state();return s.agents===1&&s.viewers===0&&s.state==='awake';});
    // An abandoned worker cannot pin a room forever; the real lease expires.
    await wait('abandoned agent expires into sleep',async()=> (await state()).state==='sleeping',38000);
    results.push({case:'expired agent lease allows sleep',passed:true});

    await a.setViewportSize({width:390,height:844});
    await a.getByRole('tab',{name:'Browser',exact:true}).click();
    await ready(a);
    await a.screenshot({path:artifactDir+'/mobile.png'});
    assert.ok(await a.locator('video').isVisible());
    await writeFile(artifactDir+'/results.json',JSON.stringify({results,awakeCost,agentCost,asleepCost,decodedFPS,inputToVisibleMs,client:await a.evaluate(()=>window.nekoPrototype.stats())},null,2)+'\n');
    console.log(JSON.stringify({results,awakeCost,agentCost,asleepCost,decodedFPS,inputToVisibleMs,artifactDir},null,2));
  } catch(error) {
    await a.screenshot({path:artifactDir+'/failure.png'}).catch(()=>{});
    try { await writeFile(artifactDir+'/failure-state.json',JSON.stringify({remote:await snapshot(),localFocus:await a.evaluate(()=>({id:document.activeElement.id,tag:document.activeElement.tagName}))},null,2)); } catch {}
    console.error('Verification artifact directory:',artifactDir);
    throw error;
  }
});
