// Runs on a disposable Mac with a real native app and make dev-local.
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { documentHTML, measurePaints } from './motion.mjs';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withSharedContext } from '../../web/scripts/browser/client.mjs';

const run = process.env.REPLAY_NAME;
assert.match(run, /^mv-\d+-\d+$/);
const runtime = '/tmp/chiso-' + run;
const base = 'http://127.0.0.1:8341';
const out = process.env.REPLAY_OUTPUT;
const report = {sha:process.env.GITHUB_SHA, run, frames:[]};
const files = await readdir(runtime, {recursive:true});
const server = JSON.parse(await readFile(path.join(runtime,files.find(p => p.endsWith('/server.url')))));
assert.ok([base,'http://localhost:8341'].includes(server.url));
let loads = 0;
const source = createServer((req,res) => {
  if (req.url === '/foreground') {
    res.writeHead(200,{'content-type':'text/html','cache-control':'no-store'});
    return res.end(`<!doctype html><title>Foreground typing</title>
      <input id="local" aria-label="Local draft" style="background:#f9d735;width:200px;height:32px">
      <script>window.events=[];
      for (const type of ['focus','blur','keydown','input','keyup']) {
        local.addEventListener(type,e=>events.push({type,key:e.key,trusted:e.isTrusted}));
      }</script>`);
  }
  if (req.url !== '/document') return res.writeHead(404).end();
  loads++;
  res.writeHead(200,{'content-type':'text/html','cache-control':'no-store'});
  res.end(documentHTML(randomUUID()));
});
await new Promise(resolve => source.listen(0,'127.0.0.1',resolve));
const sourceURL = 'http://127.0.0.1:'+source.address().port+'/document';
const chatURL = () => base+'/#chat='+report.chat;
async function mcp(action, fields={}) {
  const files = await readdir(runtime, {recursive:true});
  const cap = files.find(p => p.endsWith('/fixture-origin/'+report.chat));
  assert.ok(cap,'chat origin capability');
  const call = spawnSync('bin/chiso-dev',['mcp'], {
    env:{...process.env, XDG_RUNTIME_DIR:runtime, XDG_DATA_HOME:runtime+'/data', XDG_CONFIG_HOME:runtime+'/config',
      CHISO_CHAT_ORIGIN_FILE:path.join(runtime,cap)},
    encoding:'utf8',timeout:25000,input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'browser_action',arguments:{hostId:'local-mac',action,...fields}}})+'\n',
  });
  assert.equal(call.status,0,call.stderr);
  const rpc = JSON.parse(call.stdout);
  assert.ok(!rpc.error && !rpc.result.isError,JSON.stringify(rpc));
  return JSON.parse(rpc.result.content[0].text);
}
async function createChat(page) {
  return page.evaluate(async projectPath => {
    const res = await fetch('/api/sdk-chats',{method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({harness:'claude',projectPath,prompt:'Shared view fixture',memoryExcluded:true,useHarnessDefault:true})});
    if (res.status !== 201) throw Error(await res.text());
    return (await res.json()).id;
  },process.cwd());
}
async function openPane(page,width,height) {
  await page.setViewportSize({width,height});
  await page.goto(chatURL());
  const open=page.getByRole('button',{name:'Open utility pane',exact:true}).first();
  const tile=page.getByRole('button',{name:'Browser',exact:true});
  const bar=page.locator('chiso-browser-view header');
  await open.or(tile).or(bar).first().waitFor();
  if(await open.isVisible()) await open.click();
  await tile.or(bar).first().waitFor();
  if(await tile.isVisible()) await tile.click();
  await bar.getByText('Mac browser',{exact:true}).waitFor();
  await bar.getByText('View only',{exact:true}).waitFor();
  assert.equal(await bar.getByRole('combobox').inputValue(),report.target);
  assert.equal(await bar.getByRole('button',{name:'Take control'}).count(),0);
  assert.equal(await bar.evaluate(el => el.scrollWidth-el.clientWidth),0);
}
async function sample(page,label,expected) {
  const canvas=page.locator('chiso-browser-view canvas');
  await canvas.waitFor({state:'visible'});
  const frame=await page.waitForFunction(([c,rgb]) => {
    const center=[...c.getContext('2d').getImageData(c.width>>1,c.height>>1,1,1).data].slice(0,3);
    if(rgb.every((v,i)=>Math.abs(center[i]-v)<8)) return {width:c.width,height:c.height,center};
  },[await canvas.elementHandle(),expected],{timeout:15000});
  report.frames.push({label,...await frame.jsonValue()});
}
async function requests() {
  return (await readFile(path.join(out,'snapshot-requests.txt'),'utf8')).split('\n').filter(Boolean).length;
}
async function nativeProbe(command) {
  return new Promise((resolve,reject) => {
    const req=request({socketPath:process.env.CHISO_BROWSER_CONTROL_SOCKET,path:'/action',method:'POST',
      headers:{'Content-Type':'application/json'}},res=>{
      let body='';
      res.setEncoding('utf8').on('data',s=>body+=s).on('end',()=>{
        if(res.statusCode!==200) return reject(Error(body));
        try { resolve(JSON.parse(body)); } catch(error) { reject(error); }
      });
    });
    req.on('error',reject);
    req.end(JSON.stringify(command));
  });
}
const native = promisify(execFile);
async function foregroundState() {
  const {active,visible} = await nativeProbe({action:'tabs'});
  const state = await nativeProbe({action:'evaluate',id:report.foreground,script:`
    return {field:document.activeElement?.id, focused:document.hasFocus(),
            value:document.querySelector('#local')?.value, events:window.events};
  `});
  return {active,visible,...state.value};
}
async function prepareForeground() {
  const opened = await nativeProbe({action:'new_tab',url:new URL('/foreground',sourceURL).href});
  report.foreground=opened.id;
  for(let i=0;i<100;i++) {
    const state=await foregroundState();
    if(state.active===opened.id && state.visible && state.value==='') break;
    await delay(150);
  }
  // Locate the fixture's yellow input in the actual Mac window and click it.
  const screenshot=path.join(out,'native-before.png');
  await native('screencapture',['-x',screenshot]);
  await native(process.env.REPLAY_FOCUS_HELPER,['browser',screenshot]);
  await native(process.env.REPLAY_FOCUS_HELPER,['type','a']);
  for(let i=0;i<40;i++) {
    report.focusBefore=await foregroundState();
    if(report.focusBefore.value==='a') break;
    await delay(100);
  }
  assert.equal(report.focusBefore.active,opened.id);
  assert.equal(report.focusBefore.field,'local');
  assert.equal(report.focusBefore.focused,true);
  assert.equal(report.focusBefore.value,'a');
}
async function observeMotion(page) {
  const sample=await measurePaints(page.locator('chiso-browser-view canvas'));
  const {value:source}=await mcp('evaluate',{id:report.target,script:`
    return {visibility:document.visibilityState,count:motion.count,
      callbacks:motion.callbacks.filter(t=>t>=${sample.start} && t<${sample.end}),
      width:innerWidth,height:innerHeight};
  `});
  report.motion={...sample,source};
}
const draft='Shared unsaved Mac draft';
const state=async()=>(await mcp('evaluate',{id:report.target,script:
  'return {marker:document.documentElement.dataset.load, draft:document.querySelector("#draft")?.value}'})).value;
const paint=async color=>mcp('evaluate',{id:report.target,script:`document.documentElement.style.background=${JSON.stringify(color)}; return true;`});
try {
  await withSharedContext({owner:run}, async({context})=>{
    const desktop=await context.newPage();
    await desktop.goto(base);
    report.workspace=await desktop.evaluate(ref=>new Promise((resolve,reject)=>{
      const ws=new WebSocket('ws://'+location.host+'/ws');
      const timer=setTimeout(()=>{ws.close();reject(Error('workspace timeout'))},10000);
      ws.onopen=()=>ws.send(JSON.stringify({type:'create-workspace',cid:98,name:'Mac viewer fixture',clientRef:ref}));
      ws.onmessage=({data})=>{if(typeof data!=='string')return;const m=JSON.parse(data);
        if(m.clientRef!==ref)return;clearTimeout(timer);ws.close();
        if(m.type==='workspace-created')resolve(m.workspaceId);else reject(Error(m.type));};
    }),randomUUID());
    report.chat=await createChat(desktop);
    const peer=await createChat(desktop);
    report.target=(await mcp('new_tab',{background:true,url:sourceURL})).id;
    assert.equal((await mcp('tabs')).tabs[0].id,report.target);
    for(let i=0;i<50 && !(await state())?.marker;i++) await delay(200);
    assert.equal((await state()).draft,'');
    await mcp('type',{id:report.target,selector:'#draft',text:draft});
    report.before=await state();
    assert.ok(report.before.marker);assert.equal(report.before.draft,draft);
    await prepareForeground();
    await openPane(desktop,1360,860);
    await sample(desktop,'desktop red',[190,48,72]);
    const helper = (...args) => native(process.env.REPLAY_FOCUS_HELPER,args);
    report.focusDuring=await foregroundState();
    await helper('type','b');
    await delay(300);
    report.focusAfterKey=await foregroundState();
    assert.equal(report.focusAfterKey.value,'ab');
    await helper('press','Close utility pane');
    for (let i=0;i<50 && (await nativeProbe({action:'tabs'})).visible;i++) await delay(100);
    await helper('has-control','Open utility pane');
    report.closedBefore=await nativeProbe({action:'tabs'});
    assert.equal(report.closedBefore.visible,false);
    await helper('composer');
    await helper('type','c');
    await delay(200);
    report.chatComposer=JSON.parse((await helper('state')).stdout);
    assert.ok(report.chatComposer.focused && report.chatComposer.draft.endsWith('c'));
    await observeMotion(desktop);
    report.closedAfter=await nativeProbe({action:'tabs'});
    assert.equal(report.closedAfter.visible,false);
    await native('screencapture',['-x',path.join(out,'native-chat.png')]);
    await withSharedContext({owner:run+'-phone'}, async({context:phoneContext})=>{
      const phone=await phoneContext.newPage();
      await openPane(phone,390,844);
      await sample(phone,'phone red',[190,48,72]);
      await paint('#287c50');
      await sample(desktop,'desktop green',[40,124,80]);
      await sample(phone,'phone green',[40,124,80]);
      await desktop.screenshot({path:path.join(out,'desktop.png')});
      report.wrongChatClose=await desktop.evaluate(([peer,id])=>new Promise(resolve=>{
        const ws=new WebSocket('ws://'+location.host+'/api/sdk-chats/'+peer+'/browser/local-mac/tabs/'+encodeURIComponent(id)+'/view');
        ws.onclose=e=>resolve(e.code);
      }),[peer,report.target]);
      assert.equal(report.wrongChatClose,1008);
      await desktop.close();
      await paint('#4468bc');
      await sample(phone,'remaining phone blue',[68,104,188]);
      await phone.screenshot({path:path.join(out,'phone.png')});
    });
  });
  await delay(500);
  report.idleStart=await requests();
  await delay(1800);
  report.idleEnd=await requests();
  report.idleVisibility=(await mcp('evaluate',{id:report.target,script:'return document.visibilityState'})).value;
  assert.ok(report.idleStart>0);assert.equal(report.idleStart,report.idleEnd);

  // A fresh lease reopens the real utility via the version-matched CLI.
  const cli=await promisify(execFile)('node',['web/scripts/browser/run.mjs','--owner',run+'-reattach','--','bash',
    'desktop/replay/reattach.sh'],{env:{...process.env,VIEW_URL:chatURL(),VIEW_TARGET:report.target},timeout:65000});
  assert.ok(cli.stdout.includes('Retained blue frame'),cli.stdout);
  report.after=await state();
  assert.deepEqual(report.after,report.before);
  report.reattached=await mcp('tabs');
  assert.equal(report.reattached.tabs[0].id,report.target);
  assert.equal(report.reattached.visible,false);
  report.focusAfterReattach=await foregroundState();
  report.eventsAfterReattach=(await mcp('evaluate',{id:report.target,script:'return motion.events'})).value;
  assert.equal(loads,1);
  const log=await readFile(path.join(out,'dev-local.log'),'utf8');
  report.starts=log.split('chat browser capture started: '+report.target).length-1;
  report.stops=log.split('chat browser capture stopped: '+report.target).length-1;
  assert.deepEqual([report.starts,report.stops],[2,2]);
  for(const state of [report.focusDuring,report.focusAfterKey]) {
    assert.equal(state.active,report.foreground);
    assert.ok(state.visible && state.focused);
    assert.equal(state.field,'local');
    assert.equal(state.events.filter(e=>e.type==='blur').length,0);
  }
  assert.equal(report.focusAfterKey.value,'ab');
  assert.ok(report.focusAfterKey.events.some(e=>e.type==='keydown' && e.trusted && e.key==='b'));
  assert.equal(report.focusAfterReattach.value,'ab');
  assert.equal(report.focusAfterReattach.visible,false);
  assert.equal(report.idleVisibility,'hidden');
  const {draws,initial,elapsedMs,source} = report.motion;
  const changes=draws.filter((draw,i)=>draw.value!==(i ? draws[i-1].value : initial));
  assert.equal(source.visibility,'visible');
  assert.ok(changes.some(draw=>draw.ms<elapsedMs/2) && changes.some(draw=>draw.ms>=elapsedMs/2),
    'expected a painted counter change in each half of the observation');
  report.passed=true;
} catch(error) {
  report.error=String(error);
  throw error;
} finally {
  source.closeAllConnections();source.close();
  report.documentRequests=loads;
  await writeFile(path.join(out,'viewers.json'),JSON.stringify(report,null,2)+'\n');
}
