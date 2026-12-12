// Real Chromium + sessiond + published Unified. Only run inside the CI DTU.
import assert from 'node:assert/strict';
import { spawn, execFile as callbackExec } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { readFile, writeFile, mkdir, readdir, copyFile, chmod, lstat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

assert.equal(process.env.GITHUB_ACTIONS,'true','Disposable CI only');
await readFile('/.dockerenv');
assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED,'0');
const execFile=promisify(callbackExec);
const {Agent,fetch}=createRequire(new URL('../../sdk-chat/unified-stream.mjs',import.meta.url))('undici');
const root=resolve(new URL('../..',import.meta.url).pathname);
const evidence='/evidence', base='http://127.0.0.1:8313';
const results=[];
let activePage;
const secret=process.env.ANTHROPIC_API_KEY || '';
const redactions=new Set([secret].filter(Boolean));
const safe=value=>{let text=String(value);for(const secret of redactions)text=text.replaceAll(secret,'[REDACTED]');return text;};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(label,inspect,timeout=120000) {
  const end=Date.now()+timeout;
  while(Date.now()<end){const value=await inspect();if(value)return value;await delay(250);}
  throw Error('Timed out: '+label);
}
async function observe(name,action) {
  try {const detail=await action();results.push({name,passed:true,...detail});}
  catch(error){
    results.push({name,passed:false,error:safe(error.message)});
    if(activePage&&!activePage.isClosed())try{await activePage.screenshot({path:join(evidence,name.replace(/[^a-z0-9]+/gi,'-')+'-failed.png')});}catch{}
  }
  await writeFile(join(evidence,'summary.json'),JSON.stringify({commit:process.env.CHISO_VERIFY_COMMIT,release:process.env.CHISO_VERIFY_RELEASE_TAG || null,results},null,2));
}
function child(program,args,env,label) {
  const log=createWriteStream('/home/twin/logs/'+label+'.log');
  const process=spawn(program,args,{cwd:root,env,detached:true,stdio:['ignore','pipe','pipe']});
  process.stdout.pipe(log,{end:false});process.stderr.pipe(log,{end:false});
  process.once('close',()=>log.end());
  process.on('error',error=>log.write(safe(error.message)));
  return process;
}
function terminate(process) {
  if(process && process.exitCode===null){try{globalThis.process.kill(-process.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}}
}
async function api(page,path,method='GET',body) {
  return page.evaluate(async({path,method,body})=>{
    const response=await fetch(path,{method,headers:body?{'Content-Type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{})});
    const text=await response.text();let data;try{data=JSON.parse(text);}catch{}
    return {status:response.status,text,data};
  },{path,method,body});
}
async function newChat(page) {
  // Settings is restored by history navigation. Dismiss its real dialog before
  // using the sidebar, rather than forcing a click through the modal.
  await page.getByRole('button',{name:'New Chat',exact:true}).waitFor();
  for(let attempt=0;attempt<3&&await page.getByRole('dialog',{name:'Settings',exact:true}).isVisible();attempt++)await page.keyboard.press('Escape');
  await page.getByRole('dialog',{name:'Settings',exact:true}).waitFor({state:'hidden'});
  await page.getByRole('button',{name:'New Chat',exact:true}).click();
  await page.getByRole('textbox',{name:'First message',exact:true}).waitFor();
}
async function native(ctx,path,client) {
  const response=await fetch(ctx.origin+path,{dispatcher:ctx.agent,headers:{Authorization:'Bearer '+ctx.token,...(client?{'X-Amplifier-Client':'chiso-'+client}:{})}});
  assert.equal(response.status,200,'Native read '+path);
  return response.json();
}
async function stop(ctx) {
  await ctx.browser?.close();
  if(activePage===ctx.page)activePage=undefined;
  terminate(ctx.chiso);
  if(ctx.runtime)for(const pid of await readdir('/proc')){
    if(!/^\d+$/.test(pid))continue;
    try{
      const env=await readFile('/proc/'+pid+'/environ','utf8');
      const args=await readFile('/proc/'+pid+'/cmdline','utf8');
      if(env.split('\0').includes('XDG_RUNTIME_DIR='+ctx.runtime)&&args.split('\0')[1]==='sessiond')process.kill(Number(pid),'SIGTERM');
    }catch(error){if(!['ENOENT','EACCES','ESRCH'].includes(error.code))throw error;}
  }
  terminate(ctx.unified);
  if(ctx.unified)await until('owned Unified stopped',()=>ctx.unified.exitCode!==null||ctx.unified.signalCode!==null,20000);
  await ctx.agent?.close();
  await until('owned Chiso stopped',async()=>{try{await fetch(base,{signal:AbortSignal.timeout(500)});return false;}catch{return true;}},20000);
}
async function start(name,tls) {
  const home='/home/twin/cases/'+name, clientHome=home+'/client', serverHome=home+'/server';
  const data=serverHome+'/.amplifier-unified', clientData=clientHome+'/.amplifier-unified';
  const workspace=home+'/workspace';
  for(const dir of [data+'/config',clientData+'/config/auth',serverHome+'/.amplifier',workspace])await mkdir(dir,{recursive:true,mode:0o700});
  await writeFile(serverHome+'/.amplifier/settings.yaml',JSON.stringify({bundle:{active:'work'},config:{providers:[{
    id:'ci-anthropic',module:'provider-anthropic',
    source:'git+https://github.com/microsoft/amplifier-module-provider-anthropic@da3497908b220548550e8006696c3b64506b2977',
    config:{api_key:'${ANTHROPIC_API_KEY}',default_model:'claude-haiku-4-5-20251001'},
  }]}}));
  await writeFile(data+'/config/server.yaml',JSON.stringify({port:8941,bind:['127.0.0.1'],tls:{method:'none'}}));
  const serverEnv={...process.env,HOME:serverHome,AMPLIFIER_HOME:serverHome+'/.amplifier',AMPLIFIER_WEB_HOME:data};
  if(tls)await execFile('/home/twin/.local/bin/amplifier-unified',['--data-dir',data,'setup-tls'],{env:serverEnv});
  const ca=tls?await readFile(data+'/config/tls/ca.crt','utf8'):undefined;
  const ctx={name,home,workspace,clientHome,clientData,origin:(tls?'https':'http')+'://127.0.0.1:8941',agent:ca?new Agent({connect:{ca}}):undefined,ca};
  ctx.unified=child('/home/twin/.local/bin/amplifier-unified',['--data-dir',data,'--workspace',workspace,'serve'],serverEnv,name+'-unified');
  try {
    await until('real Unified health',async()=>{try{const response=await fetch(ctx.origin+'/api/health',{dispatcher:ctx.agent});await response.body?.cancel();return response.ok;}catch{return false;}});
    ctx.token=(await readFile(data+'/config/auth/control-token','utf8')).trim();
    redactions.add(ctx.token);
    await copyFile(data+'/config/server.yaml',clientData+'/config/server.yaml');
    await writeFile(clientData+'/config/auth/control-token',ctx.token,{mode:0o600});
    if(tls){await mkdir(clientData+'/config/tls',{recursive:true});await copyFile(data+'/config/tls/ca.crt',clientData+'/config/tls/ca.crt');}
    ctx.runtime='/tmp/chiso-dtu-'+name;
    await mkdir(ctx.runtime+'/config/chiso',{recursive:true});
    await mkdir(ctx.runtime+'/data/chiso/sdk-chat',{recursive:true});
    await writeFile(ctx.runtime+'/config/chiso/config.toml','[ai]\ndefault_harness = "amplifier-unified"\n');
    await writeFile(ctx.runtime+'/data/chiso/sdk-chat/agent-library.json',JSON.stringify({'amplifier-unified':true}));
    const env={...process.env,HOME:clientHome,AMPLIFIER_HOME:serverHome+'/.amplifier'};
    const air=home+'/air';
    await writeFile(air,'#!/bin/bash\nexec '+JSON.stringify(process.env.CHISO_VERIFY_BINARY)+' serve --addr 127.0.0.1:8313 --no-auth\n',{mode:0o755});
    ctx.chiso=child('make',['-o','web-public','-o','sdk-chat-deps','dev-local','AIR='+air,'DEV_LOCAL_NAME=dtu-'+name],env,name+'-chiso');
    await until('make dev-local',async()=>{if(ctx.chiso.exitCode!==null)throw Error('make dev-local exited');try{return (await fetch(base+'/api/config')).ok;}catch{return false;}});
    ctx.browser=await chromium.launch({headless:true});
    ctx.page=await ctx.browser.newPage({viewport:{width:1440,height:1000}});
    activePage=ctx.page;
    await ctx.page.goto(base);
    await ctx.page.getByRole('button',{name:'Terminal',exact:true}).click();
    await ctx.page.getByRole('textbox',{name:'Terminal input'}).waitFor();
    await ctx.page.getByRole('textbox',{name:'Terminal input'}).fill('printf CHISO_DTU_SESSIOND_OK');
    await ctx.page.getByRole('textbox',{name:'Terminal input'}).press('Enter');
    await ctx.page.screenshot({path:join(evidence,name+'-terminal.png')});
    await newChat(ctx.page);
    return ctx;
  } catch(error){await stop(ctx);throw error;}
}
async function probeChannels(ctx,expectedStatus) {
  // The browser and real sessiond are live before exercising the adapter's
  // HTTP, event-stream and ACP paths against the real TLS/auth endpoint.
  const source=`
    import assert from 'node:assert/strict';
    const {UnifiedStream}=await import(process.env.PROBE_STREAM);
    const {attachChisoMcp}=await import(process.env.PROBE_MCP);
    const stream=new UnifiedStream({id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',catalog:true,cwd:process.env.PROBE_WORKSPACE},()=>{},{mountMcp:false});
    const checks=[];
    for(const [name,call] of [
      ['http',()=>stream.request('GET','/api/state',undefined,'model catalog')],
      ['sse',()=>stream.openEventStream()],
      ['websocket',()=>attachChisoMcp(stream.connection,{cwd:process.env.PROBE_WORKSPACE,originFile:'/not-a-real-capability'},stream.nativeId)]
    ]){
      try{const result=await call();result?.controller?.abort();await result?.close?.();throw Error(name+' unexpectedly accepted');}
      catch(error){
        assert.ok(!error.message.includes('unexpectedly accepted'));
        if(name!=='websocket')assert.ok(process.env.PROBE_STATUS.split(',').map(Number).includes(error.status));
        else assert.match(error.message,/MCP attachment is unavailable/);
        checks.push({channel:name,rejected:true,status:error.status??null,message:error.message});
      }
    }
    await stream.close();console.log(JSON.stringify(checks));
  `;
  const output=await execFile(process.execPath,['--input-type=module','-e',source],{cwd:root,timeout:60000,env:{
    ...process.env,HOME:ctx.clientHome,XDG_DATA_HOME:ctx.runtime+'/data',XDG_RUNTIME_DIR:ctx.runtime,
    CHISO_CHAT_MCP_BIN:process.env.CHISO_VERIFY_BINARY,PROBE_WORKSPACE:ctx.workspace,PROBE_STATUS:String(expectedStatus),
    PROBE_STREAM:new URL('../../sdk-chat/unified-stream.mjs',import.meta.url).href,
    PROBE_MCP:new URL('../../sdk-chat/unified-mcp.mjs',import.meta.url).href,
  }});
  return JSON.parse(output.stdout.trim());
}
async function connectionCheck(ctx,label,pattern) {
  const page=ctx.page;
  try {
  const settings=await api(page,'/api/ai/unified/connection');
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('button',{name:'AI',exact:true}).click();
  await page.getByRole('button',{name:/^Amplifier\./}).click();
  await page.getByRole('button',{name:'Connection settings',exact:true}).first().click();
  const host=page.getByRole('combobox',{name:'Amplifier host',exact:true});
  await until('connection settings loaded',()=>page.locator('chiso-agent-library').evaluate(el=>el.showConnection&&!el.connectionBusy));
  if(await host.inputValue()!==settings.data.mode)await host.selectOption(settings.data.mode);
  const response=page.waitForResponse(r=>r.url().endsWith('/api/ai/unified/check')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Save and check',exact:true}).click();
  const checked=await response, text=await checked.text();
  assert.equal(checked.status(),502);assert.match(text,pattern);
  await page.getByText(/Could not reach Unified|Unified rejected the connection/).first().waitFor();
  await page.screenshot({path:join(evidence,ctx.name+'-'+label+'.png')});
  return {status:checked.status(),error:text.trim()};
  } catch(error) {
    // Capture before restore() closes the failing dialog. Keep only public
    // control state; connection fields may contain the private control token.
    await page.screenshot({path:join(evidence,ctx.name+'-'+label+'-dialog-failed.png')});
    const state=await page.locator('chiso-agent-library').evaluate(el=>({
      showConnection:el.showConnection,connectionBusy:el.connectionBusy,
      hostDisabled:el.shadowRoot.querySelector('chiso-ui-select[label="Amplifier host"]')?.disabled,
      selectDisabled:el.shadowRoot.querySelector('chiso-ui-select[label="Amplifier host"]')?.shadowRoot.querySelector('select')?.disabled,
    }));
    throw Error(error.message+'; public connection control state: '+JSON.stringify(state));
  }
}
async function failures(ctx) {
  const page=ctx.page, draft='Keep this first-message draft through isolated connection failures.';
  await page.getByRole('textbox',{name:'First message',exact:true}).fill(draft);
  const tokenFile=ctx.clientData+'/config/auth/control-token', caFile=ctx.clientData+'/config/tls/ca.crt';
  async function restore() {
    await writeFile(tokenFile,ctx.token,{mode:0o600});
    if(ctx.ca)await writeFile(caFile,ctx.ca);
    assert.equal((await api(page,'/api/ai/unified/connection','PUT',{mode:'local',sessionMcp:true})).status,200);
    await page.reload();await newChat(page);
    assert.equal(await page.getByRole('textbox',{name:'First message',exact:true}).inputValue(),draft);
  }
  await observe(ctx.name+' rejected credentials',async()=>{
    try {await writeFile(tokenFile,'chiso-dtu-invalid-control-token');
      const check=await connectionCheck(ctx,'credentials',/HTTP 401|HTTP 403/);
      const channels=await probeChannels(ctx,'401,403');
      return {...check,channels,draftRetained:true};
    } finally {await restore();}
  });
  if(ctx.ca)await observe('HTTPS untrusted CA in Go/HTTP/SSE/WebSocket',async()=>{
    try {
      const fake=ctx.home+'/unrelated-ca.pem';
      await execFile('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',ctx.home+'/unrelated.key','-out',fake,'-days','1','-subj','/CN=Unrelated DTU CA']);
      await copyFile(fake,caFile);
      const check=await connectionCheck(ctx,'untrusted-ca',/Could not reach Unified/);
      const channels=await probeChannels(ctx,0);
      return {...check,channels,draftRetained:true};
    } finally {await restore();}
  });
  if(ctx.ca)await observe('Explicit HTTPS host retains system trust',async()=>{
    try {
      assert.equal((await api(page,'/api/ai/unified/connection','PUT',{mode:'existing',url:ctx.origin,token:ctx.token,sessionMcp:false})).status,200);
      await page.reload();
      const check=await connectionCheck(ctx,'existing-system-trust',/Could not reach Unified/);
      return {...check,channels:await probeChannels(ctx,0)};
    } finally {await restore();}
  });
  await observe(ctx.name+' unreachable host',async()=>{
    try{
      assert.equal((await api(page,'/api/ai/unified/connection','PUT',{mode:'existing',url:'http://127.0.0.1:1',token:'chiso-fixture-only',sessionMcp:false})).status,200);
      await page.reload();
      return {...await connectionCheck(ctx,'unreachable',/Could not reach Unified/),draftRetained:true};
    }finally{await restore();}
  });
  await observe('Remote plaintext refused ('+ctx.name+')',async()=>{
    const response=await api(page,'/api/ai/unified/connection','PUT',{mode:'existing',url:'http://example.invalid:8941',token:'chiso-fixture-only'});
    assert.equal(response.status,400);return {status:response.status,error:response.text.trim()};
  });
}
async function reply(ctx) {
  assert.ok(secret,'Repository model credential is unavailable');
  const page=ctx.page, query=new URLSearchParams({harness:'amplifier-unified',projectPath:ctx.workspace,provider:'ci-anthropic'});
  const catalog=await until('real provider catalog',async()=>{const r=await api(page,'/api/sdk-chat-catalog?'+query);return r.status===200&&r.data?.models?.length?r.data:false;},180000);
  const model=catalog.models.find(row=>/haiku/i.test(row.id)) || catalog.models.find(row=>/sonnet/i.test(row.id)) || catalog.models[0];
  assert.equal((await api(page,'/api/config','PATCH',{ai:{default_harness:'amplifier-unified',harness_defaults:{'amplifier-unified':{provider:'ci-anthropic',model:model.id,effort:''}}}})).status,200);
  await page.reload();await newChat(page);
  const workspace=ctx.workspace+'/fresh-chat';await mkdir(workspace,{recursive:true});
  await page.getByRole('button',{name:'Session location',exact:true}).click();
  await page.getByRole('menuitem',{name:'Add local folder…',exact:true}).click();
  await page.getByRole('textbox',{name:'Folder path',exact:true}).fill(workspace);
  await page.getByRole('button',{name:'Go',exact:true}).click();
  await page.getByRole('button',{name:'Use this folder',exact:true}).click();
  await page.getByLabel('Provider, model and thinking').filter({hasText:model.label}).waitFor();
  await until('settled New Chat catalog',()=>page.locator('chiso-new-chat').evaluate(el=>!!el.catalog&&!el.catalogLoading&&!el.catalogError&&!el.savedDefaultError&&!el.folderSelecting));
  const marker='CHISO_DTU_'+ctx.name.toUpperCase()+'_OK';
  const requests=[];page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/api/sdk-chats'){requests.push(r.postDataJSON());ctx.attempt=requests.at(-1).creationId;}});
  await page.getByRole('textbox',{name:'First message',exact:true}).fill('Call the read-only Chiso get_chat_goal tool with session_id=self exactly once. Emit no text before the tool. Then reply only '+marker+'. Do not modify anything.');
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/sdk-chats'&&r.request().method()==='POST',{timeout:180000});
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  const created=await response,text=await created.text();assert.equal(created.status(),201,safe(text));
  const chat=JSON.parse(text);
  await page.getByText(marker,{exact:true}).waitFor({timeout:300000});
  const snapshot=await until('native turn complete',async()=>{const row=(await native(ctx,'/api/sessions/'+chat.nativeId,chat.id)).session;return row.status==='idle'?row:false;},60000);
  const inputs=snapshot.messages.filter(row=>row.role==='user'), replies=snapshot.messages.filter(row=>row.role==='assistant');
  const tools=(snapshot.execution?.nodes || []).filter(row=>row.kind==='tool');
  assert.equal(requests.length,1);assert.equal(inputs.length,1);assert.equal(replies.length,1);assert.equal(tools.length,1);
  assert.equal(inputs[0].inputId,chat.id+':opening');assert.equal(tools[0].phase,'completed');
  assert.match(tools[0].label,/get_chat_goal/);assert.ok(tools[0].output.includes(chat.id));assert.match(tools[0].output,/"error":\s*null/);
  await page.screenshot({path:join(evidence,ctx.name+'-reply.png')});
  await page.reload();await page.getByText(marker,{exact:true}).waitFor();
  assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).inputValue(),'');
  return {chatId:chat.id,nativeId:chat.nativeId,openingId:inputs[0].inputId,creationRequests:requests.length,acceptedInputs:inputs.length,replies:replies.length,tools:tools.length,model:model.id,idleTranscriptRecovered:true};
}

await mkdir(evidence,{recursive:true});
const tag=process.env.CHISO_VERIFY_RELEASE_TAG;
if(tag) {
  assert.match(tag,/^v\d+\.\d+\.\d+$/);
  const prefix='https://github.com/kenotron-ms/chiso/releases/download/'+tag+'/';
  const asset='chiso_linux_amd64.tar.gz', checksum=await (await fetch(prefix+'checksums.txt')).text();
  const response=await fetch(prefix+asset);assert.ok(response.ok);
  const bytes=Buffer.from(await response.arrayBuffer());
  const expected=checksum.split('\n').find(line=>line.trim().endsWith(' '+asset))?.trim().split(/\s+/)[0];
  assert.ok(expected);assert.equal(createHash('sha256').update(bytes).digest('hex'),expected);
  await mkdir('/home/twin/release',{recursive:true});await writeFile('/home/twin/release/archive.tar.gz',bytes);
  await execFile('tar',['-xzf','/home/twin/release/archive.tar.gz','-C','/home/twin/release','chiso']);
  assert.ok((await lstat('/home/twin/release/chiso')).isFile(),'Release executable must be a regular file');
  await chmod('/home/twin/release/chiso',0o755);process.env.CHISO_VERIFY_BINARY='/home/twin/release/chiso';
  const version=await execFile(process.env.CHISO_VERIFY_BINARY,['--version']);assert.ok(version.stdout.includes(tag.slice(1)));
  results.push({name:'Published artifact checksum/version',passed:true,tag,sha256:expected,version:version.stdout.trim()});
}
for(const [name,tls] of [['http',false],['https',true]]) {
  // Negative checks mutate the client's connection files. Give the positive
  // journey a new browser, Chiso/sessiond and Unified instance afterward.
  let negative;
  await observe(name+' failure fixture startup',async()=>{negative=await start(name+'-failures',tls);return {origin:negative.origin};});
  if(negative)try{await failures(negative);}finally{await stop(negative);}
  let ctx;
  await observe(name+' real browser/sessiond startup',async()=>{ctx=await start(name,tls);return {origin:ctx.origin};});
  if(!ctx)continue;
  try {await observe(name+' first reply and scoped tool',()=>reply(ctx));}
  finally {
    if(ctx.attempt) {
      try {
        const chat=JSON.parse(await readFile(ctx.runtime+'/data/chiso/sdk-chat/'+ctx.attempt+'.json','utf8'));
        const snapshot=chat.nativeId?(await native(ctx,'/api/sessions/'+chat.nativeId,chat.id)).session:undefined;
        await writeFile(join(evidence,name+'-receipts.json'),JSON.stringify({
          chatId:chat.id,nativeId:chat.nativeId,state:chat.state,nativeStatus:snapshot?.status,
          inputIds:snapshot?.messages?.filter(row=>row.role==='user').map(row=>row.inputId),
          replyCount:snapshot?.messages?.filter(row=>row.role==='assistant').length,
          pendingConfiguration:snapshot?.pendingConfiguration?Object.fromEntries(
            ['commandId','phase','stage','effect','error'].filter(key=>key in snapshot.pendingConfiguration)
              .map(key=>[key,safe(snapshot.pendingConfiguration[key])])):undefined,
          tools:snapshot?.execution?.nodes?.filter(row=>row.kind==='tool').map(row=>({id:row.id,label:row.label,phase:row.phase})),
        },null,2));
      } catch(error) {
        await writeFile(join(evidence,name+'-receipts.json'),JSON.stringify({creationId:ctx.attempt,uncertain:true,error:safe(error.message),nextAction:'Inspect the original DTU attempt; do not replay it.'},null,2));
      }
    }
    await stop(ctx);
  }
}
console.log(JSON.stringify({results},null,2));
assert.ok(results.every(row=>row.passed),'Required DTU observations failed; inspect summary.json');
