// Real browser, sessiond, embedded dependency preparation, and native Codex.
// Uses a fresh Make dev-local profile and owned model transport, never a live app.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, execFile as execCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { withSharedContext } from './browser/client.mjs';
import { startRuntimeProvider } from './codex-runtime-provider.mjs';

const execFile=promisify(execCallback),root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const binary=process.env.CHISO_REGISTRY_VERIFY_BINARY,native=process.env.CHISO_REGISTRY_VERIFY_CODEX;
const artifacts=process.env.CHISO_REGISTRY_VERIFY_DIR;
assert.ok(binary?.startsWith('/')&&native?.startsWith('/')&&artifacts?.startsWith('/'));
assert.ok(!binary.startsWith(join(process.env.HOME,'.local/bin/')),'Use a disposable build');
const sourceLock=JSON.parse(await readFile(join(root,'sdk-chat/package-lock.json'),'utf8'));
assert.equal(Object.values(sourceLock.packages).filter(p=>/^https:\/\/registry\.npmjs\.org\//.test(p.resolved||'')).length,0,'Runtime lock must resolve registry tarballs using configured registry metadata');
await mkdir(artifacts,{recursive:true});
const fixture=await mkdtemp(join(artifacts,'fixture-')),home=join(fixture,'home'),codeHome=join(fixture,'codex-home'),project=join(fixture,'project');
await Promise.all([home,codeHome,project].map(p=>mkdir(p,{recursive:true})));
const profile='registry-'+process.pid,runtime=join(tmpdir(),'chiso-'+profile),cache=join(fixture,'cache');
const provider=await startRuntimeProvider(),requests=[],outside=[];
const registry=http.createServer(async(req,res)=>{
 requests.push(req.url);
 if(!req.url.startsWith('/npm/')){outside.push(req.url);res.writeHead(404);res.end('Registry prefix required');return;}
 try{
  const upstream=await fetch('https://registry.npmjs.org/'+req.url.slice('/npm/'.length),{headers:{accept:req.headers.accept||'application/json'},signal:AbortSignal.timeout(60000)});
  res.statusCode=upstream.status;
  const type=upstream.headers.get('content-type')||'application/octet-stream';res.setHeader('content-type',type);
  if(type.includes('json')){
   const data=await upstream.json();
   for(const value of Object.values(data.versions||{}))if(value.dist?.tarball?.startsWith('https://registry.npmjs.org/'))value.dist.tarball=registryURL+value.dist.tarball.slice('https://registry.npmjs.org/'.length);
   res.end(JSON.stringify(data));
  }else if(upstream.body)Readable.fromWeb(upstream.body).pipe(res);else res.end();
 }catch{if(!res.headersSent)res.statusCode=502;res.end('Owned registry forwarding failed');}
});
await new Promise(r=>registry.listen(0,'127.0.0.1',r));
const registryURL=`http://127.0.0.1:${registry.address().port}/npm/`,config=join(fixture,'npmrc');
const npmCache=(await execFile('npm',['config','get','cache'])).stdout.trim();
await writeFile(config,`registry=${registryURL}\ncache=${npmCache}\naudit=false\nfund=false\nfetch-retries=0\nfetch-timeout=60000\n`);
const catalog=join(fixture,'models.json');
await writeFile(catalog,JSON.stringify({models:[{slug:'gpt-6.2-sol',display_name:'GPT-6.2-Sol',description:'Owned verification model',base_instructions:'Use the owned verification provider.',default_reasoning_level:'low',supported_reasoning_levels:[{effort:'low',description:'Verification'}],shell_type:'shell_command',visibility:'list',supported_in_api:true,priority:1,support_verbosity:true,default_verbosity:'low',apply_patch_tool_type:'freeform',truncation_policy:{mode:'tokens',limit:10000},experimental_supported_tools:[],input_modalities:['text','image'],context_window:500000}]}));
await writeFile(join(codeHome,'auth.json'),JSON.stringify({auth_mode:'apikey',OPENAI_API_KEY:'fixture-native-api-key-fixture-workspace',tokens:null,last_refresh:null}),{mode:0o600});
await writeFile(join(codeHome,'config.toml'),`chatgpt_base_url = ${JSON.stringify(provider.backendURL)}\nmodel_catalog_json = ${JSON.stringify(catalog)}\nmodel = "gpt-6.2-sol"\nmodel_provider = "fixture"\ncli_auth_credentials_store = "file"\n[model_providers.fixture]\nname = "Owned verification provider"\nbase_url = ${JSON.stringify(provider.url)}\nwire_api = "responses"\nrequires_openai_auth = true\n`);
const env=Object.fromEntries(['PATH','TMPDIR','TMP','TEMP','LANG','LC_ALL','TERM','SHELL'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
Object.assign(env,{HOME:home,CODEX_HOME:codeHome,CHISO_CODEX_COMMAND:native,CHISO_DEV_CACHE_HOME:cache,npm_config_userconfig:config,CHISO_DISABLE_UPDATE_CHECK:'1'});
const air=join(fixture,'air');await writeFile(air,`#!/bin/sh\nexec '${binary.replaceAll("'","'\\''")}' serve --addr 127.0.0.1:8313 --no-auth\n`,{mode:0o700});
let server,log='',passed=false;
const until=async(label,inspect,ms=360000)=>{const end=Date.now()+ms;while(Date.now()<end){const value=await inspect();if(value)return value;await new Promise(r=>setTimeout(r,300));}throw Error('Timed out: '+label);};
try{
 assert.equal(await fetch('http://127.0.0.1:8313',{signal:AbortSignal.timeout(1000)}).then(()=>true).catch(()=>false),false,'Verification port occupied');
 server=spawn('make',['-o','web-public','-o','sdk-chat-deps','dev-local','AIR='+air,'DEV_LOCAL_NAME='+profile],{cwd:root,env,detached:true,stdio:['ignore','pipe','pipe']});
 server.stdout.on('data',d=>{log+=d});server.stderr.on('data',d=>{log+=d});
 await until('dev server',async()=>{if(server.exitCode!==null)throw Error('Owned dev server exited');return fetch('http://127.0.0.1:8313/api/health').then(r=>r.ok).catch(()=>false);},45000);
 await withSharedContext({owner:profile,contextOptions:{viewport:{width:1280,height:900}}},async({context})=>{
  const page=await context.newPage();page.setDefaultTimeout(45000);
  await page.goto('http://127.0.0.1:8313');await page.getByRole('button',{name:'Skip for now',exact:true}).click();await page.getByRole('region',{name:'AI setup',exact:true}).waitFor({state:'detached'});await page.getByRole('button',{name:'Terminal',exact:true}).click();await page.getByRole('textbox',{name:'Terminal input'}).waitFor();
  const api=(path,body)=>page.evaluate(async({path,body})=>{const r=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Chiso-Connection-Request':'1'},body:JSON.stringify(body)});const text=await r.text();let data;try{data=JSON.parse(text)}catch{data=text}return{status:r.status,data};},{path,body});
  // The catalog path exercises Prepare(), not a sidecar-path override.
  let choices;
  await until('cold runtime dependency preparation',async()=>{choices=await api('/api/sdk-chat-catalog?harness=codex');return choices.status===200;});
  assert.ok(choices.data.models.some(m=>m.id==='gpt-6.2-sol'));
  const created=await api('/api/sdk-chats',{creationId:crypto.randomUUID().replaceAll('-',''),harness:'codex',provider:'openai',model:'gpt-6.2-sol',effort:'low',projectPath:project,memoryExcluded:true,prompt:'Reply with the owned verification marker.'});
  assert.equal(created.status,201,JSON.stringify(created));const id=created.data.id;
  await until('native completion',async()=>{const c=await api('/api/sdk-chats/'+id);return c.status===200&&c.data.state==='ready';},45000);
  const history=await api('/api/sdk-chats/'+id+'/history');assert.ok(history.data.events.some(e=>e.type!=='input.accepted'&&JSON.stringify(e).includes('NATIVE_PROVIDER_CONFIRMED')));
  await page.goto('http://127.0.0.1:8313/#chat='+id);await page.getByText('NATIVE_PROVIDER_CONFIRMED',{exact:true}).first().waitFor();
  await page.screenshot({path:join(artifacts,'native-chat-started.png')});
  assert.ok(requests.length>0,'Cold preparation must use configured registry');assert.deepEqual(outside,[],'All registry requests retain /npm/');assert.ok(provider.observations.some(o=>o.fixtureApiKey));
  await writeFile(join(artifacts,'verification.json'),JSON.stringify({result:'passed',registryRequests:requests.length,requestsOutsidePrefix:outside.length,catalogModels:choices.data.models.length,nativeReply:'NATIVE_PROVIDER_CONFIRMED',chatId:id},null,2));
  passed=true;
 });
 console.log(JSON.stringify({result:'passed',registryRequests:requests.length,nativeReply:'NATIVE_PROVIDER_CONFIRMED'}));
}finally{
 await writeFile(join(artifacts,'server.log'),log);
 if(server&&server.exitCode===null){process.kill(-server.pid,'SIGTERM');await Promise.race([new Promise(r=>server.once('exit',r)),new Promise(r=>setTimeout(r,5000))]);}
 // Only this Make profile's remaining processes; never a production daemon.
 if(process.platform==='linux')for(const pid of await readdir('/proc'))if(/^\d+$/.test(pid))try{const vars=(await readFile(`/proc/${pid}/environ`)).toString().split('\0');if(vars.includes('XDG_RUNTIME_DIR='+runtime)||vars.includes('CHISO_INSTANCE_XDG_RUNTIME_DIR='+runtime))process.kill(Number(pid),'SIGTERM');}catch{}
 await provider.close();registry.closeAllConnections();await new Promise(r=>registry.close(r));
 if(passed)await rm(runtime,{recursive:true,force:true});
}
