// Actual npm + Chromium + sessiond observation. Never run on a working host.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, execFile as callbackExec } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startCodexRegistry } from './codex-update-registry.mjs';
import { prepareRuntimeRecoveryFixture, verifyRuntimeRecovery } from './verify-runtime-recovery.mjs';
const execFile=promisify(callbackExec);
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
if(process.env.GITHUB_ACTIONS!=='true'){
 const isolation=await execFile('systemd-detect-virt',['--container']).catch(()=>({stdout:''}));
 assert.equal(isolation.stdout.trim(),'lxc','Requires a disposable hosted CI runner or DTU');
}
const actualPlatform=process.platform+'/'+process.arch;
if(process.env.CHISO_VERIFY_PLATFORM)assert.equal(actualPlatform,process.env.CHISO_VERIFY_PLATFORM);
const artifacts=process.env.CHISO_CODEX_VERIFY_DIR||'/home/ken/artifacts/work246/automated';
await mkdir(artifacts,{recursive:true});
const binary=process.env.CHISO_CODEX_VERIFY_BINARY;
assert.ok(binary&&binary.startsWith('/'),'Provide the built disposable Chiso binary');
const registry=await startCodexRegistry(join(artifacts,'registry'));
const prefix=await mkdtemp(join(tmpdir(),'codex-update-prefix-'));
const config=join(prefix,'npmrc');
await writeFile(config,`@openai:registry=${registry.url}\nprefix=${prefix}\nfetch-retries=0\nfetch-timeout=10000\naudit=false\nfund=false\nupdate-notifier=false\n`);
await mkdir(join(prefix,'codex-home'),{recursive:true});
const recoveryFixture=await prepareRuntimeRecoveryFixture(root,artifacts);
const env={...process.env,CHISO_SDK_CHAT_SIDECAR:recoveryFixture.entry,PATH:recoveryFixture.bin+':'+join(prefix,'bin')+':'+process.env.PATH,npm_config_userconfig:config,CODEX_HOME:join(prefix,'codex-home')};
const command=join(prefix,'bin','codex');
const observations=[];
const capabilities={rosetta:process.platform==='darwin'&&process.arch==='arm64'?'not checked':'not applicable'};
const run=async(program,args,extra={})=>{
 try{const output=await execFile(program,args,{cwd:root,env,maxBuffer:2**22,timeout:120000,...extra});return {code:0,...output};}
 catch(error){return {code:typeof error.code==='number'?error.code:1,signal:error.signal,killed:error.killed,stdout:error.stdout||'',stderr:error.stderr||String(error)};}
};
async function version(){const result=await run(command,['--version']);assert.equal(result.code,0,result.stderr);return result.stdout.trim().replace('codex-cli ','');}
async function install(targetVersion){const result=await run('npm',['install','-g','@openai/codex@'+targetVersion]);assert.equal(result.code,0,result.stderr);assert.equal(await version(),targetVersion);}
const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
const runtimeName='v'+process.pid;
const air=join(artifacts,'air');
await writeFile(air,`#!/bin/bash\nexec ${quote(binary)} serve --addr 127.0.0.1:8313 --no-auth\n`,{mode:0o755});
let server,browser,page,serverLog='';
const until=async(description,inspect,timeout=60000)=>{
 const end=Date.now()+timeout;while(Date.now()<end){const result=await inspect();if(result)return result;await new Promise(r=>setTimeout(r,200));}throw Error('Timed out: '+description);
};
const base='http://127.0.0.1:8313';
async function agent(){return page.evaluate(async()=>{const response=await fetch('/api/ai/library');if(!response.ok)throw Error('library '+response.status);return (await response.json()).agents.find(a=>a.id==='codex');});}
async function reset(version,latest,expectedLatest=latest,expectedError){
 await install(version);registry.setLatest(latest);
 const metadataRequests=()=>registry.requests.filter(request=>decodeURIComponent(request.path.split('?')[0])==='/@openai/codex').length;
 const before=metadataRequests();
 const refresh=async()=>{
  const [response]=await Promise.all([page.waitForResponse(response=>response.url().endsWith('/api/ai/library/codex/refresh')&&response.request().method()==='POST'),page.getByRole('button',{name:'Refresh Codex status',exact:true}).first().click()]);
  assert.equal(response.status(),200);
 };
 await refresh();
 if(metadataRequests()===before){
  // Reinstalling the same package need not change its file fingerprint on
  // every OS. Respect the selected-check cache rather than accepting the
  // preceding scenario's error as evidence about this registry state.
  await new Promise(resolve=>setTimeout(resolve,31000));
  await refresh();
 }
 assert.ok(metadataRequests()>before,'Expected an observed registry check for the new fixture');
 return until('fresh target '+expectedLatest,async()=>{
  const a=await agent();
  // A preceding scenario's error cannot complete a new positive check.
  const matched=expectedError?expectedError.test(a.updateError||''):a.latestVersion===expectedLatest&&a.updateAvailable;
  return a.version===version&&matched&&!a.checking?a:false;
 });
}
async function capture(name){await page.screenshot({path:join(artifacts,name+'.png'),animations:'disabled'});}
async function update(expectedCode,expectedVersion){
 const prior=(await agent()).operation?.id;
 await page.getByRole('button',{name:'Update',exact:true}).click();
 const a=await until('setup outcome',async()=>{const a=await agent();return a.operation?.id!==prior&&['complete','failed'].includes(a.operation?.state)?a:false;});
 assert.equal(a.operation.exitCode,expectedCode,JSON.stringify(a));
 assert.equal(await version(),expectedVersion);
 if(expectedCode===0){
  const settled=await until('installed version refresh',async()=>{const a=await agent();return a.version===expectedVersion&&!a.updateAvailable?a:false;});
  await until('installed version visible',async()=>{const text=await page.locator('chiso-agent-library .details').innerText();return text.includes('Installed version '+expectedVersion)&&!text.includes('Updating…');});
  return settled;
 }
 await until('failed update visible',async()=>{const text=await page.locator('chiso-agent-library .details').innerText();return text.includes('Update check unavailable')&&!text.includes('Updating…');});
 return a;
}
try{
 registry.setVisibleVersions(Object.keys(registry.versions).filter(version=>version.startsWith('0.174.')||version==='0.175.0'||version==='0.175.0-alpha.9-win32-x64'||version.startsWith('0.176.0')));
 const occupied=await fetch(base+'/api/ai/library',{signal:AbortSignal.timeout(1000)}).then(()=>true).catch(()=>false);
 assert.equal(occupied,false,'Verification port already has a server; inspect its owner before rerunning');
 await install('0.174.0');registry.setLatest('0.175.0-alpha.9-win32-x64');
 const baseline=await run('npm',['install','-g','@openai/codex@latest']);
 assert.notEqual(baseline.code,0);assert.match(baseline.stderr,/EBADPLATFORM/);assert.equal(await version(),'0.174.0');
 await writeFile(join(artifacts,'baseline-ebadplatform.log'),baseline.stderr);
 observations.push({case:'actual npm incompatible Windows package',platform:actualPlatform,result:'EBADPLATFORM',preserved:await version()});
 // The controlled command intentionally implements version inspection only.
 // Seed the normal disabled intent before startup so unrelated provider/model
 // discovery cannot become a prerequisite for this update verification.
 const fixtureData=join(tmpdir(),'chiso-'+runtimeName,'data','chiso','sdk-chat');
 await mkdir(fixtureData,{recursive:true});
 await writeFile(join(fixtureData,'agent-library.json'),JSON.stringify({codex:false}));
 server=spawn('make',['-o','web-public','-o','sdk-chat-deps','dev-local','AIR='+air,'DEV_LOCAL_NAME='+runtimeName],{cwd:root,env,detached:true,stdio:['ignore','pipe','pipe']});
 server.stdout.on('data',data=>{serverLog+=data});server.stderr.on('data',data=>{serverLog+=data});
 await until('dev-local server',async()=>{if(server.exitCode!==null)throw Error('dev-local exited: '+serverLog);try{return (await fetch(base+'/api/ai/library')).ok}catch{return false}});
 browser=await chromium.launch({headless:true});page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(60000);
 await page.goto(base);await page.getByRole('button',{name:'Skip for now',exact:true}).click();await page.getByRole('region',{name:'AI setup',exact:true}).waitFor({state:'detached'});await page.getByRole('button',{name:'Terminal',exact:true}).click();
 await page.getByRole('textbox',{name:'Terminal input'}).waitFor();
 await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('button',{name:'AI',exact:true}).click();await page.locator('chiso-agent-library [data-agent="codex"]').click();
 let a=await until('portable release fallback',async()=>{const a=await agent();return a.latestVersion==='0.176.0'&&a.updateAvailable&&!a.checking?a:false;});
 assert.equal(a.updateError,undefined);
 const toggle=page.locator('chiso-agent-library .details').getByRole('switch');
 if(await toggle.getAttribute('aria-checked')==='true'){await toggle.click();await until('disabled intent',async()=>!(await agent()).enabled);}
 await capture('mirror-fallback-desktop');await page.setViewportSize({width:390,height:844});await capture('mirror-fallback-phone');await page.setViewportSize({width:1440,height:1000});
 a=await update(0,'0.176.0');
 observations.push({case:'Windows-only latest resolves and installs a pinned portable stable release through browser/sessiond',agent:a});
 registry.setLatest('0.175.0');
 const stale=await run(binary,['agent-setup','codex','update',command,a.operation.updateTarget]);
 assert.notEqual(stale.code,0);assert.match(stale.stderr,/different version/);assert.equal(await version(),'0.176.0');
 observations.push({case:'changed channel target is rejected before modifying the installation'});
 registry.setVisibleVersions(undefined);registry.setLatest('0.176.1');
 const invalidPayload=await run(binary,['agent-setup','codex','update',command]);
 assert.notEqual(invalidPayload.code,0);assert.match(invalidPayload.stderr,/incompatible platform payload/);assert.equal(await version(),'0.176.0');
 observations.push({case:'mirror recovery preserves platform payload validation'});
 registry.setLatest('0.175.0-alpha.9-win32-x64');
 registry.setVisibleVersions(['0.174.0','0.175.0-alpha.9-win32-x64']);
 const downgrade=await run(binary,['agent-setup','codex','update',command]);
 assert.notEqual(downgrade.code,0);assert.match(downgrade.stderr,/at or above/);assert.equal(await version(),'0.176.0');
 observations.push({case:'mirror fallback cannot downgrade the working installation'});
 registry.setVisibleVersions(undefined);
 await install('0.178.0-alpha.1');registry.setAlpha('0.175.0-alpha.9-win32-x64');
 const alphaFallback=await run(binary,['agent-setup','codex','update',command]);
 assert.equal(alphaFallback.code,0,alphaFallback.stderr);assert.equal(await version(),'0.178.0-alpha.10');
 observations.push({case:'alpha fallback stays in channel and orders alpha.10 after alpha.2 numerically'});
 registry.setAlpha('0.178.0-alpha.2');
 if(process.env.CHISO_CODEX_VERIFY_PROXY){
  const proxy=new URL(process.env.CHISO_CODEX_VERIFY_PROXY);
  assert.equal(proxy.protocol,'https:');assert.equal(proxy.username,'');assert.equal(proxy.password,'');
  // Never reuse synthetic packages as an official native baseline: npm can
  // retain their same-version optional payloads in an existing prefix.
  const nativePrefix=await mkdtemp(join(tmpdir(),'codex-proxy-native-')),nativeConfig=join(nativePrefix,'npmrc');
  await writeFile(nativeConfig,`registry=${proxy.href}\nprefix=${nativePrefix}\nfetch-retries=0\nfetch-timeout=60000\naudit=false\nfund=false\nupdate-notifier=false\n`);
  const nativeEnv={...process.env,npm_config_userconfig:nativeConfig,PATH:join(nativePrefix,'bin')+':'+process.env.PATH,CODEX_HOME:join(nativePrefix,'codex-home')};
  const nativeCommand=join(nativePrefix,'bin','codex');
  const inventory=await run('npm',['view','@openai/codex','versions','--json','--prefer-online'],{env:nativeEnv});assert.equal(inventory.code,0,inventory.stderr);
  const stable=JSON.parse(inventory.stdout).filter(version=>/^\d+\.\d+\.\d+$/.test(version)).sort((a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);return x[0]-y[0]||x[1]-y[1]||x[2]-y[2]});
  const expected=stable.at(-1);assert.ok(expected);
  const bootstrap=await run('npm',['install','-g','@openai/codex@0.176.0','--include=optional'],{env:nativeEnv});assert.equal(bootstrap.code,0,bootstrap.stderr);
  const baseline=await run(nativeCommand,['--version'],{env:nativeEnv});assert.equal(baseline.code,0,baseline.stderr);assert.equal(baseline.stdout.trim(),'codex-cli 0.176.0');
  const updated=await run(binary,['agent-setup','codex','update',nativeCommand],{env:nativeEnv});assert.equal(updated.code,0,updated.stderr);
  const native=await run(nativeCommand,['--version'],{env:nativeEnv});assert.equal(native.code,0,native.stderr);assert.equal(native.stdout.trim(),'codex-cli '+expected);
  observations.push({case:'actual Microsoft proxy installs and runs the official native Codex release through the real setup command',version:expected});
 }
 if(process.env.CHISO_CODEX_VERIFY_FOCUS!=='mirror'){
 observations.push(await verifyRuntimeRecovery(page,recoveryFixture,artifacts));
 const slowStarted=Date.now();
 a=await reset('0.174.1','0.176.0');assert.equal(a.updateAvailable,true);
 a=await update(0,'0.176.0');
 observations.push({case:'slow supported Codex wrapper is discoverable and updateable',baseline:'0.174.1',versionDelayMs:6000,elapsedMs:Date.now()-slowStarted,agent:a});
 a=await reset('0.174.0','0.176.0');assert.equal(a.updateAvailable,true);assert.ok(a.updateTarget);
 for(const [field,value] of [['os',process.platform==='darwin'?'linux':'darwin'],['cpu',process.arch==='arm64'?'x64':'arm64']]){
  const overridden=await run(binary,['agent-setup','codex','update',command],{env:{...env,['npm_config_'+field]:value}});
  assert.notEqual(overridden.code,0);assert.match(overridden.stderr,new RegExp('npm '+field+' override'));assert.equal(await version(),'0.174.0');
  observations.push({case:'incompatible npm '+field+' override rejected before installation',host:actualPlatform,override:value});
 }
 const originalOperation=a.operation?.id;
 const altered=JSON.parse(Buffer.from(a.updateTarget,'base64url').toString());altered.cpu=process.arch==='arm64'?'x64':'arm64';
 const alteredToken=Buffer.from(JSON.stringify(altered)).toString('base64url');
 const rejected=await page.evaluate(async token=>(await fetch('/api/ai/library/codex/update',{method:'POST',headers:{'X-Chiso-Connection-Request':'1','X-Chiso-Update-Target':token}})).status,alteredToken);
 assert.equal(rejected,409);assert.equal((await agent()).operation?.id,originalOperation);assert.equal(await version(),'0.174.0');
 observations.push({case:'selection from a different execution platform is rejected at HTTP boundary',status:rejected});
 const remote=await page.evaluate(async token=>(await fetch('/api/remote-chat/verification-host/api/ai/library/codex/update',{method:'POST',headers:{'X-Chiso-Connection-Request':'1','X-Chiso-Update-Target':token}})).status,a.updateTarget);
 assert.equal(remote,404);assert.equal((await agent()).operation?.id,originalOperation);assert.equal(await version(),'0.174.0');
 observations.push({case:'unsupported remote-host update cannot fall through to local installation',status:remote});
 await page.getByRole('button',{name:'Update',exact:true}).waitFor();
 await capture('compatible-update-desktop');a=await update(0,'0.176.0');await capture('compatible-update-complete');
 observations.push({case:'real browser/sessiond wrapper + native alias install',agent:a});
 a=await reset('0.174.0','0.176.0');assert.equal(a.updateAvailable,true);
 const setupDirectory=join(tmpdir(),'chiso-'+runtimeName,'data','chiso','sdk-chat','agent-setup','codex');
 await mkdir(setupDirectory,{recursive:true});
 await writeFile(join(setupDirectory,'package.json'),JSON.stringify({name:'codex-update-project-scope-fixture',private:true}));
 await writeFile(join(setupDirectory,'.npmrc'),`@openai:registry=${registry.url}project-only/\n`);
 try{
  const projectOnly=await run('npm',['view','@openai/codex@latest','version','--json'],{cwd:setupDirectory});assert.notEqual(projectOnly.code,0);
  a=await update(0,'0.176.0');
  observations.push({case:'setup project npmrc cannot change global update registry scope',agent:a});
 }finally{await rm(join(setupDirectory,'.npmrc'),{force:true});await rm(join(setupDirectory,'package.json'),{force:true});}
 a=await reset('0.174.0','0.176.1','0.176.1',/incompatible platform payload/);assert.equal(a.updateAvailable,false);assert.match(a.updateError,/incompatible platform payload/);assert.equal(await version(),'0.174.0');
 observations.push({case:'mis-tagged applicable payload rejected',agent:a});
 a=await reset('0.174.0','0.176.2','0.176.2',/no payload/);assert.equal(a.updateAvailable,false);assert.match(a.updateError,/no payload/);
 observations.push({case:'missing applicable platform payload rejected',agent:a});
 a=await reset('0.174.0','0.175.0');assert.equal(a.updateAvailable,true);registry.setLatest('0.175.0-alpha.9-win32-x64');
 a=await update(1,'0.174.0');assert.equal(a.updateAvailable,false);
 observations.push({case:'changed tag between display and setup rejected before mutation',agent:a});
 const failedRefresh=await Promise.all([page.waitForResponse(response=>response.url().endsWith('/api/ai/library/codex/refresh')&&response.request().method()==='POST'),page.getByRole('button',{name:'Refresh Codex status',exact:true}).first().click()]);
 assert.equal(failedRefresh[0].status(),200);
 a=await until('changed tag resolves a freshly validated portable target',async()=>{const value=await agent();return value.latestVersion==='0.177.0'&&value.updateAvailable&&!value.checking?value:false;});
 observations.push({case:'refresh after changed tag offers the new validated portable target',agent:a});

 registry.setLatest('0.175.0-alpha.9-win32-x64');registry.setCacheAge(86400);
 const cached=await run('npm',['view','@openai/codex@latest','version','--json','--prefer-online']);assert.equal(cached.code,0,cached.stderr);
 a=await reset('0.174.0','0.175.0');assert.equal(a.updateAvailable,true);assert.equal(a.latestVersion,'0.175.0');registry.setCacheAge(0);
 observations.push({case:'fresh manifest validation supersedes a seeded fresh npm cache',agent:a});
 const customTag=await run('npm',['view','@openai/codex','version','--json'],{env:{...env,npm_config_tag:'alpha-win32-x64'}});
 assert.equal(customTag.code,0,customTag.stderr);assert.equal(JSON.parse(customTag.stdout),'0.175.0-alpha.9-win32-x64');
 const explicitTag=await run('npm',['view','@openai/codex@latest','version','--json'],{env:{...env,npm_config_tag:'alpha-win32-x64'}});
 assert.equal(explicitTag.code,0,explicitTag.stderr);assert.equal(JSON.parse(explicitTag.stdout),'0.175.0');
 observations.push({case:'actual npm unqualified view follows configured tag; explicit channel stays stable',unqualified:JSON.parse(customTag.stdout),explicit:JSON.parse(explicitTag.stdout)});
 a=await reset('0.174.0','9.9.9','9.9.9',/no manifest/);assert.equal(a.updateAvailable,false);assert.match(a.updateError,/no manifest/);
 observations.push({case:'missing channel target fails closed',agent:a});
 a=await reset('0.174.0','0.177.0');assert.equal(a.updateAvailable,true);a=await update(1,'0.174.0');
 await capture('failed-update-preserved');observations.push({case:'failing npm postinstall restores working command',agent:a});
 a=await reset('0.178.0-alpha.1','0.175.0','0.178.0-alpha.2');assert.equal(a.latestVersion,'0.178.0-alpha.2');assert.equal(a.updateAvailable,true);a=await update(0,'0.178.0-alpha.2');
 observations.push({case:'explicit installed alpha stays on alpha',agent:a});
 const platformMetadata=registry.requests.filter(r=>r.path.startsWith('/tar/')).map(r=>r.path);
 assert.ok(platformMetadata.includes(`/tar/0.176.0-${process.platform}-${process.arch}.tgz`));
 assert.equal(platformMetadata.filter(p=>p.includes('win32')).length,0);
 observations.push({case:'actual npm tarballs',paths:platformMetadata});
 if(process.env.CHISO_VERIFY_PUBLIC==='1'){
  // Separate, explicitly selected public-registry installations; this is
  // never a fallback after a fixture installer has started.
  const publicPrefix=await mkdtemp(join(tmpdir(),'codex-public-npm-'));
  const publicConfig=join(publicPrefix,'npmrc');
  await writeFile(publicConfig,`@openai:registry=https://registry.npmjs.org/\nprefix=${publicPrefix}\nfetch-retries=0\nfetch-timeout=10000\naudit=false\nfund=false\nupdate-notifier=false\n`);
  await mkdir(join(publicPrefix,'codex-home'),{recursive:true});
  const publicEnv={...process.env,npm_config_userconfig:publicConfig,CODEX_HOME:join(publicPrefix,'codex-home'),PATH:join(publicPrefix,'bin')+':'+process.env.PATH};
  let result=await run('npm',['install','-g','@openai/codex@0.175.0'],{env:publicEnv});
  await writeFile(join(artifacts,'official-npm-bootstrap.log'),result.stdout+result.stderr);assert.equal(result.code,0,result.stderr);
  const publicCommand=join(publicPrefix,'bin','codex');
  result=await run(binary,['agent-setup','codex','update',publicCommand],{env:publicEnv,timeout:180000});
  await writeFile(join(artifacts,'official-npm-update.log'),result.stdout+result.stderr);assert.equal(result.code,0,result.stderr);
  const installed=await run(publicCommand,['--version'],{env:publicEnv});assert.equal(installed.code,0,installed.stderr);
  const latest=await run('npm',['view','@openai/codex@latest','version','--json','--prefer-online'],{env:publicEnv});assert.equal(latest.code,0,latest.stderr);
  assert.equal(installed.stdout.trim().replace('codex-cli ',''),JSON.parse(latest.stdout));
  observations.push({case:'official public npm update runs actual native executable',platform:actualPlatform,version:installed.stdout.trim()});
  if(process.platform==='linux'){
   result=await run('npm',['install','-g','@deepseek-ai/dsh@latest'],{env:publicEnv});assert.equal(result.code,0,result.stderr);
   result=await run(binary,['agent-setup','deepseek','update',join(publicPrefix,'bin','dsh')],{env:publicEnv});assert.equal(result.code,0,result.stderr);
   const other=await run(join(publicPrefix,'bin','dsh'),['--version'],{env:publicEnv});assert.equal(other.code,0,other.stderr);
   observations.push({case:'existing Linux other-harness npm update route',harness:'deepseek',version:other.stdout.trim()});
  }
  const standalone=await mkdtemp(join(tmpdir(),'codex-public-standalone-'));
  const standaloneBin=join(standalone,'bin');await mkdir(standaloneBin);
  const standaloneEnv={...process.env,CODEX_HOME:join(standalone,'codex-home'),CODEX_INSTALL_DIR:standaloneBin,CODEX_NON_INTERACTIVE:'1',PATH:standaloneBin+':'+process.env.PATH};
  const script=join(standalone,'install.sh');
  const response=await fetch('https://chatgpt.com/codex/install.sh',{signal:AbortSignal.timeout(30000)});assert.equal(response.status,200);await writeFile(script,await response.text());
  result=await run('bash',[script,'--release','0.175.0'],{env:standaloneEnv,timeout:180000});
  await writeFile(join(artifacts,'official-standalone-bootstrap.log'),result.stdout+result.stderr);assert.equal(result.code,0,result.stderr);
  const standaloneCommand=join(standaloneBin,'codex');
  result=await run(binary,['agent-setup','codex','update',standaloneCommand],{env:standaloneEnv,timeout:180000});
  await writeFile(join(artifacts,'official-standalone-update.log'),result.stdout+result.stderr);assert.equal(result.code,0,result.stderr);
  const native=await run(standaloneCommand,['--version'],{env:standaloneEnv});assert.equal(native.code,0,native.stderr);
  observations.push({case:'official standalone update with custom CODEX_HOME runs native executable',platform:actualPlatform,version:native.stdout.trim()});
  const mismatchDir=await mkdtemp(join(tmpdir(),'codex-wrong-install-dir-'));
  result=await run(binary,['agent-setup','codex','update',standaloneCommand],{env:{...standaloneEnv,CODEX_INSTALL_DIR:mismatchDir}});
  assert.notEqual(result.code,0);assert.match(result.stderr,/install directory does not match/);
  let stillInstalled=await run(standaloneCommand,['--version'],{env:standaloneEnv});assert.equal(stillInstalled.stdout,native.stdout);assert.equal(stillInstalled.code,0);
  observations.push({case:'mismatched standalone install directory rejected before mutation',version:stillInstalled.stdout.trim()});
  result=await run(binary,['agent-setup','codex','update',standaloneCommand],{env:{...standaloneEnv,CODEX_RELEASE:'0.175.0'},timeout:180000});assert.equal(result.code,0,result.stderr);
  const pinned=await run(standaloneCommand,['--version'],{env:standaloneEnv});assert.equal(pinned.code,0,pinned.stderr);assert.equal(pinned.stdout.trim(),'codex-cli 0.175.0');
  observations.push({case:'explicit standalone CODEX_RELEASE pin is preserved',version:pinned.stdout.trim()});
  result=await run(binary,['agent-setup','codex','update',standaloneCommand],{env:{...standaloneEnv,CODEX_RELEASE:'latest'},timeout:180000});assert.equal(result.code,0,result.stderr);
  stillInstalled=await run(standaloneCommand,['--version'],{env:standaloneEnv});assert.equal(stillInstalled.stdout,native.stdout);assert.equal(stillInstalled.code,0);
  const contacts=[];
  const unavailable=http.createServer();
  unavailable.on('connect',(request,socket)=>{contacts.push(request.url);socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');});
  await new Promise(resolve=>unavailable.listen(0,'127.0.0.1',resolve));
  try{
   const proxy='http://127.0.0.1:'+unavailable.address().port;
   const offlineEnv={...standaloneEnv,HTTPS_PROXY:proxy,https_proxy:proxy,NO_PROXY:'',no_proxy:'',CODEX_INSTALLER_USE_RELEASES_OPENAI_COM:'false'};
   result=await run(binary,['agent-setup','codex','update',standaloneCommand],{env:offlineEnv});
   assert.notEqual(result.code,0);assert.deepEqual(contacts,['api.github.com:443']);
   let preserved=await run(standaloneCommand,['--version'],{env:standaloneEnv});assert.equal(preserved.stdout,native.stdout);assert.equal(preserved.code,0);
   observations.push({case:'explicit GitHub metadata preference fails locally and preserves standalone command',contacts:[...contacts],version:preserved.stdout.trim()});
   contacts.length=0;offlineEnv.CODEX_INSTALLER_USE_RELEASES_OPENAI_COM='true';
   result=await run(binary,['agent-setup','codex','update',standaloneCommand],{env:offlineEnv});
   assert.notEqual(result.code,0);assert.deepEqual(contacts,['releases.openai.com:443','api.github.com:443']);
   preserved=await run(standaloneCommand,['--version'],{env:standaloneEnv});assert.equal(preserved.stdout,native.stdout);assert.equal(preserved.code,0);
   observations.push({case:'bounded metadata-only official-source fallback preserves standalone command',contacts:[...contacts],version:preserved.stdout.trim()});
  }finally{await new Promise(resolve=>unavailable.close(resolve));}
  if(process.platform==='darwin'&&process.arch==='arm64'){
   const translation=await run('arch',['-x86_64','/usr/bin/true']);
   capabilities.rosetta=translation.code===0?'available':'unavailable';
   if(translation.code===0){
    const nodeDirectory=await mkdtemp(join(tmpdir(),'codex-rosetta-node-'));
    const nodeArchive=join(nodeDirectory,'node.tar.gz');
    const nodeResponse=await fetch(`https://nodejs.org/dist/${process.version}/node-${process.version}-darwin-x64.tar.gz`,{signal:AbortSignal.timeout(30000)});assert.equal(nodeResponse.status,200);
    await writeFile(nodeArchive,Buffer.from(await nodeResponse.arrayBuffer()));
    const extracted=await run('tar',['-xzf',nodeArchive,'-C',nodeDirectory]);assert.equal(extracted.code,0,extracted.stderr);
    const nodeBin=join(nodeDirectory,`node-${process.version}-darwin-x64`,'bin');
    const trials=[];let working;
    // Independent, fresh public prefixes/homes distinguish an unavailable
    // baseline artifact from the updater. Never repair or replace a live
    // user's install, and never reinterpret a stalled command as success.
    for(const baseline of ['0.175.0','0.176.0','0.177.0']){
     const translatedPrefix=await mkdtemp(join(tmpdir(),'codex-rosetta-npm-'));
     const translatedConfig=join(translatedPrefix,'npmrc');
     await writeFile(translatedConfig,`@openai:registry=https://registry.npmjs.org/\nprefix=${translatedPrefix}\nfetch-retries=0\nfetch-timeout=10000\naudit=false\nfund=false\nupdate-notifier=false\n`);
     await mkdir(join(translatedPrefix,'codex-home'),{recursive:true});
     await mkdir(join(translatedPrefix,'direct-native-home'),{recursive:true});
     const translatedEnv={...process.env,PATH:nodeBin+':'+join(translatedPrefix,'bin')+':'+process.env.PATH,npm_config_userconfig:translatedConfig,CODEX_HOME:join(translatedPrefix,'codex-home')};
     const nodeArch=await run(join(nodeBin,'node'),['-p','process.arch'],{env:translatedEnv});assert.equal(nodeArch.code,0,nodeArch.stderr);assert.equal(nodeArch.stdout.trim(),'x64');
     result=await run('npm',['install','-g','@openai/codex@'+baseline],{env:translatedEnv});assert.equal(result.code,0,result.stderr);
     const translatedCommand=join(translatedPrefix,'bin','codex');
     const found=await run('find',[join(translatedPrefix,'lib','node_modules','@openai','codex'),'-type','f','-name','codex']);
     const nativePaths=found.stdout.trim().split('\n').filter(path=>path.startsWith(translatedPrefix+'/'));
     const architectures=nativePaths.length?await run('file',nativePaths):{stdout:'No native codex file found'};
     const nativeStarted=Date.now();
     const direct=nativePaths.length?await run(nativePaths[0],['--version'],{env:{...translatedEnv,CODEX_HOME:join(translatedPrefix,'direct-native-home')},timeout:30000}):{code:1,stderr:'No native command'};
     const nativeElapsedMs=Date.now()-nativeStarted;
     const coldStarted=Date.now();
     const cold=await run(translatedCommand,['--version'],{env:translatedEnv,timeout:60000});
     const coldElapsedMs=Date.now()-coldStarted;
     const packages=await run('npm',['ls','--global','--depth=1','--json'],{env:translatedEnv});
     trials.push({baseline,actualPlatform,nodeArch:nodeArch.stdout.trim(),nativeElapsedMs,direct,elapsedMs:coldElapsedMs,cold,packages,architectures});
     await writeFile(join(artifacts,'rosetta-cold-command.json'),JSON.stringify(trials,null,2));
     if(baseline!=='0.177.0'&&cold.code===0&&cold.stdout.trim()==='codex-cli '+baseline){working={baseline,translatedEnv,translatedCommand};break;}
    }
    assert.ok(working,'No runnable older stable Rosetta baseline; inspect direct/wrapper evidence before attributing a cause');
    observations.push({case:'supported Rosetta npm wrapper reports the installed baseline',baseline:working.baseline});
    result=await run(binary,['agent-setup','codex','update',working.translatedCommand],{env:working.translatedEnv,timeout:180000});
    await writeFile(join(artifacts,'rosetta-update.log'),result.stdout+result.stderr);assert.equal(result.code,0,result.stderr);
    const translatedVersion=await run(working.translatedCommand,['--version'],{env:working.translatedEnv});assert.equal(translatedVersion.code,0,translatedVersion.stderr);
    observations.push({case:'actual Rosetta Node x64 selects and runs the compatible npm payload',host:actualPlatform,nodeArch:'x64',baseline:working.baseline,version:translatedVersion.stdout.trim()});
   }
  }

 }
 }
 await writeFile(join(artifacts,'verification.json'),JSON.stringify({actualPlatform,capabilities,observations},null,2));
 console.log(JSON.stringify({actualPlatform,capabilities,cases:observations.length,result:'passed'}));
}finally{
 await writeFile(join(artifacts,'server.log'),serverLog);
 await writeFile(join(artifacts,'observations-partial.json'),JSON.stringify({actualPlatform,capabilities,observations},null,2));
 await browser?.close();
 if(server&&server.exitCode===null){process.kill(-server.pid,'SIGTERM');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,5000))]);}
 await recoveryFixture.cleanup();
 await new Promise(resolve=>registry.server.close(resolve));
 // sessiond belongs to this disposable runner/container; the enclosing job or
 // DTU destruction removes it. Never discover or signal an installed daemon.
}
