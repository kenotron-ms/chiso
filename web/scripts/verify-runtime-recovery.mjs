// Integration observation: called only by the disposable Codex browser/sessiond
// recipe. The controller is the actual sidecar; the detached child is an owned
// OS-process fault fixture, not a simulated status or restart response.
import assert from 'node:assert/strict';
import {writeFile,readFile,mkdir,rm,appendFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFile as execCallback,spawn} from 'node:child_process';
import {promisify} from 'node:util';
const execFile=promisify(execCallback);

export async function prepareRuntimeRecoveryFixture(root,artifacts) {
 const directory=join(artifacts,'runtime-ownership');await mkdir(directory,{recursive:true});
 const bin=join(directory,'bin'),censusArm=join(directory,'census.arm'),censusFired=join(directory,'census.fired'),staleFile=join(directory,'stale-parent'),staleFired=join(directory,'stale.fired');await mkdir(bin,{recursive:true});
 const systemPs=(await execFile('which',['ps'])).stdout.trim();
 const q=value=>"'"+value.replaceAll("'","'\\''")+"'";
 await writeFile(join(bin,'ps'),`#!/bin/sh\nif [ "$1" = "-axo" ] && [ "$2" = "pid=,ppid=,uid=,stat=" ] && [ -f ${q(censusArm)} ]; then\n /bin/rm -f ${q(censusArm)}\n printf fired > ${q(censusFired)}\n exit 77\nfi\nif [ "$1" = "-axo" ] && [ "$2" = "pid=,ppid=,uid=,stat=" ] && [ -f ${q(staleFile)} ]; then\n read target parent < ${q(staleFile)}\n printf stale > ${q(staleFired)}\n ${q(systemPs)} "$@" | /usr/bin/awk -v target="$target" -v parent="$parent" 'BEGIN {OFS=" "} $1==target {$2=parent} {print}'\n exit 0\nfi\nexec ${q(systemPs)} "$@"\n`,{mode:0o755});
 const child=join(directory,'orphan.mjs'),launcher=join(directory,'launcher.mjs'),entry=join(directory,'sidecar.mjs'),pidFile=join(directory,'current.pid'),history=join(directory,'pids.ndjson'),execArm=join(directory,'exec.arm'),execFired=join(directory,'exec.fired');
 await writeFile(child,`import{existsSync,rmSync,writeFileSync}from'node:fs';process.on('SIGTERM',()=>{});process.on('SIGHUP',()=>{});setInterval(()=>{},1000);if(process.argv[2]==='after-exec'){writeFileSync(${JSON.stringify(execFired)},JSON.stringify({pid:process.pid,markerPresent:Object.hasOwn(process.env,'CHISO_RUNTIME_SCOPES')}))}else{setInterval(()=>{if(existsSync(${JSON.stringify(execArm)})){rmSync(${JSON.stringify(execArm)});const env={...process.env};delete env.CHISO_RUNTIME_SCOPES;process.execve(process.execPath,[process.execPath,${JSON.stringify(child)},'after-exec'],env)}},25)}\n`);
 await writeFile(launcher,`import{spawn}from'node:child_process';import{appendFileSync,writeFileSync}from'node:fs';const p=spawn(process.execPath,[${JSON.stringify(child)}],{detached:true,stdio:'ignore',env:process.env});if(!p.pid)throw Error('Owned helper failed to start');appendFileSync(${JSON.stringify(history)},JSON.stringify({pid:p.pid})+String.fromCharCode(10));writeFileSync(${JSON.stringify(pidFile)},String(p.pid));p.unref();\n`);
 await writeFile(entry,`import{appendFileSync}from'node:fs';const note=phase=>appendFileSync(${JSON.stringify(join(directory,'startup.ndjson'))},JSON.stringify({pid:process.pid,phase,time:Date.now(),socket:process.argv[2]})+String.fromCharCode(10));note('before-sdk-import');try{await import(${JSON.stringify(pathToFileURL(join(root,'sdk-chat','sidecar.mjs')).href)});note('after-sdk-import')}catch(error){note(String(error.stack||error));throw error}const{spawn}=await import('node:child_process');const p=spawn(process.execPath,[${JSON.stringify(launcher)}],{stdio:'ignore'});p.unref();\n`);
 async function cleanup(){
  const rows=await readFile(history,'utf8').catch(()=>'');
  for(const row of rows.trim().split('\n').filter(Boolean)){
   const {pid}=JSON.parse(row);if(!Number.isSafeInteger(pid)||pid<=1)continue;
   const args=await execFile('ps',['-p',String(pid),'-o','command=']).then(x=>x.stdout).catch(()=>'');
   if(args.includes(child))try{process.kill(pid,'SIGKILL')}catch(error){if(error.code!=='ESRCH')throw error}
  }
 }
 return{entry,pidFile,child,bin,execArm,execFired,censusArm,censusFired,staleFile,staleFired,cleanup};
}

export async function verifyRuntimeRecovery(page,fixture,artifacts) {
 assert.ok(['http://127.0.0.1:8313','http://127.0.0.1:8315'].includes(new URL(page.url()).origin),'Requires the supported isolated dev-local origin');
 const until=async inspect=>{const end=Date.now()+15000;while(Date.now()<end){if(await inspect())return;await new Promise(r=>setTimeout(r,100))}throw Error('Owned runtime did not settle')};
 const status=()=>page.evaluate(async()=>{const r=await fetch('/api/ai/agents/runtimes');assertStatus(r.status);function assertStatus(status){if(status!==200)throw Error('Runtime observation '+status)}return(await r.json()).agents.find(a=>a.harness==='codex')});
 const live=pid=>execFile('ps',['-p',String(pid),'-o','stat=']).then(x=>!!x.stdout.trim()&&!x.stdout.trim().startsWith('Z')).catch(()=>false);
 const outsideController=async(helper,root)=>{let ancestor=Number(await execFile('ps',['-p',String(helper),'-o','ppid=']).then(x=>x.stdout.trim()).catch(()=>'0'));if(!ancestor)return false;const seen=new Set();while(ancestor>1&&!seen.has(ancestor)){if(ancestor===root)return false;seen.add(ancestor);ancestor=Number(await execFile('ps',['-p',String(ancestor),'-o','ppid=']).then(x=>x.stdout.trim()).catch(()=>'0'))}return true};
 const lifecycleProbes=[];
 const lifecycleObserved=request=>{if(request.method()==='POST'&&request.url().endsWith('/runtime/force-restart'))lifecycleProbes.push(status())};page.on('request',lifecycleObserved);
 const confirmReady=async()=>until(async()=>{const retry=page.locator('.retry-runtime-impact');if(await retry.count())await retry.click();return await page.locator('.confirm-force-restart:not([disabled])').count()>0});
 const force=async()=>{
  const previous=await readFile(fixture.pidFile,'utf8').catch(()=>'');
  await page.locator('.runtime-menu-trigger').click();await page.locator('.force-restart').click();await confirmReady();
  // Capture the actual response body immediately, before the UI action can
  // complete a navigation or discard Chromium's network response handle.
  const receipt=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/runtime/force-restart')).then(async response=>({status:response.status(),body:await response.text()}));
  await page.locator('.confirm-force-restart').click();
  const {status:code,body}=await receipt;await appendFile(join(artifacts,'runtime-force-responses.ndjson'),JSON.stringify({status:code,body})+'\n');
  assert.equal(code,200,body);
  // A delayed health probe is reconciled only through the visible read-only
  // action, never by sending another restart.
  await page.waitForFunction(()=>{const library=document.querySelector('chiso-app').renderRoot.querySelector('chiso-settings-surface').renderRoot.querySelector('chiso-agent-library');return !library.restarting});
  if(await page.getByRole('button',{name:'Check runtime status',exact:true}).count())await page.getByRole('button',{name:'Check runtime status',exact:true}).click();
  try{await page.locator('chiso-ui-feedback[kind="success"]').waitFor({timeout:90000})}catch(error){await writeFile(join(artifacts,'runtime-ui-failure.json'),JSON.stringify(await page.locator('chiso-agent-library').evaluate(e=>({guard:e.recovery,impact:e.restartStatus,error:e.restartError})),null,2));throw error}
  const runtime=await status();assert.equal(runtime.health,'responsive');const root=Number(runtime.instanceId.split(':')[1]);let helper;
  await until(async()=>{const current=await readFile(fixture.pidFile,'utf8').catch(()=>'');helper=Number(current);return current!==previous&&helper>1&&await live(helper)&&await outsideController(helper,root)});
  assert.ok(root>1&&root!==helper&&await live(root));return{runtime,root,helper};
 };
 const first=await force();
 // A successful real native observation records the marked helper before it
 // execs with a filtered environment, outside its original controller tree.
 await status();await writeFile(fixture.execArm,'exec with filtered environment');let execEvidence;
 await until(async()=>{try{execEvidence=JSON.parse(await readFile(fixture.execFired,'utf8'));return execEvidence.pid===first.helper&&!execEvidence.markerPresent}catch{return false}});
 assert.ok((await execFile('ps',['-p',String(first.helper),'-o','command='])).stdout.includes('after-exec'));assert.ok(await outsideController(first.helper,first.root));

 const neighborEnv={...process.env};delete neighborEnv.CHISO_RUNTIME_SCOPES;
 const neighbor=spawn(process.execPath,[fixture.child],{stdio:'ignore',env:neighborEnv});assert.ok(neighbor.pid);
 let second;
 try {
  // Emulate exactly the stale ps ancestry record from a reused child PID.
  // The neighbor's real kernel parent/birth remain outside this runtime.
  await writeFile(fixture.staleFile,String(neighbor.pid)+' '+String(first.root));
  second=await force();assert.ok(await readFile(fixture.staleFired,'utf8'));assert.ok(await live(neighbor.pid),'A stale ps parent link claimed an unrelated live process');
 } finally {
  await rm(fixture.staleFile,{force:true});
  if(neighbor.exitCode===null&&neighbor.signalCode===null)neighbor.kill('SIGKILL');
 }
 assert.notEqual(first.root,second.root);
 await until(async()=>!await live(first.root)&&!await live(first.helper));
 const args=(await execFile('ps',['-p',String(second.root),'-o','command='])).stdout;
 assert.ok(args.includes(fixture.entry),'Refuse to signal a controller outside this owned fixture');
 process.kill(second.root,'SIGKILL');
 await until(async()=>!await live(second.root)&&!await live(second.helper));
 // Process exit precedes the watcher completing its ownership cleanup. Wait
 // for the authoritative absent scope before taking a new confirmation fence.
 await until(async()=>{const runtime=await status();return !runtime.instanceId&&['stopped','not-started'].includes(runtime.state)});
 const third=await force();assert.notEqual(second.root,third.root);
 const missing=await page.evaluate(async()=>{const r=await fetch('/api/ai/agents/codex/runtime/force-restart',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmed:true})});return{status:r.status,outcome:r.headers.get('X-Chiso-Runtime-Outcome')}});
 assert.equal(missing.status,400);assert.equal(missing.outcome,'failed');assert.equal((await status()).instanceId,third.runtime.instanceId);
 let posts=0;const observed=request=>{if(request.method()==='POST'&&request.url().endsWith('/runtime/force-restart'))posts++};page.on('request',observed);
 await page.route('**/api/ai/agents/runtimes',route=>route.fulfill({status:503,body:'Runtime impact is unavailable'}));
 try{
  await page.locator('.runtime-menu-trigger').click();await page.locator('.force-restart').click();await page.locator('.retry-runtime-impact').waitFor();assert.ok(await page.locator('.confirm-force-restart').getAttribute('disabled')!==null);
  await page.locator('.confirm-force-restart').evaluate(e=>e.click());assert.equal(posts,0);
  await page.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(posts,0);
  await page.locator('.runtime-menu-trigger').click();await page.locator('.force-restart').click();await page.locator('.retry-runtime-impact').waitFor();
 }finally{await page.unroute('**/api/ai/agents/runtimes')}
 await page.locator('.retry-runtime-impact').click();await confirmReady();await page.getByRole('button',{name:'Cancel',exact:true}).click();
 assert.equal(posts,0);assert.equal((await status()).instanceId,third.runtime.instanceId);page.off('request',observed);
 // Arm only after confirmation has its snapshot. The background native
 // observer consumes the single exact-command fault; force follows immediately,
 // before the next observer tick can repair the incomplete census flag.
 await page.locator('.runtime-menu-trigger').click();await page.locator('.force-restart').click();await confirmReady();
 await writeFile(fixture.censusArm,'fail once');await until(async()=>!!await readFile(fixture.censusFired,'utf8').catch(()=>''));
 await page.locator('.confirm-force-restart').click();await page.locator('chiso-ui-feedback[kind="success"]').waitFor({timeout:90000});
 const fourthRuntime=await status();assert.equal(fourthRuntime.health,'responsive');assert.notEqual(fourthRuntime.instanceId,third.runtime.instanceId);
 await until(async()=>!await live(third.root)&&!await live(third.helper));
 // Lose an acknowledgement only after a real fifth replacement. Advertise a
 // catalog repair action to exercise both the rendered and imperative guards;
 // runtime status/replacement/health continue to come from the actual server.
 // Hold only this component's injected catalog precondition stable while SSE
 // continues for the app. Runtime-recovery subscription and real RPCs stay live.
 await page.locator('chiso-agent-library').evaluate(e=>{e.unsubscribe?.();e.unsubscribe=undefined});
 let repairPosts=0;
 const repairObserved=request=>{if(request.method()==='POST'&&request.url().endsWith('/runtime/restart'))repairPosts++};page.on('request',repairObserved);
 await page.evaluate(()=>{window.work261OriginalFetch=window.fetch.bind(window);window.work261Ack=undefined;window.work261Fetches=[];window.fetch=async(...args)=>{const url=String(args[0] instanceof Request?args[0].url:args[0]);window.work261Fetches.push({url,phase:'sent'});const response=await window.work261OriginalFetch(...args);window.work261Fetches.push({url,phase:'response',status:response.status});if(new URL(url,location.href).pathname.endsWith('/runtime/force-restart')){window.work261Ack={status:response.status};await new Promise(resolve=>{window.work261Release=resolve});throw new TypeError('Failed to fetch')}return response}});
 const checkRepairGuard=async()=>{
  await page.locator('chiso-agent-library').evaluate(e=>{e.agents=e.agents.map(a=>a.id==='codex'?{...a,recovery:{code:'runtime',title:'Runtime needs attention',message:'Check the runtime before continuing.',actions:[{kind:'repair-runtime',label:'Repair runtime'}]}}:a);e.requestUpdate()});
  const repair=page.getByRole('button',{name:'Repair runtime',exact:true});await repair.waitFor();assert.ok(await repair.evaluate(e=>e.disabled),'Repair is enabled during shared recovery');
  assert.equal(await page.locator('chiso-agent-library').evaluate(e=>e.action(e.agents.find(a=>a.id==='codex'),'repair-runtime')),false);assert.equal(repairPosts,0);
 };
 try{
  await page.locator('.runtime-menu-trigger').click();await page.locator('.force-restart').click();await confirmReady();await page.locator('.confirm-force-restart').click();
  await page.waitForFunction(()=>document.querySelector('chiso-app').renderRoot.querySelector('chiso-settings-surface').renderRoot.querySelector('chiso-agent-library').restarting);
  await checkRepairGuard();await page.waitForFunction(()=>window.work261Ack);assert.equal(await page.evaluate(()=>window.work261Ack.status),200);await page.evaluate(()=>window.work261Release());
  await page.getByRole('button',{name:'Check runtime status',exact:true}).waitFor();await page.getByRole('button',{name:'Cancel',exact:true}).click();await checkRepairGuard();
  await page.getByRole('button',{name:'Repair runtime',exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:join(artifacts,'repair-guard-desktop.png'),animations:'disabled'});await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'Repair runtime',exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:join(artifacts,'repair-guard-phone.png'),animations:'disabled'});await page.setViewportSize({width:1440,height:1000});
 }finally{await writeFile(join(artifacts,'repair-guard-fetches.json'),JSON.stringify(await page.evaluate(()=>({ack:window.work261Ack,requests:window.work261Fetches})),null,2));await page.evaluate(()=>{window.work261Release?.();window.fetch=window.work261OriginalFetch});page.off('request',repairObserved)}
 await page.getByRole('button',{name:'Check runtime status',exact:true}).click();await page.locator('chiso-ui-feedback[kind="success"]').waitFor();const fifthRuntime=await status();assert.notEqual(fifthRuntime.instanceId,fourthRuntime.instanceId);assert.equal(fifthRuntime.health,'responsive');assert.equal(repairPosts,0);
 // Remount to restore the ordinary live catalog subscription after the fixture.
 await page.getByRole('button',{name:'Close',exact:true}).click();await page.getByRole('button',{name:'Close settings',exact:true}).click();await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('button',{name:'AI',exact:true}).click();await page.locator('chiso-agent-library [data-agent="codex"]').click();
 // A real startup failure after shutdown invalidates the old confirmation.
 // Restore only the owned entry file, then require a new read and human click.
 await page.locator('.runtime-menu-trigger').click();await page.locator('.force-restart').click();await confirmReady();
 await rename(fixture.entry,fixture.entry+'.unavailable');
 try{
  const [failed]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/runtime/force-restart')),page.locator('.confirm-force-restart').click()]);
  assert.equal(failed.status(),502);assert.equal(failed.headers()['x-chiso-runtime-outcome'],'failed');
  await page.locator('.retry-runtime-impact').waitFor();assert.ok(await page.locator('.confirm-force-restart').getAttribute('disabled')!==null);
  const stopped=await status();assert.ok(!stopped.instanceId);assert.notEqual(stopped.state,'running');
  await page.screenshot({path:join(artifacts,'failure-desktop.png'),animations:'disabled'});await page.setViewportSize({width:390,height:844});await page.screenshot({path:join(artifacts,'failure-phone.png'),animations:'disabled'});await page.setViewportSize({width:1440,height:1000});
 }finally{await rename(fixture.entry+'.unavailable',fixture.entry)}
 await page.locator('.retry-runtime-impact').click();await confirmReady();await page.locator('.confirm-force-restart').click();await page.locator('chiso-ui-feedback[kind="success"]').waitFor({timeout:90000});const sixthRuntime=await status();assert.equal(sixthRuntime.health,'responsive');assert.notEqual(sixthRuntime.instanceId,fifthRuntime.instanceId);
 // Lose a real failed response after the old scope has stopped. A read-only
 // settled-empty observation must unlock a fresh impact check, never resend.
 await page.locator('.runtime-menu-trigger').click();await page.locator('.force-restart').click();await confirmReady();
 await rename(fixture.entry,fixture.entry+'.unavailable');
 await page.evaluate(()=>{window.work261FailureFetch=window.fetch.bind(window);window.work261FailureReceipt=undefined;window.fetch=async(...args)=>{const response=await window.work261FailureFetch(...args);const url=String(args[0] instanceof Request?args[0].url:args[0]);if(new URL(url,location.href).pathname.endsWith('/runtime/force-restart')){window.work261FailureReceipt={status:response.status,outcome:response.headers.get('X-Chiso-Runtime-Outcome')};throw new TypeError('Failed to fetch')}return response}});
 try{
  await page.locator('.confirm-force-restart').click();await page.getByRole('button',{name:'Check runtime status',exact:true}).waitFor();const receipt=await page.evaluate(()=>window.work261FailureReceipt);assert.equal(receipt.status,502);assert.equal(receipt.outcome,'failed');
 }finally{await rename(fixture.entry+'.unavailable',fixture.entry);await page.evaluate(()=>{window.fetch=window.work261FailureFetch})}
 let recoveryPosts=0;const recoverObserved=request=>{if(request.method()==='POST'&&request.url().endsWith('/runtime/force-restart'))recoveryPosts++};page.on('request',recoverObserved);
 try{
  await page.getByRole('button',{name:'Check runtime status',exact:true}).click();await page.locator('.retry-runtime-impact').waitFor();assert.equal(recoveryPosts,0);assert.equal(await page.locator('chiso-ui-feedback[kind="success"]').count(),0);assert.ok(await page.locator('.confirm-force-restart').getAttribute('disabled')!==null);
  const empty=await status();assert.equal(empty.lifecycleSettled,true);assert.ok(!empty.instanceId);
  await page.screenshot({path:join(artifacts,'lost-failure-desktop.png'),animations:'disabled'});await page.setViewportSize({width:390,height:844});await page.screenshot({path:join(artifacts,'lost-failure-phone.png'),animations:'disabled'});await page.setViewportSize({width:1440,height:1000});
  await page.locator('.retry-runtime-impact').click();await confirmReady();await page.locator('.confirm-force-restart').click();await page.locator('chiso-ui-feedback[kind="success"]').waitFor({timeout:90000});assert.equal(recoveryPosts,1);
 }finally{page.off('request',recoverObserved)}
 const eighthRuntime=await status();assert.equal(eighthRuntime.health,'responsive');assert.notEqual(eighthRuntime.instanceId,sixthRuntime.instanceId);
 // A request which has not reached the server can arrive after a new human
 // attempt. A settled unchanged snapshot permits fresh confirmation; the late
 // original remains bound to its old identity and must not replace the result.
 await page.locator('.runtime-menu-trigger').click();await page.locator('.force-restart').click();await confirmReady();
 await page.evaluate(()=>{window.work261DelayedFetch=window.fetch.bind(window);window.work261DelayedArgs=undefined;window.fetch=async(...args)=>{const url=String(args[0] instanceof Request?args[0].url:args[0]);if(new URL(url,location.href).pathname.endsWith('/runtime/force-restart')&&!window.work261DelayedArgs){window.work261DelayedArgs=args;throw new TypeError('Failed to fetch')}return window.work261DelayedFetch(...args)}});
 let tenthRuntime,lateOriginal;
 try{
  await page.locator('.confirm-force-restart').click();await page.getByRole('button',{name:'Check runtime status',exact:true}).waitFor();await page.getByRole('button',{name:'Check runtime status',exact:true}).click();await page.locator('.retry-runtime-impact').waitFor();assert.equal(await page.locator('chiso-ui-feedback[kind="success"]').count(),0);assert.equal((await status()).instanceId,eighthRuntime.instanceId);
  await page.screenshot({path:join(artifacts,'unchanged-settled-desktop.png'),animations:'disabled'});await page.setViewportSize({width:390,height:844});await page.screenshot({path:join(artifacts,'unchanged-settled-phone.png'),animations:'disabled'});await page.setViewportSize({width:1440,height:1000});
  await page.locator('.retry-runtime-impact').click();await confirmReady();await page.locator('.confirm-force-restart').click();await page.locator('chiso-ui-feedback[kind="success"]').waitFor({timeout:90000});tenthRuntime=await status();assert.notEqual(tenthRuntime.instanceId,eighthRuntime.instanceId);assert.equal(tenthRuntime.health,'responsive');
  lateOriginal=await page.evaluate(async()=>{const r=await window.work261DelayedFetch(...window.work261DelayedArgs);return{status:r.status,body:await r.text()}});assert.equal(lateOriginal.status,409);assert.equal((await status()).instanceId,tenthRuntime.instanceId);
 }finally{await page.evaluate(()=>{window.fetch=window.work261DelayedFetch})}
 page.off('request',lifecycleObserved);const lifecycleObservations=await Promise.all(lifecycleProbes);assert.ok(lifecycleObservations.some(r=>r.lifecycleSettled===false),'No actual in-progress lifecycle observation');
 const proof={case:'actual shared runtime recovery ownership and snapshot gate',platform:process.platform+'/'+process.arch,first,second,third,execEvidence,execFilteredEnvironmentHelperKilled:true,fourthRuntime,fifthRuntime,sixthRuntime,eighthRuntime,tenthRuntime,lateOriginal,settledUnchangedRequiresFreshConfirmationLateOriginalFenced:true,lifecycleObservations,lostFailedResponseReadOnlySettledThenExplicitRecovery:true,definitiveFailureRequiredFreshImpactAndRecovered:true,repairGuardPendingAndUncertainSentNoRestart:true,transientCensusFailureRecovered:true,staleAncestryLeftUnrelatedWorkerLive:true,detachedReparentedHelpersExited:true,leaderExitCleanedOwnedOrphan:true,missingExpectedRejected400:true,failedImpactReadSentNoRestart:true,successfulImpactRetryEnabledConfirmation:true};
 await writeFile(join(artifacts,'runtime-recovery.json'),JSON.stringify(proof,null,2));return proof;
}
