// Runs on a disposable Mac with a real native app and make dev-local.
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { documentHTML, measurePaints } from './motion.mjs';
import { motionRecording, movingPage } from './sustained-page.mjs';
import { observeSustained } from './sustained-viewer.mjs';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withSharedContext } from '../../web/scripts/browser/client.mjs';

const run = process.env.REPLAY_NAME;
assert.match(run, /^mv-\d+-\d+(?:-r[1-3])?$/);
const runtime = '/tmp/chiso-' + run;
const base = 'http://127.0.0.1:8341';
const out = process.env.REPLAY_OUTPUT;
const report = {sha:process.env.GITHUB_SHA, run, frames:[]};
const files = await readdir(runtime, {recursive:true});
const server = JSON.parse(await readFile(path.join(runtime,files.find(p => p.endsWith('/server.url')))));
assert.ok([base,'http://localhost:8341'].includes(server.url));
const sustained = Boolean(process.env.REPLAY_MOTION_CASE);
const recording=motionRecording();
let loads = 0;
report.inputEvents=[];
async function waitEvent(after, predicate) {
  for (let i=0;i<100;i++) {
    const event=report.inputEvents.find(e=>e.seq>=after && predicate(e));
    if(event) return event;
    await delay(40);
  }
  throw Error('Missing source event after '+after+': '+predicate);
}
const nextSeq=()=>1+Math.max(-1,...report.inputEvents.map(e=>e.seq));
const source = createServer((req,res) => {
  if (sustained && recording.handle(req,res)) return;
  if (req.url === '/event' && req.method==='POST') {
    let body='';
    req.setEncoding('utf8').on('data',chunk=>body+=chunk).on('end',()=>{
      report.inputEvents.push(JSON.parse(body));
      res.writeHead(204).end();
    });
    return;
  }
  if (req.url === '/foreground') {
    res.writeHead(200,{'content-type':'text/html','cache-control':'no-store'});
    return res.end(`<!doctype html><title>Foreground typing</title>
      <input id="local" autocapitalize="none" autocorrect="off" spellcheck="false" aria-label="Local draft" style="background:#f9d735;width:200px;height:32px">
      <script>window.events=[];
      for (const type of ['focus','blur','keydown','input','keyup']) {
        local.addEventListener(type,e=>events.push({type,key:e.key,trusted:e.isTrusted}));
      }</script>`);
  }
  if (req.url !== '/document') return res.writeHead(404).end();
  loads++;
  res.writeHead(200,{'content-type':'text/html','cache-control':'no-store'});
  res.end(sustained ? movingPage(randomUUID(),false) : documentHTML(randomUUID()));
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
  await bar.locator('.owner').filter({hasText:/No controller|Viewer|Mac user/}).waitFor();
  assert.equal(await bar.getByRole('combobox').inputValue(),report.target);
  assert.equal(await bar.getByRole('button',{name:'Take control'}).count(),1);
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
  await native('screencapture',['-x','-m',screenshot]);
  await native(process.env.REPLAY_FOCUS_HELPER,['browser',screenshot]);
  await native(process.env.REPLAY_FOCUS_HELPER,['type','a']);
  for(let i=0;i<40;i++) {
    report.focusBefore=await foregroundState();
    if(report.focusBefore.value.toLowerCase()==='a') break;
    await delay(100);
  }
  assert.equal(report.focusBefore.active,opened.id);
  assert.equal(report.focusBefore.field,'local');
  assert.equal(report.focusBefore.focused,true);
  assert.equal(report.focusBefore.value.toLowerCase(),'a');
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
const state=async()=>(await mcp('evaluate',{id:report.target,script:
  'return {marker:document.documentElement.dataset.load, draft:document.querySelector("#draft")?.value}'})).value;
const paint=async color=>mcp('evaluate',{id:report.target,script:`document.documentElement.style.background=${JSON.stringify(color)}; return true;`});
async function observeViewers() {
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
    report.chat=process.env.REPLAY_OWNER_CHAT;
    const peer=sustained ? null : await createChat(desktop);
    report.target=(await mcp('new_tab',{background:true,url:sourceURL})).id;
    assert.equal((await mcp('tabs')).tabs[0].id,report.target);
    for(let i=0;i<50 && !(await state())?.marker;i++) await delay(200);
    assert.equal((await state()).draft,'');
    report.before=await state();
    assert.ok(report.before.marker);assert.equal(report.before.draft,'');
    if(sustained) {
      await mcp('type',{id:report.target,selector:'#draft',text:'Mac motion draft'});
      await prepareForeground();
      return observeSustained({desktop,report,openPane,native,nativeProbe,foregroundState,
        state,requests,run,out,getJournal:recording.journal,startMotion:recording.start});
    }
    await prepareForeground();
    await openPane(desktop,1360,860);
    await sample(desktop,'desktop red',[190,48,72]);
    const helper = (...args) => native(process.env.REPLAY_FOCUS_HELPER,args);
    const bar=p=>p.locator('chiso-browser-view header');
    const control=async(p,action)=>bar(p).getByRole('button',{name:action,exact:true}).click();
    async function toolbar(p,owner,button) {
      await bar(p).getByText(owner,{exact:true}).waitFor();
      await bar(p).getByRole('button',{name:button,exact:true}).waitFor();
      return {owner,button,overflow:await bar(p).evaluate(el=>el.scrollWidth-el.clientWidth)};
    }
    async function waitNative(label) {
      for(let i=0;i<50;i++) {
        try {await helper('has-control',label);return} catch {await delay(150)}
      }
      throw Error('Missing native control '+label);
    }
    async function layout(p, previous) {
      const host=p.locator('chiso-browser-view');
      const sample=await p.waitForFunction(([el,old])=>{
        const viewport=el.renderRoot.querySelector('.viewport'), canvas=viewport.querySelector('canvas');
        const w=viewport.clientWidth,h=viewport.clientHeight;
        if(old && w===old.w && h===old.h) return;
        if(el.hasControl && w===el.paintedViewport?.cssWidth && h===el.paintedViewport.cssHeight)
          return {w,h,pixels:[canvas.width,canvas.height]};
      },[await host.elementHandle(),previous],{timeout:10000});
      const frame=await sample.jsonValue();
      const source=await waitEvent(0,e=>e.type==='layout' && e.w===frame.w && e.h===frame.h);
      return {...source,pixels:frame.pixels};
    }
    const middle=t=>({x:t.x/t.w,y:t.y/t.h});
    async function corners(p,label,t) {
      const hits=[];
      for(const id of ['TL','TR','BL','BR']) {
        const x=id.endsWith('L')?2:t.w-2, y=id.startsWith('T')?2:t.h-2;
        const point=await viewerPoint(p,{x:x/t.w,y:y/t.h}), seq=nextSeq();
        await p.mouse.click(point.x,point.y);
        const hit=await waitEvent(seq,e=>e.type==='click');
        hits.push(hit);
        assert.ok(hit.trusted && hit.target===id && Math.abs(hit.x-x)<=2 && Math.abs(hit.y-y)<=2,
          JSON.stringify({label,id,x,y,hit}));
      }
      (report.corners??=[]).push({label,source:[t.w,t.h],pixels:t.pixels,hits});
      await p.screenshot({path:path.join(out,label+'.png')});
    }
    async function viewerPoint(p,fraction) {
      return p.locator('chiso-browser-view canvas').evaluate((el,pt)=>{
        const r=el.getBoundingClientRect(),scale=Math.min(r.width/el.width,r.height/el.height);
        return {x:r.x+r.width/2+(pt.x-.5)*el.width*scale,y:r.y+r.height/2+(pt.y-.5)*el.height*scale};
      },fraction);
    }
    const generation=p=>p.locator('chiso-browser-view').evaluate(el=>el.control.generation);
    const lateInput=(p,g,type='click')=>p.locator('chiso-browser-view').evaluate((el,msg)=>el.socket.send(JSON.stringify(msg)),
      {type,generation:g,x:0.5,y:0.5});
    await withSharedContext({owner:run+'-phone',contextOptions:{hasTouch:true}}, async({context:phoneContext})=>{
      const phone=await phoneContext.newPage();
      await openPane(phone,390,844);
      await sample(phone,'phone red',[190,48,72]);
      await control(desktop,'Take control');
      report.desktopControl=[await toolbar(desktop,'Viewer 1','Release'),await toolbar(phone,'Viewer 1','Take control')];
      report.edits=[];
      async function expectEdit(label,value,caret=value.length) {
        let editor;
        for(let i=0;i<40;i++) {
          editor=report.inputEvents.filter(e=>e.type==='editor').reduce((a,b)=>a.seq>b.seq?a:b,{seq:-1}).editor ?? {};
          if(editor.value===value && editor.start===caret && editor.end===caret) break;
          await delay(75);
        }
        report.edits.push({label,...editor});
        assert.deepEqual([editor.value,editor.start,editor.end],[value,caret,caret],label);
      }
      const clickEditor=async(p)=>{
        const {x,y}=await viewerPoint(p,(await layout(p)).field);
        await p.mouse.click(x,y);
      };
      await clickEditor(desktop);
      await expectEdit('empty','');
      for(let i=1;i<=5;i++) {
        await desktop.keyboard.type('draft'[i-1]);
        await expectEdit('type '+i,'draft'.slice(0,i));
      }
      const initial=await layout(desktop);
      await corners(desktop,'desktop-initial',initial);
      await desktop.setViewportSize({width:1160,height:730});
      const resized=await layout(desktop,initial);
      assert.notDeepEqual([resized.w,resized.h],[initial.w,initial.h]);
      await corners(desktop,'desktop-resized',resized);
      await clickEditor(desktop); await desktop.keyboard.press('End');
      await desktop.keyboard.press('ArrowLeft'); await expectEdit('left','draft',4);
      await desktop.keyboard.press('Backspace'); await expectEdit('delete','drat',3);
      await desktop.keyboard.press('End'); await expectEdit('end','drat');
      const pasted=' café\nsecond line', body='drat'+pasted;
      await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:base});
      await desktop.evaluate(t=>navigator.clipboard.writeText(t),pasted);
      await desktop.keyboard.press('Meta+v'); await expectEdit('paste',body);
      const ime=await context.newCDPSession(desktop);
      const preedit=t=>ime.send('Input.imeSetComposition',{text:t,selectionStart:t.length,selectionEnd:t.length});
      await preedit('ni'); await expectEdit('preedit',body+'ni');
      await ime.send('Input.insertText',{text:'你'}); await expectEdit('commit',body+'你');
      await preedit('pending'); await expectEdit('unfinished',body+'你pending');
      const displaced=await generation(desktop);
      await control(phone,'Take control'); await toolbar(desktop,'Viewer 2','Take control');
      await expectEdit('takeover',body+'你');
      await clickEditor(phone); await phone.keyboard.press('Meta+ArrowDown'); await phone.keyboard.type('!');
      report.finalDraft=body+'你!';
      await expectEdit('successor',report.finalDraft);
      const phoneSize=await layout(phone);
      await corners(phone,'phone-owner',phoneSize);
      await desktop.setViewportSize({width:1430,height:875});
      await desktop.locator('chiso-browser-view').evaluate((el,g)=>el.socket.send(JSON.stringify(
        {type:'resize',generation:g,width:601,height:441})),displaced);
      await delay(800);
      const latest=report.inputEvents.filter(e=>e.type==='layout').sort((a,b)=>b.seq-a.seq)[0];
      assert.deepEqual([latest.w,latest.h],[phoneSize.w,phoneSize.h]);
      report.passive=await desktop.locator('chiso-browser-view').evaluate(el=>{
        const c=el.renderRoot.querySelector('canvas'), r=c.getBoundingClientRect();
        const scale=Math.min(r.width/c.width,r.height/c.height);
        return {pane:[r.width,r.height],fitted:[c.width*scale,c.height*scale],
          frame:el.paintedViewport,fitStyle:getComputedStyle(c).objectFit,
          overflow:document.documentElement.scrollWidth-innerWidth};
      });
      assert.equal(report.passive.fitStyle,'contain'); assert.equal(report.passive.overflow,0);
      assert.deepEqual(report.passive.frame,{cssWidth:phoneSize.w,cssHeight:phoneSize.h});
      await desktop.screenshot({path:path.join(out,'passive-desktop.png')});
      await ime.send('Input.insertText',{text:'late'}); await ime.detach();
      const lateCommit=()=>desktop.locator('chiso-browser-view').evaluate((el,g)=>
        el.socket.send(JSON.stringify({type:'commit',text:'late',generation:g})),displaced);
      await lateCommit(); await delay(250); await expectEdit('late commit',report.finalDraft);
      await control(desktop,'Take control'); await toolbar(phone,'Viewer 1','Take control');
      await lateCommit(); await delay(250); await expectEdit('stale after reacquisition',report.finalDraft);
      const first=await generation(desktop);
      const desktopTarget=await layout(desktop);
      const scroll=await viewerPoint(desktop,desktopTarget.scroll);
      await desktop.mouse.move(scroll.x,scroll.y);
      await desktop.mouse.wheel(0,96);
      report.wheel=await waitEvent(0,e=>e.type==='wheel');
      await waitEvent(report.wheel.seq,e=>e.type==='scroll' && e.scroll>0);
      await delay(350);
      report.settledOffset=report.inputEvents.filter(e=>e.type==='scroll').at(-1).scroll;
      report.focusDuring=await foregroundState();
      await helper('type','b');
      await delay(300);
      report.focusAfterKey=await foregroundState();
      assert.equal(report.focusAfterKey.value,'ab');
      await expectEdit('local key',report.finalDraft);
      await desktop.screenshot({path:path.join(out,'desktop.png')});
      const button=await viewerPoint(desktop,middle(desktopTarget));
      await desktop.mouse.move(button.x,button.y);
      let seq=nextSeq();
      await desktop.mouse.down();
      const takeoverDown=await waitEvent(seq,e=>e.type==='mousedown' && e.target==='mark');
      await desktop.mouse.move(button.x+8,button.y,{steps:2});
      report.interruptedDrag=await waitEvent(seq,e=>e.type==='mousemove' && e.target==='mark' && e.x>desktopTarget.x+3);
      await control(phone,'Take control');
      const second=await generation(phone);
      report.phoneControl=[await toolbar(desktop,'Viewer 2','Take control'),await toolbar(phone,'Viewer 2','Release')];
      report.takeoverUp=await waitEvent(report.interruptedDrag.seq+1,e=>e.type==='mouseup');
      await desktop.mouse.up();
      await delay(200);
      const target=await layout(phone);
      seq=nextSeq();
      await lateInput(desktop,first,'up');
      await lateInput(desktop,first);
      await delay(200);
      assert.equal(nextSeq(),seq);
      let phoneButton=await viewerPoint(phone,middle(target));
      await phone.mouse.move(phoneButton.x-5,phoneButton.y);
      report.successorMove=await waitEvent(seq,e=>e.type==='mousemove' && e.target==='mark');
      assert.ok(report.successorMove.trusted && report.successorMove.buttons===0,'missing unpressed successor move');
      seq=nextSeq();
      await phone.touchscreen.tap(phoneButton.x,phoneButton.y);
      report.successorClick=await waitEvent(seq,e=>e.type==='click' && e.target==='mark');
      await sample(desktop,'phone tap green',[40,124,80]);
      const start=await viewerPoint(phone,target.start),end=await viewerPoint(phone,target.end);
      await phone.mouse.move(start.x,start.y);
      await phone.mouse.down();
      await phone.mouse.move(end.x,end.y,{steps:8});
      await phone.mouse.up();
      report.selection=await waitEvent(report.successorClick.seq+1,e=>e.type==='mouseup' && e.target==='phrase');
      report.focusAfterHandoff=await foregroundState();
      // Releasing with a button held must end the gesture before the next owner.
      const pressMark=async()=>{
        const seq=nextSeq();
        await phone.mouse.move(phoneButton.x,phoneButton.y);
        await phone.mouse.down();
        return waitEvent(seq,e=>e.type==='mousedown' && e.target==='mark');
      };
      const cancelDown=await pressMark();
      await phone.locator('chiso-browser-view').evaluate(view=>view.renderRoot.querySelector('canvas').releasePointerCapture(view.activePointer));
      await phone.mouse.up();
      report.captureLostUp=await waitEvent(cancelDown.seq+1,e=>e.type==='mouseup').catch(()=>null);
      const releaseDown=await pressMark();
      await bar(phone).getByRole('button',{name:'Release',exact:true}).press('Enter');
      report.releasedUp=await waitEvent(releaseDown.seq+1,e=>e.type==='mouseup').catch(()=>null);
      await phone.mouse.up();
      report.released=[await toolbar(desktop,'No controller','Take control'),await toolbar(phone,'No controller','Take control')];
      report.sourceEvents=(await mcp('evaluate',{id:report.target,script:'return motion.events'})).value;
      const clicks=report.sourceEvents.filter(e=>e.type==='click' && e.target==='mark');
      assert.equal(clicks.length,1);

      assert.ok(report.successorClick.trusted && Math.abs(report.successorClick.x-target.x)<3 && Math.abs(report.successorClick.y-target.y)<3);
      assert.equal(report.selection.selection,'Select these exact words');
      assert.ok(report.selection.trusted && report.takeoverUp.trusted);
      assert.ok(report.wheel.trusted && report.wheel.target==='scrollBody' && report.wheel.dy>0);
      await helper('press','Close utility pane');
      for(let i=0;i<50 && (await nativeProbe({action:'tabs'})).visible;i++) await delay(100);
      report.closedBefore=await nativeProbe({action:'tabs'});
      await helper('composer');await helper('type','c');await delay(200);
      report.chatComposer=JSON.parse((await helper('state')).stdout);
      await observeMotion(desktop);
      report.closedAfter=await nativeProbe({action:'tabs'});
      await native('screencapture',['-x',path.join(out,'native-chat.png')]);
      await control(phone,'Take control');
      await toolbar(phone,'Viewer 2','Release');
      await lateInput(phone,second);
      await mcp('select_tab',{id:report.target});
      await helper('expand-focused-control','Chat');
      await waitNative('Shared control owner');
      await helper('press','Shared control owner');
      await delay(500);
      try {await helper('has-control','Open utility pane');await helper('press','Open utility pane')} catch {}
      await waitNative('Take control');
      report.nativeBeforeTake=await nativeProbe({action:'tabs'});
      assert.equal(report.nativeBeforeTake.active,report.target);
      await native('screencapture',['-x',path.join(out,'native-take.png')]);
      const third=await generation(phone);
      await helper('press','Take control');
      report.localControl=[await toolbar(desktop,'Mac user','Take control'),await toolbar(phone,'Mac user','Take control')];
      await lateInput(phone,third);
      await native('screencapture',['-x',path.join(out,'native-local.png')]);
      report.wrongChatClose=await desktop.evaluate(([peer,id])=>new Promise(resolve=>{
        const ws=new WebSocket('ws://'+location.host+'/api/sdk-chats/'+peer+'/browser/local-mac/tabs/'+encodeURIComponent(id)+'/view');
        ws.onclose=e=>resolve(e.code);
      }),[peer,report.target]);
      assert.equal(report.wrongChatClose,1008);
      await desktop.close();
      await toolbar(phone,'Mac user','Take control');
      await helper('press','Release');
      await toolbar(phone,'No controller','Take control');
      await helper('press','Close utility pane');
      await paint('#4468bc');
      await sample(phone,'remaining phone blue',[68,104,188]);
      await phone.screenshot({path:path.join(out,'phone.png')});
      await control(phone,'Take control');
      await toolbar(phone,'Viewer 2','Release');
      phoneButton=await viewerPoint(phone,middle(await layout(phone)));
      const disconnectDown=await pressMark();
      report.pressStarts={takeover:takeoverDown.seq,captureLoss:cancelDown.seq,
        release:releaseDown.seq,disconnect:disconnectDown.seq};
      await phone.close();
      report.disconnectUp=await waitEvent(disconnectDown.seq+1,e=>e.type==='mouseup').catch(()=>null);
    });
  });
  if(sustained) {
    assert.equal(loads,1);
    assert.ok(!report.focusGap,report.focusGap);
    if(process.env.REPLAY_WINDOW_OUTPUT) {
      for(const state of [report.composerDuringCapture,report.composerAfterMotion,report.composerAfterDetach]) {
        assert.ok(state.focused);
        assert.equal(state.draft.toLowerCase(),'cd');
      }
    }
    report.passed=true;
    return;
  }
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
  assert.deepEqual(report.after,{marker:report.before.marker,draft:report.finalDraft});
  report.reattached=await mcp('tabs');
  assert.equal(report.reattached.tabs[0].id,report.target);
  assert.equal(report.reattached.visible,false);
  report.focusAfterReattach=await foregroundState();
  report.eventsAfterReattach=(await mcp('evaluate',{id:report.target,script:'return motion.events'})).value;
  assert.deepEqual(report.eventsAfterReattach.filter(e=>e.type==='click' && e.target==='mark'),
    report.sourceEvents.filter(e=>e.type==='click' && e.target==='mark'));
  // Read the source journal after reattachment, including events from a late
  // release. Button activation and document capture are independent listeners.
  const journal=report.eventsAfterReattach;
  const counts=(start,end)=> {
    const events=journal.slice(start,end);
    return {button:events.filter(e=>e.type==='activation').length,
      document:events.filter(e=>e.type==='click').length};
  };
  const press=report.pressStarts;
  report.cancellations={
    takeover:counts(press.takeover,report.successorMove.seq),
    captureLoss:counts(press.captureLoss,press.release),
    release:counts(press.release,press.disconnect),
    disconnect:counts(press.disconnect,journal.length)
  };
  report.deliberate=counts(report.successorMove.seq,journal.find(e=>
    e.seq>report.successorClick.seq && e.type==='mousedown').seq);
  assert.deepEqual(report.deliberate,{button:1,document:1});
  for(const [name,count] of Object.entries(report.cancellations))
    assert.deepEqual(count,{button:0,document:0},name);
  assert.ok([...report.desktopControl,...report.phoneControl,...report.localControl,...report.released].every(s=>s.overflow===0));
  assert.equal(loads,1);
  const log=await readFile(path.join(out,'dev-local.log'),'utf8');
  report.starts=log.split('chat browser capture started: '+report.target).length-1;
  report.stops=log.split('chat browser capture stopped: '+report.target).length-1;
  assert.deepEqual([report.starts,report.stops],[2,2]);
  for(const state of [report.focusDuring,report.focusAfterKey,report.focusAfterHandoff]) {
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
  for(const up of [report.captureLostUp,report.releasedUp,report.disconnectUp])
    assert.ok(up?.trusted && up.buttons===0 && up.target!=='mark','missing cancellation release');
  report.passed=true;
}
try {
  await observeViewers();
} catch(error) {
  report.error=String(error);
  throw error;
} finally {
  source.closeAllConnections();source.close();
  report.documentRequests=loads;
  await writeFile(path.join(out,'viewers.json'),JSON.stringify(report,null,2)+'\n');
}
