// Real browser/sessiond/native Codex with owned inference and model-catalog fixtures.
// All mutations target a fresh supported Make dev-local profile and private HOME.
// Dedicated exception: one bounded native lifecycle case; serialize host runs
// under the heavy-build lock. CI runs each case on a disposable native runner.
import assert from 'node:assert/strict';
import { spawn, execFile as callbackExec } from 'node:child_process';
import { promisify } from 'node:util';
import { open, link, unlink, mkdir, mkdtemp, readFile, writeFile, cp, realpath, rename, symlink, stat, utimes } from 'node:fs/promises';
import { dirname, join, resolve, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHmac, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { startRuntimeProvider } from './codex-runtime-provider.mjs';

const execFile = promisify(callbackExec);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const binary = process.env.CHISO_RUNTIME_VERIFY_BINARY;
const native = process.env.CHISO_RUNTIME_VERIFY_CODEX;
const nativeUpdate = process.env.CHISO_RUNTIME_VERIFY_CODEX_UPDATE;
const artifacts = process.env.CHISO_RUNTIME_VERIFY_DIR;
const store = process.env.CHISO_RUNTIME_VERIFY_STORE || 'file';
const declaredStore=process.env.CHISO_RUNTIME_VERIFY_USER_STORE || store;
assert.ok(['file','auto','keyring'].includes(declaredStore));
assert.ok(declaredStore===store || store==='keyring' && declaredStore==='file');
const apiKeyFixture = process.env.CHISO_RUNTIME_VERIFY_API_KEY === '1';
const noAuthDefault = process.env.CHISO_RUNTIME_VERIFY_NO_AUTH_DEFAULT === '1';
const ownedKeychain = process.env.CHISO_RUNTIME_VERIFY_KEYCHAIN;
const nativeHome=store==='keyring'?process.env.CHISO_RUNTIME_VERIFY_NATIVE_HOME:undefined;
if(store==='keyring')assert.ok(nativeHome===process.env.HOME&&nativeHome?.startsWith('/'),'Native keychain context must use the disposable runner account HOME');
assert.ok(['file', 'auto', 'keyring'].includes(store));
if (store === 'keyring') assert.ok(process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true', 'OS keyring mutations are allowed only in a disposable hosted Mac fixture');
assert.ok(binary?.startsWith('/') && native?.startsWith('/') && artifacts?.startsWith('/'), 'Provide absolute binary, native Codex and artifact paths');
assert.ok(!resolve(binary).startsWith(resolve(process.env.HOME, '.local/bin') + '/'), 'Never use an installed Chiso binary');
await mkdir(artifacts, { recursive: true, mode: 0o700 });
const fixture = await mkdtemp(join(artifacts, 'fixture-'));
const fixtureHome = join(fixture, 'home');
await mkdir(fixtureHome, { mode: 0o700 });
const port = Number(process.env.CHISO_RUNTIME_VERIFY_PORT || 8315);
assert.ok(Number.isInteger(port) && port > 1024 && ![8311, 9090].includes(port));
const base = `http://127.0.0.1:${port}`;
assert.equal(await fetch(base, { signal: AbortSignal.timeout(1000) }).then(() => true).catch(() => false), false, 'Verification port is occupied; inspect its owner');
const profile = `work264-${process.pid}-${randomBytes(3).toString('hex')}`;
const provider = await startRuntimeProvider();
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
const nativeFile = await realpath(native);
const initialPackage = join(fixture, 'native');
await cp(dirname(nativeFile), initialPackage, { recursive: true });
async function nativeCommand(directory) {
  const command=join(directory,basename(nativeFile));
  const shim=join(directory,'scoped-native-command');
  // Exercise actual native precedence over an unchanged file-store setting.
  const proxy = fileURLToPath(new URL('./codex-auth-observation-proxy.mjs',import.meta.url));
  await writeFile(shim,`#!/bin/sh\n${nativeHome?'export HOME='+quote(nativeHome)+'\n':''}exec ${quote(process.execPath)} ${quote(proxy)} ${quote(command)}${declaredStore===store?'':" -c 'cli_auth_credentials_store=\"keyring\"'"} "$@"\n`,{mode:0o700});
  return shim;
}
const executable = join(fixture, 'command', basename(nativeFile));
await mkdir(dirname(executable));
await symlink(await nativeCommand(initialPackage), executable);
const roots = ['root-a', 'root-b'].map(name => join(fixture, name));
const codeRoot = join(fixture, 'codex-home');
const cwd = join(fixture, 'project');
await mkdir(cwd);
const tokenEpoch=Math.floor(Date.now()/1000)-120;
const signedFixtureToken=claims=>{const value='eyJhbGciOiJIUzI1NiJ9.'+Buffer.from(JSON.stringify(claims)).toString('base64url');return value+'.'+createHmac('sha256','owned-fixture-signing-key').update(value).digest('base64url');};
const accessToken=(iteration,account)=>signedFixtureToken({iss:'https://auth.openai.com',sub:'fixture-user',aud:['https://api.openai.com/v1'],iat:tokenEpoch+iteration,exp:tokenEpoch+86400+iteration,jti:'rotation-'+iteration,roles:iteration%2?['fixture-reader','fixture-writer']:['fixture-writer','fixture-reader'],'https://api.openai.com/auth':{chatgpt_account_id:account,chatgpt_user_id:'fixture-user'}});
const authValue = (iteration = 0, account = 'fixture-workspace') => apiKeyFixture ? { auth_mode: 'apikey', OPENAI_API_KEY: 'fixture-native-api-key-' + account, tokens: null, last_refresh: null } : ({
  auth_mode: 'chatgpt', OPENAI_API_KEY: null,
  tokens: {
    account_id: account, login_owner_id: 'fixture-login-owner',
    id_token: signedFixtureToken({ iss: 'https://auth.openai.com', sub: 'fixture-user', aud: ['fixture-client'], email: 'fixture@example.invalid', iat: tokenEpoch + iteration, exp: tokenEpoch+86400 + iteration, at_hash: `fixture-${iteration}`, 'https://api.openai.com/auth': { chatgpt_account_id: account, chatgpt_user_id: 'fixture-user', chatgpt_plan_type: 'free' } }),
    access_token: accessToken(iteration,account), refresh_token: `fixture-refresh-${iteration}`,
  }, last_refresh: new Date().toISOString(),
});
// Keep synthetic OAuth credentials out of native background vendor-catalog
// traffic. Native auth/session inspection and model inference remain real.
const modelCatalogPath=join(fixture,'owned-model-catalog.json');
await writeFile(modelCatalogPath,JSON.stringify({models:[{
 slug:'gpt-6.2-sol',display_name:'GPT-6.2-Sol',description:'Owned native verification provider',base_instructions:'Use the configured provider for this owned native transport fixture.',default_reasoning_level:'low',
 supported_reasoning_levels:[{effort:'low',description:'Owned verification'}],shell_type:'shell_command',visibility:'list',supported_in_api:true,priority:1,
 support_verbosity:true,default_verbosity:'low',apply_patch_tool_type:'freeform',truncation_policy:{mode:'tokens',limit:10000},
 experimental_supported_tools:[],input_modalities:['text','image'],context_window:500000,supports_reasoning_effort_updates:true,
}]}));
const keyringFeature = store === 'keyring' ? '[features]\nsecret_auth_storage = false\n' : '';
const config = `chatgpt_base_url = ${JSON.stringify(provider.backendURL)}\nmodel_catalog_json = ${JSON.stringify(modelCatalogPath)}\nmodel = "gpt-6.2-sol"\nmodel_provider = "fixture"\ncli_auth_credentials_store = "${declaredStore}"\n${keyringFeature}[model_providers.fixture]\nname = "Owned verification provider"\nbase_url = "${provider.url}"\nwire_api = "responses"\nrequires_openai_auth = ${!noAuthDefault}\n${noAuthDefault?'[projects.'+JSON.stringify(cwd)+']\ntrust_level = "trusted"\n':''}`;
const authControl=join(fixture,'auth-control');await mkdir(authControl);
for (const path of roots) {
  await mkdir(path, { mode: 0o700 });
  await writeFile(join(path, 'auth.json'), JSON.stringify(authValue()), { mode: 0o600 });
  await writeFile(join(path, 'config.toml'), config);
}
await symlink(roots[0], codeRoot, 'dir');
const keychain = join(fixtureHome, 'Library/Keychains/login.keychain-db');
await mkdir(dirname(keychain), { recursive: true });
await writeFile(keychain, 'Owned metadata-only fixture; never a real keychain.');
const env = Object.fromEntries(['PATH', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'LANG', 'LC_ALL', 'TERM', 'SHELL'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
// Keep Darwin's Unix socket paths below sockaddr_un's limit while retaining
// Make's complete supported dev-local isolation mechanism.
Object.assign(env, { HOME: fixtureHome, TMPDIR: '/tmp', CODEX_HOME: codeRoot, CHISO_CODEX_COMMAND: executable, CHISO_SDK_CHAT_SIDECAR: join(root, 'sdk-chat/sidecar.mjs'), CHISO_DEV_CACHE_HOME: join(fixture, 'cache'), CHISO_RUNTIME_VERIFY_AUTH_CONTROL:authControl, CODEX_REFRESH_TOKEN_URL_OVERRIDE:provider.authURL });
if(process.platform==='darwin') {
  const legacyClaude=join(fixture,'legacy-claude');
  await writeFile(legacyClaude,'#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.0 (owned metadata fixture)"; else exit 1; fi\n',{mode:0o700});
  env.CHISO_CLAUDE_COMMAND=legacyClaude;
}
const nativeVersion = (await execFile(executable, ['--version'], { env })).stdout.trim();
assert.match(nativeVersion, /^codex-cli \d/);
const updateFile = nativeUpdate ? await realpath(nativeUpdate) : nativeFile;
const updateVersion = (await execFile(updateFile, ['--version'], { env })).stdout.trim();
assert.match(updateVersion, /^codex-cli \d/);
if (nativeUpdate) assert.notEqual(updateVersion, nativeVersion, 'Version-upgrade qualification requires different native versions');
let keyringAccount = '';
let nativeKeyringSetupAttempted=false;
async function seedOwnedKeyringAccount(account, unavailable = false) {
  assert.equal(store,'keyring');assert.ok(apiKeyFixture);
  assert.ok(ownedKeychain?.startsWith(process.env.RUNNER_TEMP+'/')&&basename(ownedKeychain)==='runtime-identity-owned.keychain-db');
  if(unavailable) {
    assert.ok(keyringAccount,'Native setup must identify its owned entry first');
    // Remove only our native-created entry; native login restores it.
    // Leave native access controls out of the failure fixture.
    try {await execFile('/usr/bin/security',['delete-generic-password','-a',keyringAccount,'-s','Codex Auth',ownedKeychain],{env,timeout:10000});}
    catch(error){throw Error('Owned native credential removal failed ('+error.code+')');}
    return;
  }
  const authPath=join(codeRoot,'auth.json'),saved=await readFile(authPath),metadata=await stat(authPath);
  const backup=join(fixture,'unused-auth-preserved');await link(authPath,backup);
  const inputPath=join(fixture,'owned-keyring-input');
  await writeFile(inputPath,authValue(0,account).OPENAI_API_KEY+'\n',{mode:0o600});
  const input=await open(inputPath,'r');const started=Date.now();let timedOut=false;
  nativeKeyringSetupAttempted=true;
  const child=spawn(executable,['login','--with-api-key'],{env,stdio:[input.fd,'ignore','ignore']});
  const timer=setTimeout(()=>{timedOut=true;child.kill('SIGTERM');},10000);
  let result;
  try {result=await new Promise((resolve,reject)=>{child.once('error',()=>reject(Error('Owned native login spawn failed')));child.once('exit',(code,signal)=>resolve({code,signal}));});}
  finally {clearTimeout(timer);await input.close();await writeFile(backup,saved,{mode:0o600});await utimes(backup,metadata.atime,metadata.mtime);await unlink(authPath).catch(error=>{if(error.code!=='ENOENT')throw error;});await rename(backup,authPath);}
  assert.equal(result.code,0,'Owned native login failed '+JSON.stringify({...result,timedOut}));
  // Let the native CLI establish commit/profile metadata and the correct OS
  // namespace. Read only this disposable keychain's account attribute afterward.
  let description;
  try {description=await execFile('/usr/bin/security',['find-generic-password','-s','Codex Auth',ownedKeychain],{env,timeout:10000});}
  catch(error){throw Error('Native entry is outside the explicitly owned keychain ('+error.code+')');}
  const match=description.stdout.match(/"acct"<blob>="([^"]+)"/);
  assert.ok(match,'Owned native entry has no account attribute');keyringAccount=match[1];
  (evidence.nativeKeyringSeeds ||= []).push({backend:'official-native-login',elapsedMs:Date.now()-started});
}

const air = join(fixture, 'air');
await writeFile(air, `#!/bin/sh\nprintf '%s\\n' "$$" > ${quote(join(fixture, 'server.pid'))}\nprintf '%s\\n' "$XDG_RUNTIME_DIR" > ${quote(join(fixture, 'runtime.path'))}\nexec ${quote(binary)} serve --addr 127.0.0.1:${port} --no-auth\n`, { mode: 0o700 });
let server, browser, page, serverLog = '';
const evidence = { platform: process.platform + '/' + process.arch, nativeVersion, updateVersion, profile, store, declaredStore, apiKeyFixture, cases: [], provider: provider.observations };
const until = async (label, inspect, ms = 45000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = await inspect(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 200)); }
  throw Error(`Timed out: ${label}`);
};
const api = (path, body, method = 'POST') => page.evaluate(async ({ path, body, method }) => {
  const response = await fetch(path, body === undefined ? {} : { method, headers: { 'Content-Type': 'application/json', 'X-Chiso-Connection-Request': '1' }, body: JSON.stringify(body) });
  const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, outcome: response.headers.get('X-Chiso-Input-Outcome'), data };
}, { path, body, method });
const chat = async id => { const result = await api(`/api/sdk-chats/${id}`); assert.equal(result.status, 200); return result.data; };
const runtime = async () => { const result = await api('/api/ai/agents/runtimes'); assert.equal(result.status, 200); const value = result.data.agents.find(row => row.harness === 'codex'); assert.ok(value); return value; };
const history = async id => (await api(`/api/sdk-chats/${id}/history`)).data.events;
const create = async prompt => {
  const id = randomBytes(16).toString('hex');
  const result = await api('/api/sdk-chats', { creationId: id, harness: 'codex', provider: 'openai', model: 'gpt-6.2-sol', effort: 'low', projectPath: cwd, memoryExcluded: true, prompt });
  assert.equal(result.status, 201, JSON.stringify(result)); return result.data;
};
const settle = id => until('native completion ' + id, async () => { const current = await chat(id); return current.state === 'ready' ? current : false; });
try {
  if (store === 'keyring') {
    // Security preferences are resolved in the same private HOME as native
    // Codex; the owned login metadata hint remains a separate fixture file.
    for(const args of [['list-keychains','-d','user','-s',ownedKeychain],['default-keychain','-d','user','-s',ownedKeychain]]) {
      try {await execFile('/usr/bin/security',args,{env:{...env,HOME:nativeHome},timeout:10000});}catch(error){throw Error('Owned native keychain preference failed ('+error.code+')');}
    }
    await seedOwnedKeyringAccount('fixture-workspace');
    // Native-owned access controls need not permit the security utility to
    // read secret data. Actual native status and inference are authoritative.
    evidence.nativeKeyringRead={officialNativeSetup:true};
    const probe=spawn(executable,['app-server','--stdio'],{env,stdio:['pipe','pipe','ignore']});
    const pending=new Map();let sequence=0,buffer='',phase='initialize';
    const exited=new Promise(resolve=>probe.once('exit',(code,signal)=>resolve({code,signal})));
    probe.stdin.on('error',()=>{});
    const stopRequests=()=>{for(const row of pending.values())row.reject(Error('transport ended'));pending.clear();};
    probe.once('error',stopRequests);probe.once('exit',stopRequests);
    probe.stdout.on('data',data=>{buffer+=data;while(buffer.includes('\n')){const end=buffer.indexOf('\n'),line=buffer.slice(0,end);buffer=buffer.slice(end+1);try{const message=JSON.parse(line),row=pending.get(message.id);if(row){pending.delete(message.id);message.error?row.reject(Error('native RPC error')):row.resolve(message.result);}}catch{}}});
    const request=(method,params)=>new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});probe.stdin.write(JSON.stringify({id,method,params})+'\n');});
    const timer=setTimeout(stopRequests,8000);
    try {
      await request('initialize',{clientInfo:{name:'owned-keyring-probe',version:'1'},capabilities:{experimentalApi:true}});
      probe.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n');
      phase='config/read';const configResult=await request('config/read',{includeLayers:false});
      const selectedConfig=configResult.config || {};
      const selectedStore=selectedConfig.cli_auth_credentials_store || selectedConfig.cliAuthCredentialsStore;
      evidence.nativeKeyringRead.nativeStore=['file','auto','keyring','ephemeral'].includes(selectedStore)?selectedStore:'unreported';
      evidence.nativeKeyringRead.secretAuthStorage=selectedConfig.features?.secret_auth_storage ?? 'unreported';
      phase='getAuthStatus';const status=await request('getAuthStatus',{includeToken:true,refreshToken:false});
      evidence.nativeKeyringRead.authMethod=status.authMethod || 'none';
      evidence.nativeKeyringRead.requiresOpenaiAuth=status.requiresOpenaiAuth;
      evidence.nativeKeyringRead.nativeTokenMatchesFixture=status.authToken===authValue().OPENAI_API_KEY;
      assert.equal(evidence.nativeKeyringRead.nativeTokenMatchesFixture,true,'Actual native keyring must select the owned fixture credential');
    } catch {throw Error('Owned native keyring probe failed at '+phase+'; sanitized observation '+JSON.stringify(evidence.nativeKeyringRead));}
    finally {clearTimeout(timer);probe.kill('SIGTERM');await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,2000))]);}

  }
  // The bridge starts before this owned native executable is installed.
  await rename(executable,executable+'.not-installed');
  server = spawn('make', ['-o', 'web-public', '-o', 'sdk-chat-deps', 'dev-local', 'AIR=' + air, 'DEV_LOCAL_NAME=' + profile, `DEV_LOCAL_ADDR=127.0.0.1:${port}`], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', data => { serverLog += data; }); server.stderr.on('data', data => { serverLog += data; });
  await until('supported dev-local startup', async () => { if (server.exitCode !== null) throw Error('dev-local exited: ' + serverLog); return fetch(base + '/api/ai/library').then(response => response.ok).catch(() => false); }, 120000);
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  evidence.browserErrors = [];
  page.on('pageerror', error => { if (evidence.browserErrors.length < 12) evidence.browserErrors.push((error.stack || String(error)).slice(0, 2000)); });
  await page.goto(base);await page.getByRole('button',{name:'Skip for now',exact:true}).click();await page.getByRole('region',{name:'AI setup',exact:true}).waitFor({state:'detached'}); await page.getByRole('button', { name: 'Terminal', exact: true }).click(); await page.getByRole('textbox', { name: 'Terminal input' }).waitFor();
  const coldBridge=await api('/api/ai/agents/pi/runtime/restart',{});assert.equal(coldBridge.status,200,JSON.stringify(coldBridge));
  const absentBaseline=await runtime();
  await rename(executable+'.not-installed',executable);
  const installedBridge=await until('idle bridge adopts a previously absent native installation',async()=>{const value=await runtime();return value.instanceId&&value.instanceId!==absentBaseline.instanceId&&value.health==='responsive'?value:false;});
  const enabledNative=await api('/api/ai/library/codex/enable',{});assert.equal(enabledNative.status,200,JSON.stringify(enabledNative));
  evidence.cases.push({case:'stable absent-to-installed native launch refreshes an idle bridge',before:absentBaseline.instanceId,after:installedBridge.instanceId});
  let discoveryBlocked=true,creationPosts=0;
  const discoveryRoutes=route=>discoveryBlocked?route.fulfill({status:503,body:'Owned discovery failure'}):route.continue();
  const discoveryPattern=/\/api\/(?:ai\/library|sdk-chat-start-options|sdk-chat-names\/events)(?:\?|$)/;
  const countCreation=request=>{if(request.method()==='POST'&&request.url()===base+'/api/sdk-chats')creationPosts++;};
  page.on('request',countCreation);await page.route(discoveryPattern,discoveryRoutes);
  await page.goto('about:blank');await page.goto(base);await page.getByRole('button',{name:'New Chat',exact:true}).click();
  const discoveryInput=page.getByRole('textbox',{name:'First message',exact:true});await discoveryInput.waitFor();
  await until('discovery failure is recoverable in Agent menu',()=>page.locator('chiso-new-chat').evaluate(screen=>screen.discoveryFailed));
  await discoveryInput.fill('DISCOVERY_DRAFT_264');await page.getByRole('button',{name:'Send message',exact:true}).click();
  assert.equal(await discoveryInput.inputValue(),'DISCOVERY_DRAFT_264');assert.equal(creationPosts,0);
  discoveryBlocked=false;
  await until('automatic discovery recovery without sending',()=>page.locator('chiso-new-chat').evaluate(screen=>!!screen.catalog&&!screen.catalogLoading&&!screen.discoveryFailed));
  assert.equal(await discoveryInput.inputValue(),'DISCOVERY_DRAFT_264');assert.equal(creationPosts,0);
  discoveryBlocked=true;await page.goto('about:blank');await page.goto(base);await page.getByRole('button',{name:'New Chat',exact:true}).click();await discoveryInput.waitFor();
  await until('bounded retries remain manually recoverable',()=>page.locator('chiso-new-chat').evaluate(screen=>screen.discoveryFailed&&screen.discoveryFailures>=3));
  await page.locator('chiso-new-chat .agent-picker summary').click();
  await page.getByText('Retry settings',{exact:true}).waitFor();
  await page.screenshot({path:join(artifacts,'discovery-retry-menu.png'),animations:'disabled'});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:join(artifacts,'discovery-retry-menu-phone.png'),animations:'disabled'});await page.setViewportSize({width:1440,height:1000});
  discoveryBlocked=false;await page.getByText('Retry settings',{exact:true}).click();
  await until('Agent menu Retry recovers choices',()=>page.locator('chiso-new-chat').evaluate(screen=>!!screen.catalog&&!screen.catalogLoading&&!screen.discoveryFailed));
  assert.equal(creationPosts,0);await page.unroute(discoveryPattern,discoveryRoutes);page.off('request',countCreation);
  evidence.cases.push({case:'discovery retries automatically and through existing Agent menu without sending or adding chat status text'});
  await page.goto(base + '/#chat=new');
  await page.getByRole('textbox', {name:'First message',exact:true}).waitFor();
  await page.evaluate(path => { window.__muxtermDesktopBrowser={chooseChatFolder:true,send:message => window.dispatchEvent(new CustomEvent('muxterm-folder-chosen',{detail:{id:message.id,path}}))}; },cwd);
  const folderFailure = route => route.request().method()==='POST' ? route.fulfill({status:503,body:'Owned folder failure'}) : route.continue();
  await page.route(base+'/api/sdk-projects',folderFailure);
  await page.getByRole('button',{name:'Session location',exact:true}).click();
  await page.getByRole('menuitem',{name:'Add local folder…',exact:true}).click();
  await page.getByRole('menu',{name:'Session location',exact:true}).getByText('Choose another folder',{exact:true}).waitFor();
  assert.equal(await page.locator('chiso-new-chat').locator('.content > chiso-ui-feedback').count(),0);
  await page.screenshot({path:join(artifacts,'folder-recovery-menu.png'),animations:'disabled'});
  evidence.cases.push({case:'folder failure remains scoped to the existing location menu'});
  await page.unroute(base+'/api/sdk-projects',folderFailure);
  await page.evaluate(() => { delete window.__muxtermDesktopBrowser; });
  const primary = await create('PRIMARY_HOLD_264: remain active until the owned provider is released.');
  evidence.primary = primary;
  await until('real native inference request', () => provider.observations.some(row => row.hold));
  await page.goto(base + '/#chat=' + primary.id);
  const composer = page.getByRole('textbox', { name: 'Steer running turn', exact: true }); await composer.waitFor();
  const before = await chat(primary.id), baseline = await runtime();
  assert.equal(before.state, 'working'); assert.ok(before.nativeId && before.nativeActivityGeneration);
  evidence.baseline = { chat: before, runtime: baseline };
  const unchanged = async label => {
    const current = await chat(primary.id), status = await runtime();
    assert.equal(status.instanceId, baseline.instanceId, label); assert.equal(current.state, 'working', label);
    assert.equal(current.nativeId, before.nativeId); assert.equal(current.nativeActivityGeneration, before.nativeActivityGeneration);
    evidence.cases.push({ case: label, nativeId: current.nativeId, generation: current.nativeActivityGeneration, instanceId: status.instanceId });
  };
  const configPath = join(codeRoot, 'config.toml'), authPath = join(codeRoot, 'auth.json');

  if(store!=='keyring') {
    const saved=await readFile(authPath,'utf8');
    const racePeer=await create('Reply NATIVE_PROVIDER_CONFIRMED in the independent admission-race chat.');await settle(racePeer.id);
    for(const kind of ['changed','unavailable','preflight-unreadable','postflight-unreadable','dispatch-changed','dispatch-config-malformed','dispatch-config-unreadable','dispatch-config-postflight','dispatch-root-postflight']) {
      await writeFile(join(authControl,'phase'),'authority-race-'+kind);
      for(const name of ['hold','claimed','held.json','release'])await unlink(join(authControl,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});
      await writeFile(join(authControl,'hold'),'owned delayed observation');
      const oldID=randomBytes(16).toString('hex'),newID=randomBytes(16).toString('hex');
      let olderSettled=false,preservedCredential,preservedPolicy,rootMoved=false,heldSocket,socket,pendingNewer;
      const older=api(`/api/sdk-chats/${primary.id}`,{id:oldID,content:'A superseded credential observation must never admit this input.'}).then(value=>{olderSettled=true;return value;});
      try {
        const held=await until('actual old native credential result is held',()=>readFile(join(authControl,'held.json'),'utf8').then(JSON.parse).catch(()=>false));assert.equal(held.actualNativeResult,true);assert.equal(held.version,'1-admission-send');
        const heldAt=Date.now();
        if(kind.startsWith('dispatch-')) {
          const runtimeDir=(await readFile(join(fixture,'runtime.path'),'utf8')).trim();assert.equal(runtimeDir,join(env.TMPDIR || tmpdir(),'chiso-'+profile));
          socket=join(runtimeDir,'data/chiso/sdk-chat/sidecar.sock');heldSocket=socket+'.held';assert.ok((await stat(socket)).isSocket());
          const previousWaits=serverLog.split('sdk_auth_dispatch_wait operation=send').length;
          await rename(socket,heldSocket);await writeFile(join(authControl,'release'),'finish actual native inspection');
          await until('old request passed admission and waits at actual dispatch',()=>serverLog.split('sdk_auth_dispatch_wait operation=send').length>previousWaits,1500);
        }
        let next=authValue(0,'another-fixture-workspace');
        if(kind==='unavailable'){next=apiKeyFixture?{}:JSON.parse(saved);if(next.tokens)next.tokens.access_token='owned-opaque-auth-observation';}
        let newer;
        const newerRequest=()=>api(`/api/sdk-chats/${racePeer.id}`,{id:newID,content:'This changed or unavailable authority must be refused.'});
        if(kind==='dispatch-config-postflight'||kind==='dispatch-root-postflight') {
          for(const name of ['hold','claimed','held.json','release'])await unlink(join(authControl,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});
          // Existing-chat input resumes before its final send. Hold that
          // actual inspection before it can wait at the same missing socket.
          await writeFile(join(authControl,'hold-stage'),'resume');await writeFile(join(authControl,'hold'),'hold newer full inspection');
          let earlyNewer;pendingNewer=newerRequest().then(value=>{earlyNewer=value;return value;});
          const newerHeld=await until('newer actual observation held before deferred revalidation',async()=>{
            const value=await readFile(join(authControl,'held.json'),'utf8').then(JSON.parse).catch(()=>false);
            if(value)return value;if(earlyNewer)throw Error('Newer request settled before hold: '+earlyNewer.status+' '+earlyNewer.outcome);return false;
          });assert.equal(newerHeld.version,'1-admission-resume');
          if(kind==='dispatch-root-postflight'){await symlink(roots[1],join(fixture,'next-home'),'dir');await rename(join(fixture,'next-home'),codeRoot);rootMoved=true;}
          else await writeFile(configPath,'model = "');
          await writeFile(join(authControl,'release'),'release newer full inspection');newer=await pendingNewer;
        } else {
          if(kind==='dispatch-config-malformed')await writeFile(configPath,'model = "');
          else if(kind==='dispatch-config-unreadable'){preservedPolicy=join(fixture,'preserved-policy');await rename(configPath,preservedPolicy);await symlink('config.toml',configPath);}
          else if(kind.includes('unreadable')){preservedCredential=join(fixture,'preserved-credential-'+kind);await rename(authPath,preservedCredential);await symlink('auth.json',authPath);}
          else await writeFile(authPath,JSON.stringify(next));
          newer=kind==='postflight-unreadable'?null:await newerRequest();
        }
        if(newer){assert.equal(newer.status,409,JSON.stringify(newer));assert.equal(newer.outcome,'not-sent');}
        (evidence.authObservationRaces ||= []).push({kind,oldID,newID,primaryChat:primary.id,peerChat:racePeer.id,heldElapsedMs:Date.now()-heldAt,newerStatus:newer?.status ?? null,olderSettled,olderStatus:olderSettled?(await older).status:null});
        assert.equal(olderSettled,false,'The old admission must still await its held native result');
        if(!kind.startsWith('dispatch-')){const heldProcess=await execFile('ps',['-p',String(held.pid),'-o','stat=']);assert.ok(heldProcess.stdout.trim()&&!heldProcess.stdout.trim().startsWith('Z'));}
        if(heldSocket){await rename(heldSocket,socket);heldSocket=undefined;}
        await writeFile(join(authControl,'release'),'release actual native response');
        const stale=await older;assert.equal(stale.status,409,JSON.stringify(stale));assert.equal(stale.outcome,'not-sent');
        assert.deepEqual((await api(`/api/sdk-chats/${primary.id}/input-receipts?ids=${oldID}`)).data.accepted,[]);
        assert.deepEqual((await api(`/api/sdk-chats/${racePeer.id}/input-receipts?ids=${newID}`)).data.accepted,[]);
        evidence.cases.push({case:'older native credential result cannot admit input after newer '+kind+' authority',oldID,newID});
      } finally {
        await writeFile(join(authControl,'release'),'owned cleanup');if(heldSocket)await rename(heldSocket,socket);
        if(pendingNewer){const result=await pendingNewer.catch(()=>null);(evidence.deferredNewerResults ||= []).push({kind,status:result?.status ?? null,outcome:result?.outcome ?? null});}
        await older.catch(()=>{});await unlink(join(authControl,'hold-stage')).catch(()=>{});
        if(rootMoved){await symlink(roots[0],join(fixture,'next-home'),'dir');await rename(join(fixture,'next-home'),codeRoot);}
        if(preservedPolicy){await unlink(configPath);await rename(preservedPolicy,configPath);}else await writeFile(configPath,config);
        if(preservedCredential){await unlink(authPath);await rename(preservedCredential,authPath);}else await writeFile(authPath,saved);
      }
      await unchanged('superseded '+kind+' native observation preserved active work');
    }
  }

  // Local readiness hints may change while several new chats authenticate.
  // Every operation has a distinct durable creation identity; none is retried.
  let touching = true, touches = 0;
  await writeFile(join(authControl,'phase'),'metadata-churn');
  const touchMetadata = (async () => {
    while (touching) { await utimes(authPath, new Date(), new Date()); touches++; await new Promise(resolve => setTimeout(resolve, 5)); }
  })();
  let admissions;
  try {
    await new Promise(resolve => setTimeout(resolve, 100));
    admissions = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const creationId = randomBytes(16).toString('hex');
      const result = await api('/api/sdk-chats', { creationId, harness: 'codex', provider: 'openai', model: 'gpt-6.2-sol', effort: 'low', projectPath: cwd, memoryExcluded: true, prompt: `Concurrent metadata admission ${index}: reply NATIVE_PROVIDER_CONFIRMED.` });
      return { creationId, ...result };
    }));
  } finally { touching = false; await touchMetadata; }
  evidence.concurrentChurn = { touches, admissions };
  for (const result of admissions) { assert.equal(result.status, 201, JSON.stringify(result)); await settle(result.creationId); }
  await writeFile(join(authControl,'phase'),'ordinary');
  await unchanged('concurrent chat admission during continuous metadata churn');
  for (let iteration = 1; iteration <= 3; iteration++) {
    await writeFile(authPath, JSON.stringify(authValue(iteration), null, iteration % 2 ? 2 : 4), { mode: 0o600 });
    await writeFile(configPath, '# Metadata/config rewrite\n' + config);
    await utimes(authPath, new Date(), new Date());
    const refresh = await api('/api/ai/library/codex/refresh', {}); assert.equal(refresh.status, 200, JSON.stringify(refresh));
    await new Promise(resolve => setTimeout(resolve, 3300));
    await unchanged((apiKeyFixture ? 'same API key metadata and config rewrite ' : 'same-account OAuth rotation and config rewrite ') + iteration);
  }
  const keychainBefore = await stat(keychain);
  const libraryBefore = (await api('/api/ai/library')).data.agents.find(agent => agent.id === 'codex');
  if(process.platform==='darwin') {
    const preservedHint=join(fixture,'preserved-login-metadata');await rename(keychain,preservedHint);await symlink('login.keychain-db',keychain);
    try {
      const hintChat=await create('Reply NATIVE_PROVIDER_CONFIRMED while unrelated keychain metadata is unreadable.');await settle(hintChat.id);
      await unchanged('unreadable shared keychain hint cannot block authoritative native Codex admission');
    } finally {await unlink(keychain);await rename(preservedHint,keychain);}
  }
  await utimes(keychain, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  await new Promise(resolve => setTimeout(resolve, 6500));
  const keychainAfter = await stat(keychain), libraryAfter = (await api('/api/ai/library')).data.agents.find(agent => agent.id === 'codex');
  assert.notEqual(keychainAfter.mtimeMs, keychainBefore.mtimeMs);
  if (process.platform === 'darwin') assert.ok(libraryAfter.revision > libraryBefore.revision, 'Darwin readiness must observe the owned keychain metadata change');
  await unchanged(process.platform === 'darwin' ? 'Darwin unrelated login-keychain metadata observed without restart' : 'owned keychain fixture; Darwin qualification requires Mac CI');
  const originalAuth = await readFile(authPath, 'utf8');
  // Exercise the real composer, including its explicit not-sent draft recovery.
  try {
    await writeFile(configPath, 'model = "');
    await composer.fill('BOUNDARY_DRAFT_264');
    const [rejected] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/sdk-chats/' + primary.id) && response.request().method() === 'POST'),
      page.getByRole('button', { name: 'Steer current task', exact: true }).click(),
    ]);
    assert.equal(rejected.status(), 409); assert.equal(rejected.headers()['x-chiso-input-outcome'], 'not-sent');
    await until('restored boundary draft', async () => await composer.inputValue() === 'BOUNDARY_DRAFT_264');
    assert.equal(await page.getByText('Agent settings unavailable', { exact: true }).count(), 0);
    assert.equal(await page.locator('chiso-sdk-chat').locator('.body .status,.body .error,.activity-errors-indicator').count(), 0, 'Controller diagnostics must not become conversation text or generic error chips');
    await page.screenshot({ path: join(artifacts, 'boundary-draft-desktop.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: join(artifacts, 'boundary-draft-phone.png'), animations: 'disabled' }); await page.setViewportSize({ width: 1440, height: 1000 });
    evidence.cases.push({ case: 'real composer retains rejected boundary draft', outcome: 'not-sent', status: rejected.status() });
  } finally { await writeFile(configPath, config); }
  await composer.fill('');
  // Delay only the real server's definite refusal. A new composition must
  // survive together with the refused text in the ordinary persisted draft.
  const submissionUrl = base + '/api/sdk-chats/' + primary.id;
  await page.evaluate(target => {
    const original = globalThis.fetch;
    let release, held = false;
    const hold = new Promise(resolve => { release = resolve; });
    window.__work264Refusal = {seen:false,release,restore:() => {globalThis.fetch=original;}};
    globalThis.fetch = async (input,init) => {
      const response = await original(input,init);
      if (!held && new URL(input instanceof Request ? input.url : String(input),location.href).href === target && (init?.method || 'GET') === 'POST') {
        held = true;
        Object.assign(window.__work264Refusal,{seen:true,status:response.status,outcome:response.headers.get('X-Chiso-Input-Outcome'),id:JSON.parse(init.body).id});
        await hold;
      }
      return response;
    };
  },submissionUrl);
  try {
    await writeFile(configPath, 'model = "');
    await composer.fill('REFUSED_ORIGINAL_264');
    await page.getByRole('button', {name:'Steer current task', exact:true}).click();
    const actualRefusal = await until('real browser refusal held',() => page.evaluate(() => window.__work264Refusal.seen ? {status:window.__work264Refusal.status,outcome:window.__work264Refusal.outcome,id:window.__work264Refusal.id} : false));
    assert.equal(actualRefusal.status,409); assert.equal(actualRefusal.outcome,'not-sent');
    await composer.fill('NEWER_COMPOSITION_264');
    await page.evaluate(() => {window.__work264Refusal.release();window.__work264Refusal.restore();});
    await until('both authored drafts restored', async () => await composer.inputValue() === 'REFUSED_ORIGINAL_264\n\nNEWER_COMPOSITION_264');
    await page.reload(); await composer.waitFor();
    assert.equal(await composer.inputValue(), 'REFUSED_ORIGINAL_264\n\nNEWER_COMPOSITION_264');
    assert.equal((await history(primary.id)).filter(event => event.type === 'input.accepted' && event.inputId === actualRefusal.id).length, 0);
    evidence.cases.push({case:'definite refusal preserves newer composition across reload without replay',inputId:actualRefusal.id});
  } finally { await page.evaluate(() => {window.__work264Refusal?.release();window.__work264Refusal?.restore();}).catch(()=>{}); await writeFile(configPath,config); }
  await composer.fill('');
  const refused = async (label, mutate, restore) => {
    const inputId = randomBytes(16).toString('hex'); let result;
    try {
      await mutate(); result = await api(`/api/sdk-chats/${primary.id}`, { id: inputId, content: 'This boundary probe must never reach native input.', expectedGenerationId: before.nativeActivityGeneration });
      assert.equal(result.status, 409, JSON.stringify(result)); assert.equal(result.outcome, 'not-sent');
      const receipt = await api(`/api/sdk-chats/${primary.id}/input-receipts?ids=${inputId}`); assert.deepEqual(receipt.data.accepted, []);
      evidence.cases.push({ case: label, inputId, outcome: result.outcome, status: result.status, message: result.data });
    } finally { await restore(); }
    await unchanged(label + ' preserved active native ownership');
  };
  await refused('unknown settings', () => writeFile(configPath, 'model = "'), () => writeFile(configPath, config));
  // Defaults apply through native thread settings, not a shared idle gate.
  // Existing native thread permissions remain bound to that session.
  try {
    await writeFile(configPath, 'model_verbosity = "low"\n' + config);
    const inputId = randomBytes(16).toString('hex');
    const sent = await api(`/api/sdk-chats/${primary.id}`, { id: inputId, content: 'CHURN_STEER_CONFIRMED', expectedGenerationId: before.nativeActivityGeneration });
    assert.equal(sent.status, 202, JSON.stringify(sent));
    assert.ok((await history(primary.id)).some(event => event.type === 'input.accepted' && event.inputId === inputId));
    evidence.cases.push({ case: 'ordinary settings change retains native session admission', inputId });
  } finally { await writeFile(configPath, config); }
  await unchanged('ordinary settings change preserved active native ownership');
  if(!apiKeyFixture) {
    const changeClaims=async mutate=>{const value=JSON.parse(originalAuth),parts=value.tokens.access_token.split('.');const claims=JSON.parse(Buffer.from(parts[1],'base64url').toString());mutate(claims);parts[1]=Buffer.from(JSON.stringify(claims)).toString('base64url');value.tokens.access_token=parts.join('.');await writeFile(authPath,JSON.stringify(value));};
    for(const [label,mutate] of [['issuer',claims=>{claims.iss='https://different-issuer.invalid';}],['audience',claims=>{claims.aud=['different-native-audience'];}],['roles',claims=>{claims.roles=['different-native-role'];}],['missing issuer',claims=>{delete claims.iss;}]]) {
      await refused('effective native OAuth '+label+' boundary',()=>changeClaims(mutate),()=>writeFile(authPath,originalAuth));
    }
    await refused('unqualified opaque native OAuth bearer',async()=>{const value=JSON.parse(originalAuth);value.tokens.access_token='owned-opaque-token';await writeFile(authPath,JSON.stringify(value));},()=>writeFile(authPath,originalAuth));
    const previousDenied=provider.observations.filter(row=>row.kind==='auth-refresh'&&row.status===401).length;
    await refused('native permanently denied OAuth refresh remains fenced',async()=>{
      provider.setAuthRejected(true);const value=JSON.parse(originalAuth),parts=value.tokens.access_token.split('.');const claims=JSON.parse(Buffer.from(parts[1],'base64url').toString());claims.iat=Math.floor(Date.now()/1000)-7200;claims.exp=Math.floor(Date.now()/1000)-3600;value.tokens.access_token=signedFixtureToken(claims);await writeFile(authPath,JSON.stringify(value));
    },async()=>{provider.setAuthRejected(false);await writeFile(authPath,originalAuth);});
    assert.ok(provider.observations.filter(row=>row.kind==='auth-refresh'&&row.status===401).length>previousDenied,'Actual native refresh must reach the owned denied endpoint');
  }

  if (store === 'keyring') {
    const unchangedKeychainHint = await stat(keychain);
    await refused('native keyring account boundary with unchanged filesystem hints', () => seedOwnedKeyringAccount('another-fixture-workspace'), () => seedOwnedKeyringAccount('fixture-workspace'));
    assert.equal(await readFile(authPath, 'utf8'), originalAuth, 'This boundary must come from native keyring selection');
    assert.equal((await stat(keychain)).mtimeMs,unchangedKeychainHint.mtimeMs,'External keyring changes must not depend on a login-file hint');
  } else await refused('account boundary', () => writeFile(authPath, JSON.stringify(authValue(4, 'another-fixture-workspace'))), () => writeFile(authPath, originalAuth));
  if(store==='file'&&!noAuthDefault&&!apiKeyFixture) {
    const recoveryPeer=await create('Reply NATIVE_PROVIDER_CONFIRMED in the readiness recovery chat.');await settle(recoveryPeer.id);
    const restoredAuth=await readFile(authPath,'utf8'),originalInfo=await stat(authPath),stamp=new Date(Math.floor(Date.now()/1000)*1000-5000);
    const hint=info=>[info.ino,info.size,info.mode,info.mtimeMs];let pendingRecovery;
    const inspectionCount=async()=>{const rows=await readFile(join(authControl,'diagnostics.ndjson'),'utf8').catch(()=>'');return rows.split('\n').filter(Boolean).map(JSON.parse).filter(row=>row.event==='inspection-start').length;};
    try {
      for(const name of ['hold','claimed','held.json','release'])await unlink(join(authControl,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});
      await writeFile(authPath,'{}'.padEnd(Buffer.byteLength(restoredAuth),' '));await utimes(authPath,stamp,stamp);const unavailableHint=hint(await stat(authPath));
      const refusedID=randomBytes(16).toString('hex'),refused=await api(`/api/sdk-chats/${recoveryPeer.id}`,{id:refusedID,content:'Unavailable credentials must never admit this probe.'});assert.equal(refused.status,409,JSON.stringify(refused));assert.equal(refused.outcome,'not-sent');
      await writeFile(authPath,restoredAuth);await utimes(authPath,stamp,stamp);assert.deepEqual(hint(await stat(authPath)),unavailableHint,'Recovery deliberately preserves every filesystem hint');
      await writeFile(join(authControl,'hold-stage'),'resume');await writeFile(join(authControl,'hold'),'hold fresh restored native authority');
      const recoveredID=randomBytes(16).toString('hex');let earlyRecovery;
      pendingRecovery=api(`/api/sdk-chats/${recoveryPeer.id}`,{id:recoveredID,content:'Reply NATIVE_PROVIDER_CONFIRMED after authoritative credential recovery.'}).then(value=>{earlyRecovery=value;return value;});
      await until('fresh recovered native observation held',async()=>{const held=await readFile(join(authControl,'held.json'),'utf8').then(JSON.parse).catch(()=>false);if(held)return held;if(earlyRecovery)throw Error('Recovery settled before native hold: '+earlyRecovery.status);return false;});
      const count=await inspectionCount();assert.equal((await chat(primary.id)).state,'working');
      // This guarded request actually collects background fingerprints before
      // refusing restart. Passive status does not sample compatibility.
      const guarded=await api('/api/ai/agents/codex/runtime/restart',{});assert.equal(guarded.status,409,JSON.stringify(guarded));
      assert.equal(await inspectionCount(),count,'Cached negative readiness must not start another native inspection');
      await writeFile(join(authControl,'release'),'release actual recovered authority');const recovered=await pendingRecovery;assert.equal(recovered.status,202,JSON.stringify(recovered));
      await until('recovered exact input native completion',async()=>{const events=await history(recoveryPeer.id);return events.some(event=>event.type==='turn.completed'&&event.inputIds?.includes(recoveredID));});
      const events=await history(recoveryPeer.id);assert.equal(events.filter(event=>event.type==='input.accepted'&&event.inputId===recoveredID).length,1);assert.deepEqual((await api(`/api/sdk-chats/${recoveryPeer.id}/input-receipts?ids=${refusedID}`)).data.accepted,[]);
      evidence.cases.push({case:'cached negative readiness cannot fence fresh same-hint native credential recovery',fileHintsUnchanged:true,backgroundInspections:0,refusedID,recoveredID,nativeCompletion:true});
    } finally {await writeFile(join(authControl,'release'),'owned cleanup');await pendingRecovery?.catch(()=>{});await writeFile(authPath,restoredAuth);await utimes(authPath,originalInfo.atime,originalInfo.mtime);await unlink(join(authControl,'hold-stage')).catch(()=>{});}
    await unchanged('negative readiness recovery preserves active native ownership');
  }
  // A known refusal happens before creation; it must retain the opening draft
  // instead of entering receipt polling for a chat that does not exist.
  await page.goto(base+'/#chat=new');
  const opening=page.getByRole('textbox',{name:'First message',exact:true});await opening.waitFor();
  await until('new-chat settings ready',()=>page.locator('chiso-new-chat').evaluate(screen=>!!screen.catalog&&!screen.catalogLoading&&!screen.catalogError));
  await opening.fill('OPENING_REFUSED_264');
  let refusedCreation;
  try {
    if(store==='keyring')await seedOwnedKeyringAccount('another-fixture-workspace');
    else await writeFile(authPath,JSON.stringify(authValue(4,'another-fixture-workspace')));
    await until('new-chat settings remain ready',()=>page.locator('chiso-new-chat').evaluate(screen=>!!screen.catalog&&!screen.catalogLoading&&!screen.catalogError));
    const [response]=await Promise.all([page.waitForResponse(r=>r.url()===base+'/api/sdk-chats'&&r.request().method()==='POST'),page.getByRole('button',{name:'Send message',exact:true}).click()]);
    refusedCreation=response.request().postDataJSON().creationId;
    assert.equal(response.status(),422,await response.text());assert.equal(response.headers()['x-chiso-input-outcome'],'not-sent');
    await until('opening draft restored',async()=>await opening.inputValue()==='OPENING_REFUSED_264');
    assert.deepEqual(await page.locator('chiso-new-chat').evaluate(screen=>({uncertain:screen.creationUncertain,attempt:!!screen.creationAttempt})),{uncertain:false,attempt:false});
    assert.equal((await api(`/api/sdk-chats/${refusedCreation}`)).status,404);
    await page.screenshot({path:join(artifacts,'opening-draft-retained.png'),animations:'disabled'});
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:join(artifacts,'opening-draft-retained-phone.png'),animations:'disabled'});await page.setViewportSize({width:1440,height:1000});
    evidence.cases.push({case:'definite new-chat refusal retains opening draft without creation polling',creationId:refusedCreation});
  } finally {
    if(store==='keyring')await seedOwnedKeyringAccount('fixture-workspace');else await writeFile(authPath,originalAuth);
  }
  const [explicitOpening]=await Promise.all([page.waitForResponse(r=>r.url()===base+'/api/sdk-chats'&&r.request().method()==='POST'),page.getByRole('button',{name:'Send message',exact:true}).click()]);
  assert.equal(explicitOpening.status(),201,await explicitOpening.text());const opened=await explicitOpening.json();await settle(opened.id);
  assert.notEqual(opened.id,refusedCreation);assert.equal((await history(opened.id)).filter(event=>event.type==='input.accepted'&&event.text==='OPENING_REFUSED_264').length,1);
  for(const stage of ['start','send']) {
    await page.goto(base+'/#chat=new');await opening.waitFor();
    await until('late opening settings ready',()=>page.locator('chiso-new-chat').evaluate(screen=>!!screen.catalog&&!screen.catalogLoading&&!screen.catalogError));
    const firstName='opening-'+stage+'.txt',secondName='newer-'+stage+'.txt',firstText='LATE_'+stage.toUpperCase()+'_REFUSED_264',secondText='NEWER_'+stage.toUpperCase()+'_DRAFT_264';
    await page.locator('chiso-new-chat input[type=file]').setInputFiles({name:firstName,mimeType:'text/plain',buffer:Buffer.from('owned opening attachment')});
    await until('opening upload ready',()=>page.locator('chiso-new-chat').evaluate(screen=>screen.attachments.length===1&&screen.attachments.every(file=>file.id&&!file.uploading)));
    await opening.fill(firstText);
    for(const name of ['hold','claimed','held.json','release'])await unlink(join(authControl,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});
    await writeFile(join(authControl,'hold-stage'),stage);await writeFile(join(authControl,'hold'),'hold actual late opening admission');
    const responsePromise=page.waitForResponse(r=>r.url()===base+'/api/sdk-chats'&&r.request().method()==='POST');
    await page.getByRole('button',{name:'Send message',exact:true}).click();
    try {
      const held=await until('actual '+stage+' opening observation held',()=>readFile(join(authControl,'held.json'),'utf8').then(JSON.parse).catch(()=>false));assert.equal(held.version,'1-admission-'+stage);
      assert.equal(await opening.isEnabled(),true);await opening.fill(secondText);
      await page.locator('chiso-new-chat input[type=file]').setInputFiles({name:secondName,mimeType:'text/plain',buffer:Buffer.from('owned newer attachment')});
      await until('newer upload ready during creation',()=>page.locator('chiso-new-chat').evaluate(screen=>screen.attachments.length===2&&screen.attachments.every(file=>file.id&&!file.uploading)));
      await writeFile(configPath,'sandbox_mode = "read-only"\n'+config);await writeFile(join(authControl,'release'),'release actual opening metadata');
      const response=await responsePromise;assert.equal(response.status(),422,await response.text());assert.equal(response.headers()['x-chiso-input-outcome'],'not-sent');
      const record=await response.json();const created=record.chat;assert.equal(created.openingRefused,true);assert.equal(created.state,'ready');assert.equal(created.userTurns || 0,0);
      assert.equal(created.id,response.request().postDataJSON().creationId,'The already-created conversation identity must be retained');
      await writeFile(configPath,config);
      const restored=page.locator('chiso-sdk-chat .composer textarea');await restored.waitFor();
      await until('late opening text restored into ordinary composer',async()=>await restored.inputValue()===firstText+'\n\n'+secondText);
      await page.getByText(firstName,{exact:true}).first().waitFor();await page.getByText(secondName,{exact:true}).first().waitFor();
      assert.deepEqual((await api(`/api/sdk-chats/${created.id}/input-receipts?ids=${created.id}:opening`)).data.accepted,[]);
      await page.screenshot({path:join(artifacts,'late-opening-'+stage+'-draft.png'),animations:'disabled'});
      assert.equal(await page.locator('chiso-sdk-chat .body .status,chiso-sdk-chat .body .error').count(),0);
      await page.setViewportSize({width:390,height:844});await page.screenshot({path:join(artifacts,'late-opening-'+stage+'-draft-phone.png'),animations:'disabled'});await page.setViewportSize({width:1440,height:1000});
      await page.reload();await restored.waitFor();await until('late opening ordinary draft survives reload',async()=>await restored.inputValue()===firstText+'\n\n'+secondText);
      await page.getByText(firstName,{exact:true}).first().waitFor();await page.getByText(secondName,{exact:true}).first().waitFor();
      const beforeExplicit=await chat(created.id);
      const [sent]=await Promise.all([page.waitForResponse(r=>r.url()===base+`/api/sdk-chats/${created.id}`&&r.request().method()==='POST'),page.getByRole('button',{name:'Send message',exact:true}).click()]);assert.equal(sent.status(),202,await sent.text());await settle(created.id);
      const afterExplicit=await chat(created.id);assert.ok(afterExplicit.nativeId);if(beforeExplicit.nativeId)assert.equal(afterExplicit.nativeId,beforeExplicit.nativeId);
      assert.equal((await history(created.id)).filter(event=>event.type==='input.accepted'&&event.text===firstText+'\n\n'+secondText).length,1);
      assert.deepEqual((await api(`/api/sdk-chats/${created.id}/input-receipts?ids=${created.id}:opening`)).data.accepted,[]);
      evidence.cases.push({case:'definite '+stage+' refusal reconciles created chat and restores original/newer text/files through reload and explicit send',chatId:created.id,conversationRetained:true,nativeThreadRetained:!!beforeExplicit.nativeId});
    } finally {await writeFile(configPath,config);await writeFile(join(authControl,'release'),'owned cleanup');await responsePromise.catch(()=>{});await unlink(join(authControl,'hold-stage')).catch(()=>{});}
  }
  // A browser-only remote transport forwards each request once to this same
  // owned native backend. Catalogs omit retained remote IDs; no SSH host or
  // external account is used or claimed qualified by this routing fixture.
  const remoteHost='ssh:work264-route',remotePrefix='/api/remote-chat/'+encodeURIComponent(remoteHost),remoteOnly=new Set(),remotePosts=new Map(),localMisroutes=[];
  let remoteMode='response',activeRemoteCreate;
  const remoteRecord=async id=>{const result=await api(remotePrefix+`/api/sdk-chats/${id}`);assert.equal(result.status,200);return result.data;};
  const remoteHistory=async id=>(await api(remotePrefix+`/api/sdk-chats/${id}/history`)).data.events;
  const remoteResponses=[],routeErrors=[],snapshotGates=new Map(),heldSnapshots=new Set();evidence.remoteRouting={responses:remoteResponses,localMisroutes,errors:routeErrors,abortedReads:0};
  const guardedRoute=handler=>async route=>{
    try {await handler(route);}catch(error){
      if(route.request().method()==='GET'&&/Route is already handled|Target page, context or browser has been closed|Request context disposed|ERR_ABORTED/.test(String(error))){evidence.remoteRouting.abortedReads++;return;}
      routeErrors.push({method:route.request().method(),kind:'fixture-forward-error'});await route.abort().catch(()=>{});
    }
  };
  const remoteInventory=guardedRoute(async route=>route.fulfill({json:{connected:[{id:remoteHost,name:'Owned route fixture',state:'connected'}],discovered:[],errors:[]}}));
  const localOnly=guardedRoute(async route=>{
    const request=route.request(),url=new URL(request.url());
    if(request.method()==='GET'&&url.pathname==='/api/sdk-chats') {
      const response=await route.fetch(),rows=await response.json();await route.fulfill({response,json:rows.filter(row=>!remoteOnly.has(row.id))});return;
    }
    const id=/^\/api\/sdk-chats\/([^/]+)/.exec(url.pathname)?.[1];
    if(id&&remoteOnly.has(id)){localMisroutes.push({id,path:url.pathname});await route.fulfill({status:404,body:'Owned fixture is remote only'});return;}
    await route.continue();
  });
  const remoteWire=guardedRoute(async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname.slice(remotePrefix.length)+url.search;
    if(request.method()==='GET'&&/^\/api\/sdk-chats(?:\?|$)/.test(path)){await route.fulfill({json:[]});return;}
    if(path.includes('/events')){
      // Forward the actual server's first complete SSE frame (its snapshot),
      // then close this bounded read. Never fabricate chat/native events.
      const controller=new AbortController();
      try {
        const stream=await fetch(base+path,{headers:{'Sec-Fetch-Site':'same-origin'},signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])});
        if(!stream.ok){await route.fulfill({status:stream.status,body:await stream.text()});return;}
        const reader=stream.body.getReader();let body=Buffer.alloc(0);
        while(!body.includes(Buffer.from('\n\n'))&&body.length<65536){const part=await reader.read();if(part.done)break;body=Buffer.concat([body,Buffer.from(part.value)]);}
        await reader.cancel();assert.ok(body.includes(Buffer.from('\n\n')),'Expected an observed complete SSE frame');
        const id=/^\/api\/sdk-chats\/([^/]+)\/events/.exec(path)?.[1];if(id){heldSnapshots.add(id);await snapshotGates.get(id)?.promise;}
        await route.fulfill({status:200,contentType:'text/event-stream',body});
      } finally {controller.abort();}
      return;
    }
    const creation=request.method()==='POST'&&path==='/api/sdk-chats'?request.postDataJSON():null;
    if(creation){activeRemoteCreate=creation.creationId;remoteOnly.add(creation.creationId);remotePosts.set(creation.creationId,(remotePosts.get(creation.creationId)||0)+1);let release;const promise=new Promise(resolve=>{release=resolve;});snapshotGates.set(creation.creationId,{promise,release});}
    // API forwarding must preserve the same human-browser classification as
    // this fixture's Node API helper; it never targets another host/service.
    const headers=await request.allHeaders(),browserHeaderPresent=headers['sec-fetch-site']==='same-origin';headers['sec-fetch-site']='same-origin';
    const response=await route.fetch({url:base+path,headers});
    if(creation){const body=await response.text();remoteResponses.push({id:creation.creationId,status:response.status(),outcome:response.headers()['x-chiso-input-outcome'] || null,browserHeaderPresent,reason:body.includes('invalid browser creation identity')?'browser-identity':body.includes('remote host is not connected')?'host-not-connected':body.includes('Agent settings unavailable')?'settings-unavailable':'other'});}

    if(creation&&remoteMode==='reconcile'&&response.status()===422){await route.fulfill({status:503,contentType:'text/plain',body:'Owned lost acknowledgement'});return;}
    await route.fulfill({response});
  });
  await page.route(base+'/api/remotes',remoteInventory);await page.route(base+'/api/sdk-chats**',localOnly);await page.route(base+remotePrefix+'/**',remoteWire);
  try {
    for(remoteMode of ['response','reconcile']) {
      await page.goto(base+'/#chat=new');await page.reload();await opening.waitFor();
      await page.getByRole('button',{name:'Session location',exact:true}).click();await page.getByRole('menuitem',{name:'Choose machine…',exact:true}).click();await page.getByRole('menuitem',{name:/Owned route fixture/}).click();
      await until('remote settings ready',()=>page.locator('chiso-new-chat').evaluate(screen=>screen.remoteHost==='ssh:work264-route'&&!!screen.catalog&&!screen.catalogLoading&&!screen.catalogError));
      const original='REMOTE_'+remoteMode.toUpperCase()+'_REFUSED_264',newer='REMOTE_NEWER_'+remoteMode.toUpperCase()+'_264';await opening.fill(original);
      for(const name of ['hold','claimed','held.json','release'])await unlink(join(authControl,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});
      await writeFile(join(authControl,'hold-stage'),'send');await writeFile(join(authControl,'hold'),'hold actual remote-route opening');
      const responsePromise=page.waitForResponse(r=>r.url()===base+remotePrefix+'/api/sdk-chats'&&r.request().method()==='POST');await page.getByRole('button',{name:'Send message',exact:true}).click();
      try {
        await until('actual remote-route opening held',async()=>{
          const held=await readFile(join(authControl,'held.json'),'utf8').then(JSON.parse).catch(()=>false);if(held)return held;
          const early=remoteResponses.find(row=>row.id===activeRemoteCreate);if(early)throw Error('Remote creation settled before native hold: '+JSON.stringify(early));if(routeErrors.length)throw Error('Owned remote transport failed: '+JSON.stringify(routeErrors));return false;
        });await opening.fill(newer);
        await writeFile(configPath,'sandbox_mode = "read-only"\n'+config);await writeFile(join(authControl,'release'),'release owned remote opening');
        const response=await responsePromise;assert.equal(response.status(),remoteMode==='reconcile'?503:422);const id=response.request().postDataJSON().creationId;await writeFile(configPath,config);
        const restored=page.locator('chiso-sdk-chat .composer textarea');await restored.waitFor();await until('retained remote draft restored',async()=>await restored.inputValue()===original+'\n\n'+newer);
        await until('actual remote snapshot held',()=>heldSnapshots.has(id));
        assert.equal(await page.locator('chiso-sdk-chat').evaluate(screen=>!!screen.chat),false,'This check must run before catalog/snapshot metadata is available');
        assert.equal(await page.locator('chiso-sdk-chat-settings').evaluate(control=>control.remoteHost),remoteHost);assert.deepEqual(localMisroutes,[]);
        (evidence.remoteRouting.beforeSnapshot ||= []).push({mode:remoteMode,chatMetadataPresent:false,settingsHostCorrect:true,localRequests:0});snapshotGates.get(id).release();
        await until('actual remote snapshot loaded',()=>page.locator('chiso-sdk-chat').evaluate(screen=>screen.chat?.remoteHost==='ssh:work264-route'));
        assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('host'),remoteHost);assert.deepEqual(localMisroutes,[]);assert.deepEqual(routeErrors,[]);assert.equal(remotePosts.get(id),1);
        assert.equal(await page.getByText('Chat unavailable',{exact:true}).count(),0);assert.deepEqual((await api(remotePrefix+`/api/sdk-chats/${id}/input-receipts?ids=${id}:opening`)).data.accepted,[]);
        await page.screenshot({path:join(artifacts,'remote-opening-'+remoteMode+'-draft.png'),animations:'disabled'});
        await page.setViewportSize({width:390,height:844});await page.screenshot({path:join(artifacts,'remote-opening-'+remoteMode+'-draft-phone.png'),animations:'disabled'});await page.setViewportSize({width:1440,height:1000});
        const beforeRemote=await remoteRecord(id);
        const [sent]=await Promise.all([page.waitForResponse(r=>r.url()===base+remotePrefix+`/api/sdk-chats/${id}`&&r.request().method()==='POST'),page.getByRole('button',{name:'Send message',exact:true}).click()]);assert.equal(sent.status(),202,await sent.text());const acknowledgement=await sent.json();assert.ok(acknowledgement.inputId);
        const nativeHistory=await until('remote native completion for exact input',async()=>{const events=await remoteHistory(id);return events.some(event=>event.type==='turn.completed'&&event.inputIds?.includes(acknowledgement.inputId))?events:false;});
        assert.ok(nativeHistory.some(event=>event.type!=='input.accepted'&&JSON.stringify(event).includes('NATIVE_PROVIDER_CONFIRMED')),'Actual native output must confirm inference');
        const afterRemote=await remoteRecord(id);assert.ok(afterRemote.nativeId);if(beforeRemote.nativeId)assert.equal(afterRemote.nativeId,beforeRemote.nativeId);
        assert.equal(nativeHistory.filter(event=>event.type==='input.accepted'&&event.text===original+'\n\n'+newer).length,1);assert.equal(remotePosts.get(id),1);assert.deepEqual(localMisroutes,[]);
        evidence.cases.push({case:'retained remote '+remoteMode+' refusal omitted from catalogs preserves host routing/draft and one explicit native send',chatId:id,remoteWireFixture:true});
      } finally {for(const gate of snapshotGates.values())gate.release();await writeFile(configPath,config);await writeFile(join(authControl,'release'),'owned cleanup');await responsePromise.catch(()=>{});await unlink(join(authControl,'hold-stage')).catch(()=>{});}
    }
  } finally {for(const gate of snapshotGates.values())gate.release();await page.unrouteAll({behavior:'wait'});}
  await page.goto(base+'/#chat='+primary.id);await page.reload();await composer.waitFor();assert.deepEqual(routeErrors,[]);

  // Walk the visible side-chat action and composer; a late refusal must return
  // authored text to this same created conversation without another send.
  await page.goto(base+'/#chat='+primary.id);await composer.waitFor();
  await page.getByRole('button',{name:'Ask in side chat',exact:true}).first().click();
  const side=page.locator('chiso-side-chat chiso-sdk-chat');
  const sideComposer=side.locator('.composer textarea');await sideComposer.waitFor();
  await until('side-chat settings ready',()=>side.evaluate(screen=>!!screen.sideSelection));
  const sideFirst='SIDE_OPENING_REFUSED_264',sideNewer='SIDE_NEWER_DRAFT_264';
  await sideComposer.fill(sideFirst);
  for(const name of ['hold','claimed','held.json','release'])await unlink(join(authControl,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});
  await writeFile(join(authControl,'hold-stage'),'send');await writeFile(join(authControl,'hold'),'hold actual side opening');
  const sideResponsePromise=page.waitForResponse(r=>r.url()===base+'/api/sdk-chats'&&r.request().method()==='POST');
  await side.getByRole('button',{name:'Send message',exact:true}).click();
  try {
    await until('actual side opening held',()=>readFile(join(authControl,'held.json'),'utf8').then(JSON.parse).catch(()=>false));
    await sideComposer.fill(sideNewer);
    await writeFile(configPath,'sandbox_mode = "read-only"\n'+config);await writeFile(join(authControl,'release'),'release side observation');
    const response=await sideResponsePromise;assert.equal(response.status(),422,await response.text());assert.equal(response.headers()['x-chiso-input-outcome'],'not-sent');
    const {chat:created}=await response.json();assert.equal(created.openingRefused,true);assert.equal(created.sideParentId,primary.id);
    await writeFile(configPath,config);
    await until('side original and newer drafts restored',async()=>await sideComposer.inputValue()===sideFirst+'\n\n'+sideNewer);
    assert.deepEqual((await api(`/api/sdk-chats/${created.id}/input-receipts?ids=${created.id}:opening`)).data.accepted,[]);
    await page.screenshot({path:join(artifacts,'late-side-opening-draft.png'),animations:'disabled'});
    const [sent]=await Promise.all([page.waitForResponse(r=>r.url()===base+`/api/sdk-chats/${created.id}`&&r.request().method()==='POST'),side.getByRole('button',{name:'Send message',exact:true}).click()]);assert.equal(sent.status(),202,await sent.text());await settle(created.id);
    assert.equal((await history(created.id)).filter(event=>event.type==='input.accepted'&&event.text===sideFirst+'\n\n'+sideNewer).length,1);
    evidence.cases.push({case:'visible side-chat late refusal restores original and newer ordinary draft; explicit native send accepted once',chatId:created.id});
  } finally {await writeFile(configPath,config);await writeFile(join(authControl,'release'),'owned cleanup');await sideResponsePromise.catch(()=>{});await unlink(join(authControl,'hold-stage')).catch(()=>{});}
  await page.getByRole('button',{name:'Close utility pane',exact:true}).click();
  await page.goto(base+'/#chat='+primary.id);await composer.waitFor();
  const replaceRoot = async path => { await symlink(path, join(fixture, 'next-home'), 'dir'); await rename(join(fixture, 'next-home'), codeRoot); };
  await refused('state-root boundary', () => replaceRoot(roots[1]), () => replaceRoot(roots[0]));
  const preservedRoot=join(fixture,'root-a-preserved'),replacementRoot=join(fixture,'root-a-replacement');
  await mkdir(replacementRoot,{mode:0o700});
  for(const name of ['auth.json','config.toml'])await cp(join(roots[0],name),join(replacementRoot,name));
  await refused('same-path state directory replacement with copied credentials and settings',async()=>{await rename(roots[0],preservedRoot);await rename(replacementRoot,roots[0]);},async()=>{await rename(roots[0],replacementRoot);await rename(preservedRoot,roots[0]);});

  // Match a versioned native installation: accepted work retains its original
  // executable and helpers while new launches resolve the updated command.
  const updatedPackage = join(fixture, 'native-update');
  await cp(dirname(updateFile), updatedPackage, { recursive: true });
  await symlink(await nativeCommand(updatedPackage), executable + '.next'); await rename(executable + '.next', executable);
  assert.equal((await execFile(executable, ['--version'], { env })).stdout.trim(), updateVersion);
  await new Promise(resolve => setTimeout(resolve, 6500)); await unchanged(nativeUpdate ? `native version upgrade deferred ${nativeVersion} to ${updateVersion}` : 'same-version native identity replacement while active');
  const steerId = randomBytes(16).toString('hex');
  const steer = await api(`/api/sdk-chats/${primary.id}`, { id: steerId, content: 'CHURN_STEER_CONFIRMED', expectedGenerationId: before.nativeActivityGeneration });
  assert.equal(steer.status, 202, JSON.stringify(steer)); evidence.steer = { id: steerId, result: steer };
  const concurrent = await create('Reply NATIVE_PROVIDER_CONFIRMED in this concurrent chat.'); await settle(concurrent.id); evidence.concurrent = concurrent;
  const goalPath = `/api/sdk-chats/${concurrent.id}/goal`;
  let goal = (await api(goalPath)).data;
  const proposal = randomBytes(16).toString('hex'), objective = 'Keep this verification goal paused until an explicit human start.';
  let controlled = await api(goalPath, { action: 'propose', objective, expectedVersion: goal.controlVersion, clientRef: proposal }, 'PATCH'); assert.equal(controlled.status, 202, JSON.stringify(controlled));
  goal = controlled.data;
  controlled = await api(goalPath, { action: 'approve', proposalId: proposal, expectedVersion: goal.controlVersion, clientRef: randomBytes(16).toString('hex') }, 'PATCH'); assert.equal(controlled.status, 202, JSON.stringify(controlled));
  goal = await until('actual paused native goal', async () => { const value = (await api(goalPath)).data; return value.state === 'paused' && value.nativeGoal?.condition === objective ? value : false; });
  controlled = await api(goalPath, { action: 'pause', expectedVersion: goal.controlVersion, clientRef: randomBytes(16).toString('hex') }, 'PATCH'); assert.equal(controlled.status, 202, JSON.stringify(controlled));
  evidence.pausedGoal = await until('human pause native acknowledgement', async () => { const value = (await api(goalPath)).data; return value.humanPaused && value.state === 'paused' && value.receipts.every(receipt => receipt.status !== 'dispatching') ? value : false; });
  await unchanged('steering and new chat admitted during pending executable update');
  await composer.fill('UNSENT_DRAFT_264'); await page.screenshot({ path: join(artifacts, 'active-churn-desktop.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: join(artifacts, 'active-churn-phone.png'), animations: 'disabled' }); await page.setViewportSize({ width: 1440, height: 1000 });
  provider.release(); await settle(primary.id);
  const accepted = await history(primary.id); assert.equal(accepted.filter(event => event.type === 'input.accepted' && event.inputId === steerId).length, 1);
  assert.ok(accepted.some(event => event.type === 'turn.completed' && event.inputIds?.includes(steerId)), 'Native completion must acknowledge the steered input identity');
  evidence.acceptedIds = accepted.filter(event => event.type === 'input.accepted').map(event => event.inputId);
  evidence.adopted = await until('automatic safe idle adoption', async () => { const value = await runtime(); return value.instanceId && value.instanceId !== baseline.instanceId && value.health === 'responsive' ? value : false; });
  const pausedAfter = (await api(goalPath)).data;
  assert.equal(pausedAfter.humanPaused, true); assert.equal(pausedAfter.state, 'paused'); assert.equal(pausedAfter.controlVersion, evidence.pausedGoal.controlVersion); assert.equal(pausedAfter.nativeGoal?.nativeId, evidence.pausedGoal.nativeGoal.nativeId); assert.equal(pausedAfter.nativeGoal?.condition, objective); evidence.pausedAfter = pausedAfter;
  assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), 'UNSENT_DRAFT_264');
  const resumeId = randomBytes(16).toString('hex'); const resumed = await api(`/api/sdk-chats/${primary.id}`, { id: resumeId, content: 'Reply NATIVE_PROVIDER_CONFIRMED after resuming the same native thread.' }); assert.equal(resumed.status, 202, JSON.stringify(resumed));
  const restored = await settle(primary.id); assert.equal(restored.nativeId, before.nativeId); evidence.restored = restored;
  assert.equal((await execFile(executable, ['--version'], { env })).stdout.trim(), updateVersion);
  const finalHistory = await history(primary.id); assert.ok(finalHistory.some(event => event.type === 'input.accepted' && event.inputId === resumeId));
  await writeFile(join(artifacts, 'native-history.json'), JSON.stringify(finalHistory, null, 2));
  await page.screenshot({ path: join(artifacts, 'resumed-draft-desktop.png'), animations: 'disabled' });
  await writeFile(configPath, config.replace(provider.url, provider.url.replace('/v1', '/v2')));
  evidence.configAdopted = await until('automatic effective provider-route adoption', async () => { const value = await runtime(); return value.instanceId && value.instanceId !== evidence.adopted.instanceId && value.health === 'responsive' ? value : false; });
  const configured = await create('Reply NATIVE_PROVIDER_CONFIRMED on the newly configured provider route.'); await settle(configured.id);
  assert.ok(provider.observations.some(row => row.path === '/v2/responses'), 'Actual native inference must use the changed provider route');
  if(process.platform==='darwin') {
    const idleBaseline=await runtime();
    for(let iteration=0;iteration<3;iteration++) {
      await utimes(keychain,new Date(),new Date(Date.now()+(iteration+1)*1000));await new Promise(resolve=>setTimeout(resolve,3300));
      assert.equal((await runtime()).instanceId,idleBaseline.instanceId,'Unrelated legacy keychain discovery must not restart an idle shared bridge');
    }
    const id=randomBytes(16).toString('hex');const resumed=await api(`/api/sdk-chats/${primary.id}`,{id,content:'Reply NATIVE_PROVIDER_CONFIRMED after idle unrelated keychain metadata churn.'});assert.equal(resumed.status,202,JSON.stringify(resumed));const after=await settle(primary.id);assert.equal(after.nativeId,before.nativeId);assert.equal((await runtime()).instanceId,idleBaseline.instanceId);
    evidence.cases.push({case:'unrelated legacy keychain hints do not churn an idle bridge; real Codex input remains live',instanceId:idleBaseline.instanceId});
  }
  if (apiKeyFixture) assert.ok(provider.observations.filter(row => row.path.endsWith('/responses')).every(row => row.fixtureApiKey), 'Actual native inference must use only the scoped fixture key');
  evidence.cases.push({ case: 'genuine config change adopted by actual native inference', path: '/v2/responses', instanceId: evidence.configAdopted.instanceId });
  if (store === 'keyring') {
    const warm = await create('Reply NATIVE_PROVIDER_CONFIRMED before the owned credential-read failure.');await settle(warm.id);
    const unknownID=randomBytes(16).toString('hex');
    const unchangedHints=[await stat(authPath),await stat(keychain)];
    try {
      await seedOwnedKeyringAccount('fixture-workspace',true);
      const refusedUnknown=await api(`/api/sdk-chats/${warm.id}`,{id:unknownID,content:'This uncertain credential observation must never reach native input.'});
      assert.equal(refusedUnknown.status,409,JSON.stringify(refusedUnknown));assert.equal(refusedUnknown.outcome,'not-sent');
      assert.deepEqual((await api(`/api/sdk-chats/${warm.id}/input-receipts?ids=${unknownID}`)).data.accepted,[]);
      assert.equal((await stat(authPath)).mtimeMs,unchangedHints[0].mtimeMs);assert.equal((await stat(keychain)).mtimeMs,unchangedHints[1].mtimeMs);
      evidence.cases.push({case:'failed fresh native keyring observation refuses idle input despite warm prior identity',inputId:unknownID});
    } catch(error) {
      evidence.nativeKeyringUnknownFailure=String(error);throw error;
    } finally {
      try {await seedOwnedKeyringAccount('fixture-workspace');}
      catch(error){evidence.nativeKeyringRestoreFailure=String(error);if(!evidence.nativeKeyringUnknownFailure)throw error;}
    }
    const explicit=await api(`/api/sdk-chats/${warm.id}`,{id:randomBytes(16).toString('hex'),content:'Reply NATIVE_PROVIDER_CONFIRMED after explicitly sending with restored owned credentials.'});
    assert.equal(explicit.status,202,JSON.stringify(explicit));await settle(warm.id);
  }
  if(noAuthDefault) {
    assert.ok(provider.observations.filter(row=>row.path.endsWith('/responses')).every(row=>!row.fixtureOAuth&&!row.fixtureApiKey),'The selected native provider must actually operate without bearer authentication');
    evidence.cases.push({case:'actual no-auth inference preserves native account and authorization fences'});
    const implicitSettings=(await readFile(configPath,'utf8')).replace('requires_openai_auth = false\n','');
    await writeFile(configPath,implicitSettings);
    await unlink(authPath);
    const anonymous=await create('Reply NATIVE_PROVIDER_CONFIRMED with the actual no-auth project and no saved OpenAI account.');await settle(anonymous.id);
    const last=provider.observations.filter(row=>row.path.endsWith('/responses')).at(-1);assert.equal(last.fixtureOAuth,false);assert.equal(last.fixtureApiKey,false);
    evidence.cases.push({case:'actual no-auth native inference supports an omitted default flag without an OpenAI credential'});
    const currentSettings=await readFile(configPath,'utf8');
    await writeFile(configPath,currentSettings.replace('wire_api = "responses"\n','wire_api = "responses"\nrequires_openai_auth = true\n'));
    const missingID=randomBytes(16).toString('hex');
    const missing=await api('/api/sdk-chats',{creationId:missingID,harness:'codex',provider:'openai',model:'gpt-6.2-sol',effort:'low',projectPath:cwd,prompt:'An authentication-requiring route must not use the no-account identity.'});
    assert.equal(missing.status,422,JSON.stringify(missing));assert.equal((await api(`/api/sdk-chats/${missingID}`)).status,404);
    evidence.cases.push({case:'enabling native authentication refuses missing authority despite a warm accountless bridge',creationId:missingID});
  }
  if(process.env.CHISO_RUNTIME_VERIFY_SERVER_EXIT==='1') {
    const runtimePath=(await readFile(join(fixture,'runtime.path'),'utf8')).trim();
    assert.equal(runtimePath,join(env.TMPDIR || tmpdir(),'chiso-'+profile));
    const pid=Number((await readFile(join(fixture,'server.pid'),'utf8')).trim());
    const owned=await execFile('ps',['eww','-p',String(pid),'-o','command=']);
    assert.ok(owned.stdout.startsWith(binary+' serve ')&&(owned.stdout+' ').includes('XDG_RUNTIME_DIR='+runtimePath+' '));
    process.kill(pid,'SIGTERM');
    await until('Make exited before independent sessiond cleanup',()=>server.exitCode!==null||server.signalCode!==null,35000);
    evidence.makeExitedBeforeCleanup=true;
    evidence.cases.push({case:'owned server and Make exit before detached sessiond cleanup'});
  }
  assert.deepEqual(evidence.browserErrors,[],'Unexpected browser exceptions');
  evidence.result = 'passed'; console.log(JSON.stringify({ result: evidence.result, platform: evidence.platform, nativeVersion, updateVersion, cases: evidence.cases.length, before: baseline.instanceId, after: evidence.adopted.instanceId, nativeId: before.nativeId }));
} catch (error) {
  evidence.error = String(error); console.error(error); process.exitCode = 1;
  const failedID=/native completion ([a-f0-9]{32})/.exec(String(error))?.[1];
  if(failedID) {
    const record=await chat(failedID).catch(()=>null),events=await history(failedID).catch(()=>[]);
    const categories=['auth','unauthorized','forbidden','permission','provider','model','catalog','sandbox','thread','resume','timeout','transport','connection'];
    evidence.failedNative={id:failedID,state:record?.state,nativeId:record?.nativeId,events:events.map(event=>({type:event.type,...(/error|failed|uncertain/.test(event.type)?{kinds:categories.filter(kind=>JSON.stringify(event).toLowerCase().includes(kind))}:{})}))};
  }
  if (page) {
    evidence.failureUi = await page.locator('body').ariaSnapshot().catch(() => 'Snapshot unavailable');
    await page.screenshot({ path: join(artifacts, 'failure.png'), animations: 'disabled' }).catch(() => {});
  }
} finally {
  provider.release();
  await browser?.close().catch(error=>{evidence.browserCleanupError=String(error);process.exitCode=1;});
  if (server) {
    // The process group belongs to this fresh Make target, never an installed
    // service. Detached sessiond is found only by exact binary + runtime scope.
    const runtimePath = (await readFile(join(fixture, 'runtime.path'), 'utf8').catch(() => '')).trim();
    if (runtimePath === join(env.TMPDIR || tmpdir(), 'chiso-' + profile)) {
      const listing = (await execFile('ps', ['-axo', 'pid=,command='])).stdout;
      for (const line of listing.split('\n')) {
        const match = line.trim().match(/^(\d+) (.*)$/); if (!match || !match[2].startsWith(binary + ' sessiond')) continue;
        const pid = Number(match[1]); const detail = await execFile('ps', ['eww', '-p', String(pid), '-o', 'command=']).catch(() => ({ stdout: '' }));
        if ((detail.stdout + ' ').includes('XDG_RUNTIME_DIR=' + runtimePath + ' ')) { try { process.kill(pid,'SIGTERM'); } catch(error) { if(error.code!=='ESRCH')throw error; } (evidence.ownedCleanup ||= []).push({role:'sessiond',pid}); }
      }
      const pid = Number((await readFile(join(fixture, 'server.pid'), 'utf8')).trim());
      const detail = await execFile('ps', ['eww', '-p', String(pid), '-o', 'command=']).catch(() => ({ stdout: '' }));
      if (detail.stdout.startsWith(binary + ' serve ') && (detail.stdout + ' ').includes('XDG_RUNTIME_DIR=' + runtimePath + ' ')) { try { process.kill(pid,'SIGTERM'); } catch(error) { if(error.code!=='ESRCH')throw error; } (evidence.ownedCleanup ||= []).push({role:'server',pid}); }
      await until('owned Make process exit', () => server.exitCode !== null || server.signalCode !== null, 35000).catch(error => { evidence.cleanupError = String(error); process.exitCode = 1; });
      for(const target of evidence.ownedCleanup || []) {
        await until('owned '+target.role+' exit',async()=>{const value=await execFile('ps',['-p',String(target.pid),'-o','stat=']).catch(()=>({stdout:''}));return !value.stdout.trim()||value.stdout.trim().startsWith('Z');},15000).then(()=>{target.exited=true;}).catch(error=>{evidence.cleanupError=String(error);process.exitCode=1;});
      }
    } else { evidence.cleanupError = 'Runtime ownership handshake unavailable'; process.exitCode = 1; }
  }
  await provider.close();
  if(nativeKeyringSetupAttempted) await execFile(executable,['logout'],{env,timeout:10000}).catch(error=>{evidence.keyringCleanupError='Owned native logout failed: '+error.code;process.exitCode=1;});
  if (keyringAccount) await execFile('/usr/bin/security', ['delete-generic-password', '-a', keyringAccount, '-s', 'Codex Auth', ownedKeychain], { env, timeout: 10000 }).catch(error => { if(error.code===44)return; evidence.keyringCleanupError = 'Owned synthetic keychain cleanup failed: ' + error.code; process.exitCode = 1; });
  await writeFile(join(artifacts, 'server.log'), serverLog);
  await writeFile(join(artifacts, 'verification.json'), JSON.stringify(evidence, null, 2));
}
