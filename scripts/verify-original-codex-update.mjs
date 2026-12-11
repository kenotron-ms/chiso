// Frozen pre-fix application + real browser/sessiond/npm on disposable Mac CI.
import assert from 'node:assert/strict';
import {spawn,execFile as execCallback} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {mkdir,mkdtemp,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startCodexRegistry} from '../web/scripts/codex-update-registry.mjs';
const require=createRequire(new URL('../web/package.json',import.meta.url));
const {chromium}=require('playwright');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.platform+'/'+process.arch,'darwin/arm64');
const root=process.env.CHISO_BASELINE_ROOT,binary=process.env.CHISO_BASELINE_BINARY,artifacts=process.env.CHISO_BASELINE_EVIDENCE;
assert.ok(root&&binary&&artifacts);
await mkdir(artifacts,{recursive:true});
const registry=await startCodexRegistry(join(artifacts,'registry'));
const prefix=await mkdtemp(join(tmpdir(),'codex-before-fix-'));await mkdir(join(prefix,'codex-home'));
const config=join(prefix,'npmrc');await writeFile(config,`@openai:registry=${registry.url}\nprefix=${prefix}\nfetch-retries=0\nfetch-timeout=10000\naudit=false\nfund=false\nupdate-notifier=false\n`);
const env={...process.env,PATH:join(prefix,'bin')+':'+process.env.PATH,npm_config_userconfig:config,CODEX_HOME:join(prefix,'codex-home')};
const exec=promisify(execCallback),quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
const run=(name,args)=>exec(name,args,{cwd:root,env,timeout:120000,maxBuffer:2**20});
await run('npm',['install','-g','@openai/codex@0.174.0']);
const realNpm=(await run('which',['npm'])).stdout.trim();
const argvLog=join(artifacts,'npm-argv.jsonl');
const logger=`require('fs').appendFileSync(${JSON.stringify(argvLog)},JSON.stringify(process.argv.slice(1))+String.fromCharCode(10))`;
await writeFile(join(prefix,'bin','npm'),`#!/bin/bash\n${quote(process.execPath)} -e ${quote(logger)} -- "$@"\nexec ${quote(realNpm)} "$@"\n`,{mode:0o755});
registry.setLatest('0.175.0-alpha.9-win32-x64');
const runtimeName='b'+process.pid;
const data=join(tmpdir(),'chiso-'+runtimeName,'data','chiso','sdk-chat');await mkdir(data,{recursive:true});await writeFile(join(data,'agent-library.json'),JSON.stringify({codex:false}));
const air=join(artifacts,'air');await writeFile(air,`#!/bin/bash\nexec ${quote(binary)} serve --addr 127.0.0.1:8313 --no-auth\n`,{mode:0o755});
let server,browser,page,log='';
const base='http://127.0.0.1:8313';
async function until(label,inspect){const end=Date.now()+60000;while(Date.now()<end){const value=await inspect();if(value)return value;await new Promise(resolve=>setTimeout(resolve,200));}throw Error('Timed out: '+label);}
try{
 const occupied=await fetch(base+'/api/ai/library',{signal:AbortSignal.timeout(1000)}).then(()=>true).catch(()=>false);assert.equal(occupied,false);
 server=spawn('make',['-o','web-public','-o','sdk-chat-deps','dev-local','AIR='+air,'DEV_LOCAL_NAME='+runtimeName],{cwd:root,env,detached:true,stdio:['ignore','pipe','pipe']});server.stdout.on('data',d=>log+=d);server.stderr.on('data',d=>log+=d);
 await until('baseline server',async()=>{if(server.exitCode!==null)throw Error(log);try{return(await fetch(base+'/api/ai/library')).ok}catch{return false}});
 browser=await chromium.launch({headless:true});page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(60000);
 await page.goto(base);await page.getByRole('button',{name:'Terminal',exact:true}).click();await page.getByRole('textbox',{name:'Terminal input'}).waitFor();
 await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('button',{name:'AI',exact:true}).click();await page.getByRole('button',{name:/^Codex\./}).click();
 const agent=()=>page.evaluate(async()=>{const response=await fetch('/api/ai/library');return(await response.json()).agents.find(a=>a.id==='codex');});
 const offered=await until('original incompatible offer',async()=>{const a=await agent();return a.updateAvailable?a:false;});assert.equal(offered.latestVersion,'0.175.0-alpha.9-win32-x64');
 await page.getByRole('button',{name:'Update',exact:true}).waitFor();await page.screenshot({path:join(artifacts,'before-fix-offer.png'),animations:'disabled'});
 await page.getByRole('button',{name:'Update',exact:true}).click();const failed=await until('original npm failure',async()=>{const a=await agent();return a.operation?.state==='failed'?a:false;});assert.equal(failed.operation.exitCode,1);
 await page.getByRole('button',{name:'View setup output',exact:true}).click();
 const output=await until('original error in actual terminal',()=>page.locator('chiso-agent-terminal').evaluate(element=>{const b=element.terminal?.buffer.active;if(!b)return '';const text=Array.from({length:b.length},(_,i)=>b.getLine(i)?.translateToString(true)||'').join('\n');return text.includes('EBADPLATFORM')&&text.includes('npm installation failed')?text:'';}));
 assert.match(output,/0\.175\.0-alpha\.9-win32-x64/);assert.match(output,/darwin/);assert.match(output,/arm64/);await writeFile(join(artifacts,'before-fix-terminal.txt'),output);
 await page.screenshot({path:join(artifacts,'before-fix-failure.png'),animations:'disabled'});
 const commands=(await readFile(argvLog,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 assert.ok(commands.some(args=>args[0]==='view'&&args.includes('@openai/codex')&&args.includes('version')));
 assert.ok(commands.some(args=>args[0]==='install'&&args.includes('-g')&&args.includes('@openai/codex@latest')));
 const preserved=(await run(join(prefix,'bin','codex'),['--version'])).stdout.trim();assert.equal(preserved,'codex-cli 0.174.0');
 const result={source:'19bb9f6a351304b68f332ea58f769e808b19d0e9',actualPlatform:process.platform+'/'+process.arch,offered,failed,commands,manifest:registry.versions['0.175.0-alpha.9-win32-x64'],preserved,result:'reproduced'};
 await writeFile(join(artifacts,'baseline-verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({actualPlatform:result.actualPlatform,result:result.result,preserved}));
}finally{
 await writeFile(join(artifacts,'server.log'),log);await browser?.close();if(server&&server.exitCode===null){process.kill(-server.pid,'SIGTERM');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,5000))]);}await new Promise(resolve=>registry.server.close(resolve));
}
