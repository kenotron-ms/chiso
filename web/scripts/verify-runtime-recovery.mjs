// Integration observation: called only by the disposable Codex browser/sessiond
// recipe. The controller is the actual sidecar; the detached child is an owned
// OS-process fault fixture, not a simulated status or restart response.
import assert from 'node:assert/strict';
import {writeFile,readFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFile as execCallback} from 'node:child_process';
import {promisify} from 'node:util';
const execFile=promisify(execCallback);

export async function prepareRuntimeRecoveryFixture(root,artifacts) {
 const directory=join(artifacts,'runtime-ownership');await mkdir(directory,{recursive:true});
 const child=join(directory,'orphan.mjs'),launcher=join(directory,'launcher.mjs'),entry=join(directory,'sidecar.mjs'),pidFile=join(directory,'current.pid'),history=join(directory,'pids.ndjson');
 await writeFile(child,"process.on('SIGTERM',()=>{});process.on('SIGHUP',()=>{});setInterval(()=>{},1000);\n");
 await writeFile(launcher,`import{spawn}from'node:child_process';import{appendFileSync,writeFileSync}from'node:fs';const p=spawn(process.execPath,[${JSON.stringify(child)}],{detached:true,stdio:'ignore',env:process.env});if(!p.pid)throw Error('Owned helper failed to start');appendFileSync(${JSON.stringify(history)},JSON.stringify({pid:p.pid})+String.fromCharCode(10));writeFileSync(${JSON.stringify(pidFile)},String(p.pid));p.unref();\n`);
 await writeFile(entry,`import{spawnSync}from'node:child_process';const r=spawnSync(process.execPath,[${JSON.stringify(launcher)}],{stdio:'ignore'});if(r.status!==0)throw Error('Owned helper launcher failed');await import(${JSON.stringify(pathToFileURL(join(root,'sdk-chat','sidecar.mjs')).href)});\n`);
 async function cleanup(){
  const rows=await readFile(history,'utf8').catch(()=>'');
  for(const row of rows.trim().split('\n').filter(Boolean)){
   const {pid}=JSON.parse(row);if(!Number.isSafeInteger(pid)||pid<=1)continue;
   const args=await execFile('ps',['-p',String(pid),'-o','command=']).then(x=>x.stdout).catch(()=>'');
   if(args.includes(child))try{process.kill(pid,'SIGKILL')}catch(error){if(error.code!=='ESRCH')throw error}
  }
 }
 return{entry,pidFile,cleanup};
}

export async function verifyRuntimeRecovery(page,fixture,artifacts) {
 assert.ok(['http://127.0.0.1:8313','http://127.0.0.1:8315'].includes(new URL(page.url()).origin),'Requires the supported isolated dev-local origin');
 const until=async inspect=>{const end=Date.now()+15000;while(Date.now()<end){if(await inspect())return;await new Promise(r=>setTimeout(r,100))}throw Error('Owned runtime did not settle')};
 const status=()=>page.evaluate(async()=>{const r=await fetch('/api/ai/agents/runtimes');assertStatus(r.status);function assertStatus(status){if(status!==200)throw Error('Runtime observation '+status)}return(await r.json()).agents.find(a=>a.harness==='codex')});
 const live=pid=>execFile('ps',['-p',String(pid),'-o','stat=']).then(x=>!!x.stdout.trim()&&!x.stdout.trim().startsWith('Z')).catch(()=>false);
 const force=async()=>{await page.locator('.force-restart').click();await page.locator('.confirm-force-restart:not([disabled])').waitFor();await page.locator('.confirm-force-restart').click();await page.locator('chiso-ui-feedback[kind="success"]').waitFor({timeout:90000});const runtime=await status();assert.equal(runtime.health,'responsive');const root=Number(runtime.instanceId.split(':')[1]);const helper=Number(await readFile(fixture.pidFile,'utf8'));assert.ok(root>1&&helper>1&&root!==helper);assert.ok(await live(root));assert.ok(await live(helper));const parent=(await execFile('ps',['-p',String(helper),'-o','ppid='])).stdout.trim();let ancestor=Number(parent);const seen=new Set();while(ancestor>1&&!seen.has(ancestor)){assert.notEqual(ancestor,root,'Owned helper must already be outside the controller parent tree');seen.add(ancestor);ancestor=Number(await execFile('ps',['-p',String(ancestor),'-o','ppid=']).then(x=>x.stdout.trim()).catch(()=>'0'))}return{runtime,root,helper}};
 const first=await force(),second=await force();assert.notEqual(first.root,second.root);
 await until(async()=>!await live(first.root)&&!await live(first.helper));
 const args=(await execFile('ps',['-p',String(second.root),'-o','command='])).stdout;
 assert.ok(args.includes(fixture.entry),'Refuse to signal a controller outside this owned fixture');
 process.kill(second.root,'SIGKILL');
 await until(async()=>!await live(second.root)&&!await live(second.helper));
 const third=await force();assert.notEqual(second.root,third.root);
 const missing=await page.evaluate(async()=>{const r=await fetch('/api/ai/agents/codex/runtime/force-restart',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmed:true})});return{status:r.status,outcome:r.headers.get('X-Chiso-Runtime-Outcome')}});
 assert.equal(missing.status,400);assert.equal(missing.outcome,'failed');assert.equal((await status()).instanceId,third.runtime.instanceId);
 let posts=0;const observed=request=>{if(request.method()==='POST'&&request.url().endsWith('/runtime/force-restart'))posts++};page.on('request',observed);
 await page.route('**/api/ai/agents/runtimes',route=>route.fulfill({status:503,body:'Runtime impact is unavailable'}));
 try{
  await page.locator('.force-restart').click();await page.locator('.retry-runtime-impact').waitFor();assert.ok(await page.locator('.confirm-force-restart').getAttribute('disabled')!==null);
  await page.locator('.confirm-force-restart').evaluate(e=>e.click());assert.equal(posts,0);
  await page.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(posts,0);
  await page.locator('.force-restart').click();await page.locator('.retry-runtime-impact').waitFor();
 }finally{await page.unroute('**/api/ai/agents/runtimes')}
 await page.locator('.retry-runtime-impact').click();await page.locator('.confirm-force-restart:not([disabled])').waitFor();await page.getByRole('button',{name:'Cancel',exact:true}).click();
 assert.equal(posts,0);assert.equal((await status()).instanceId,third.runtime.instanceId);page.off('request',observed);
 const proof={case:'actual shared runtime recovery ownership and snapshot gate',platform:process.platform+'/'+process.arch,first,second,third,detachedReparentedHelpersExited:true,leaderExitCleanedOwnedOrphan:true,missingExpectedRejected400:true,failedImpactReadSentNoRestart:true,successfulImpactRetryEnabledConfirmation:true};
 await writeFile(join(artifacts,'runtime-recovery.json'),JSON.stringify(proof,null,2));return proof;
}
