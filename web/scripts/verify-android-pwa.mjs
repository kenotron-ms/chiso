import {execFileSync, spawnSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {verifyNotificationTouch} from './verify-notification-touch.mjs';

const work=process.env.CHISO_ANDROID_PWA_WORK;
const serial=process.env.CHISO_ANDROID_PWA_SERIAL;
if(process.env.GITHUB_ACTIONS!=='true'||serial!=='emulator-5582'||!work?.startsWith(process.env.RUNNER_TEMP+'/'))throw Error('BLOCKED-Android-PWA-boundary');
const adbPath=join(process.env.ANDROID_HOME,'platform-tools/adb');
const origin='http://127.0.0.1:8340',chat='22000000000000000000000000000021';
const note='Android Chrome PWA recovery notes come from the live server.';
let draft='ANDROID_CHROME_PWA_DRAFT_KEPT';
const result={scenario:'installed Android Chrome PWA, transient transport loss and online cold draft recovery',status:'checking',actions:[]};
let browser,debugPort,uiSequence=0,phase='setup',hostStopped=false,chromePromosDismissed=0;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const adb=(...args)=>execFileSync(adbPath,['-s',serial,...args],{encoding:'utf8',timeout:30000,maxBuffer:16*1024*1024}).trim();
const command=(...args)=>execFileSync(args[0],args.slice(1),{encoding:'utf8',timeout:45000}).trim();
async function save(){await writeFile(join(work,'pwa-result.json'),JSON.stringify(result,null,2)+'\n');}
async function screenshot(name){await writeFile(join(work,name+'.png'),execFileSync(adbPath,['-s',serial,'exec-out','screencap','-p'],{timeout:20000,maxBuffer:16*1024*1024}));}
async function tree(){
  const path='/sdcard/chiso-pwa-ui-'+(++uiSequence)+'.xml';
  adb('shell','uiautomator','dump',path);
  const xml=adb('shell','cat',path);
  await writeFile(join(work,'last-ui.xml'),xml);
  await writeFile(join(work,'ui-'+uiSequence+'.xml'),xml);
  return [...xml.matchAll(/<node\b([^>]+)>/g)].map(match=>Object.fromEntries(
    [...match[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(([,key,value])=>[key,value.replaceAll('&amp;','&').replaceAll('&quot;','"').replaceAll('&apos;',"'")])));
}
async function tap(labels,timeout=30000){
  const until=Date.now()+timeout;
  do{
    let nodes=[];
    try{nodes=await tree();}catch(error){await writeFile(join(work,'last-ui-error.txt'),String(error));}
    const matches=labels.flatMap(label=>nodes.filter(node=>node.enabled==='true'&&[node.text,node['content-desc']].includes(label)))
      .sort((a,b)=>Number(b.clickable==='true')-Number(a.clickable==='true')||Number(b.class?.includes('Button'))-Number(a.class?.includes('Button')));
    const promo=nodes.some(node=>node.package==='com.android.chrome'&&[
      'Chrome notifications make things easier','Make Chrome your default browser'
    ].includes(node.text));
    if(!matches.length&&promo&&chromePromosDismissed<4){
      const decline=nodes.find(node=>node.package==='com.android.chrome'&&node.enabled==='true'&&node.clickable==='true'&&['No thanks','Not now'].includes(node.text));
      const bounds=decline?.bounds?.match(/\d+/g)?.map(Number);
      if(bounds?.length===4){
        result.actions.push({phase,kind:'dismiss Chrome setup promo',selected:decline,uiSequence});await save();
        adb('shell','input','tap',String(Math.round((bounds[0]+bounds[2])/2)),String(Math.round((bounds[1]+bounds[3])/2)));
        chromePromosDismissed++;await sleep(1000);continue;
      }
    }
    for(const node of matches){
      const bounds=node.bounds?.match(/\d+/g)?.map(Number);
      if(bounds?.length!==4||bounds[2]<=bounds[0]||bounds[3]<=bounds[1])continue;
      result.actions.push({phase,labels,selected:node,uiSequence});await save();
      adb('shell','input','tap',String(Math.round((bounds[0]+bounds[2])/2)),String(Math.round((bounds[1]+bounds[3])/2)));
      return true;
    }
    await sleep(700);
  }while(Date.now()<until);
  return false;
}
async function waitFor(fn,label,timeout=45000){
  const until=Date.now()+timeout;
  do{try{const value=await fn();if(value)return value;}catch{/* Inspect the actual current state again. */}await sleep(500);}while(Date.now()<until);
  throw Error('FAIL-Android-PWA-'+label);
}
async function connect(){
  await waitFor(async()=>{const r=await fetch(`http://127.0.0.1:${debugPort}/json/version`,{signal:AbortSignal.timeout(2000)});return r.ok;},'Chrome-debugger',60000);
  return chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
}
function packages(){return adb('shell','pm','list','packages').split(/\s+/).map(x=>x.replace(/^package:/,'')).filter(x=>/^org\.chromium\.webapk\.[\w.]+$/.test(x));}
async function findPage(standalone=false){
  return waitFor(async()=>{
    for(const context of browser.contexts())for(const page of context.pages()){
      if(!page.url().startsWith(origin))continue;
      if(!standalone||await page.evaluate(()=>matchMedia('(display-mode: standalone)').matches))return page;
    }
  },standalone?'standalone-target':'site-target',60000);
}
async function goChat(page){
  await page.evaluate(id=>document.querySelector('chiso-app')._selectMainSurface(id,'replace'),chat);
  await page.getByText(note,{exact:true}).waitFor({timeout:60000});
}
async function launchPwa(installed){
  if(installed.length){
    adb('shell','am','start','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-p',installed[0]);
  }else{
    adb('shell','input','keyevent','3');
    assert(await tap(['Chiso'],45000),'FAIL-Android-PWA-launcher-entry');
  }
}
async function verifySettingsBack(page,context){
  const settings=page.locator('chiso-settings-surface');
  const heading=()=>settings.locator('.header h2').textContent();
  const original=page.url();
  result.settingsBack??=[];
  const observed={context,nativeKey:'KEYCODE_BACK',status:'checking'};
  result.settingsBack.push(observed);
  await save();
  await page.getByRole('button',{name:'Open navigation',exact:true}).click();
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await waitFor(async()=>await heading()==='Settings','Settings-root-'+context);
  assert.equal(await page.locator('chiso-ui-dialog.settings-dialog').evaluate(dialog=>dialog.historyNavigation),true);
  assert.equal(await page.getByRole('dialog',{name:'Settings',exact:true}).evaluate(dialog=>dialog.matches(':modal')),true);
  await settings.getByRole('button',{name:'Voice',exact:true}).click();
  await waitFor(async()=>await heading()==='Voice','Settings-detail-'+context);
  await screenshot('settings-'+context+'-detail');
  adb('shell','input','keyevent','4');
  await waitFor(async()=>await heading()==='Settings'&&await settings.isVisible()&&await page.evaluate(()=>history.state?.chisoSettings?.depth===1),'Settings-native-Back-to-list-'+context);
  observed.detailToList=true;await save();
  await screenshot('settings-'+context+'-list-after-native-back');
  adb('shell','input','keyevent','4');
  await waitFor(async()=>await settings.count()===0&&page.url()===original,'Settings-native-Back-to-chat-'+context);
  assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).inputValue(),draft);
  observed.listToChat=true;observed.draftPreserved=true;await save();
  await page.getByRole('button',{name:'Open navigation',exact:true}).click();
  await page.getByRole('button',{name:/^New chat$/i}).click();
  const newChat=page.locator('chiso-new-chat');await newChat.waitFor({state:'visible'});
  const newChatOrigin=page.url();
  const entry=await waitFor(async()=>{
    if(await page.getByRole('button',{name:'Open agent settings',exact:true}).isVisible())return 'empty';
    if(await page.getByLabel(/^Agent:/).isVisible())return 'picker';
  },'Settings-direct-AI-entry-'+context,60000);
  if(entry==='empty')await page.getByRole('button',{name:'Open agent settings',exact:true}).click();
  else{
    await page.getByLabel(/^Agent:/).click();
    await page.getByRole('button',{name:'Add or manage agents…',exact:true}).click();
  }
  await waitFor(async()=>await heading()==='AI','Settings-direct-AI-'+context);
  adb('shell','input','keyevent','4');
  await waitFor(async()=>await heading()==='Settings'&&await settings.isVisible()&&await page.evaluate(()=>history.state?.chisoSettings?.depth===1),'Settings-direct-AI-native-Back-'+context);
  observed.directAIToList=true;await save();
  adb('shell','input','keyevent','4');
  await waitFor(async()=>await settings.count()===0&&page.url()===newChatOrigin&&await newChat.isVisible(),'Settings-AI-Back-origin-'+context);
  observed.aiRootToNewChat=true;observed.newChatState=entry;await save();
  await goChat(page);
  assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).inputValue(),draft);
  observed.status='PASS';observed.standalone=await page.evaluate(()=>matchMedia('(display-mode: standalone)').matches);
  await save();
}

try{
  assert([adb('shell','getprop','ro.kernel.qemu'),adb('shell','getprop','ro.boot.qemu')].includes('1'));
  adb('shell','settings','put','system','screen_off_timeout','1800000');
  adb('shell','am','set-debug-app','--persistent','com.android.chrome');
  adb('shell','echo "chrome --disable-fre --no-first-run" > /data/local/tmp/chrome-command-line');
  adb('shell','am','start','-a','android.intent.action.VIEW','-d',origin+'/','-p','com.android.chrome');
  debugPort=adb('forward','tcp:0','localabstract:chrome_devtools_remote');
  // On images that ignore test first-run flags, use Chrome's ordinary setup UI.
  for(let attempt=0;attempt<8;attempt++){
    try{if((await fetch(`http://127.0.0.1:${debugPort}/json/list`,{signal:AbortSignal.timeout(2000)})).ok)break;}catch{}
    await tap(['Use without an account','Continue without an account','Accept & continue','No thanks','Not now','Got it'],1500);
  }
  browser=await connect();
  const version=await(await fetch(`http://127.0.0.1:${debugPort}/json/version`,{signal:AbortSignal.timeout(2000)})).json();
  result.chrome={browser:version.Browser,userAgent:version['User-Agent'],package:version['Android-Package']};
  let page=await findPage();page.setDefaultTimeout(60000);
  phase='real-sessiond';console.log('PHASE',phase);
  const terminal=page.getByRole('button',{name:'Terminal',exact:true});
  if(!await terminal.isVisible())await page.getByRole('button',{name:/Open navigation|Show sidebar|Open sidebar/}).first().click();
  await terminal.click();
  await page.waitForFunction(()=>document.querySelector('chiso-app')._terminalAttached);
  const newPane=page.getByRole('button',{name:'New pane',exact:true});
  if(await newPane.isVisible())await newPane.click();
  const input=page.getByRole('textbox',{name:'Terminal input',exact:true}).filter({visible:true}).last();
  await input.pressSequentially("printf 'PWA220_OK\\n'");await input.press('Enter');
  const pane=await page.evaluate(()=>document.querySelector('chiso-app').shadowRoot.querySelector('chiso-dock').panes.at(-1).paneId);
  await page.waitForFunction(id=>window.__chiso.snapshot(id).rowText.some(line=>line.trim()==='PWA220_OK'),pane);
  result.realSessiond={pane,marker:'PWA220_OK'};
  await goChat(page);
  await page.getByRole('textbox',{name:'Message',exact:true}).fill(draft);
  await page.waitForTimeout(1000);
  await page.getByRole('textbox',{name:'Message',exact:true}).evaluate(element=>element.blur());
  await page.evaluate(()=>navigator.serviceWorker.ready);
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  result.warm={authenticatedNamespace:await page.locator('meta[name=chiso-account-scope]').getAttribute('content'),draft:await page.getByRole('textbox',{name:'Message',exact:true}).inputValue()};
  assert(/^[a-f0-9]{64}$/.test(result.warm.authenticatedNamespace||'')&&result.warm.draft===draft);
  phase='notification-native-touch';console.log('PHASE',phase);
  const sitePages=browser.contexts().flatMap(context=>context.pages()).filter(candidate=>candidate.url().startsWith(origin+'/'));
  result.notificationFixture={sitePagesBefore:sitePages.length,closedDuplicateSiteTabs:0};
  for(const candidate of sitePages) if(candidate!==page) {
    await candidate.close();result.notificationFixture.closedDuplicateSiteTabs++;
  }
  await page.bringToFront();
  await page.waitForFunction(()=>document.visibilityState==='visible'&&document.hasFocus());
  result.notifications=await verifyNotificationTouch(page,{
    nativeTap:labels=>tap(labels),screenshot,
    nativeSwipe:async label=>{
      const node=(await tree()).find(node=>node.enabled==='true'&&[node.text,node['content-desc']].includes(label));
      const bounds=node?.bounds?.match(/\d+/g)?.map(Number);
      assert(bounds?.length===4,'Native Android swipe target unavailable');
      const [left,top,right,bottom]=bounds;
      const y=Math.round((top+bottom)/2),start=Math.round(left+(right-left)*.2),end=Math.round(left+(right-left)*.75);
      adb('shell','input','swipe',String(start),String(y),String(end),String(y),'180');
      return {source:'adb shell input swipe',bounds,start,end,y,durationMs:180};
    },
  });
  assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).inputValue(),draft);
  await save();
  if(process.env.CHISO_ANDROID_NOTIFICATION_ONLY==='1'){
    result.scenario='Android Chrome native notification touch';
    result.status='PASS';await screenshot('notification-touch-complete');await save();
    console.log('ANDROID_NOTIFICATION_TOUCH_PASS',JSON.stringify(result));
  }else{
  phase='settings-back-browser';console.log('PHASE',phase);await verifySettingsBack(page,'browser');
  phase='install-from-Chrome';console.log('PHASE',phase);await screenshot('chrome-before-install');
  const before=packages();
  assert(await tap(['More options','Customize and control Google Chrome']), 'FAIL-Android-PWA-Chrome-menu');
  await screenshot('chrome-open-menu');
  assert(await tap(['Install app','Add to Home screen','Add to home screen']), 'FAIL-Android-PWA-install-menu');
  await sleep(1200);
  await screenshot('chrome-install-dialog');
  await tree();
  assert(await tap(['Install','Add','Create shortcut']), 'FAIL-Android-PWA-install-confirmation');
  await sleep(1200);await screenshot('chrome-after-install-confirmation');
  await writeFile(join(work,'install-logcat.txt'),adb('logcat','-d'));
  await tap(['Add automatically','Add to Home screen'],3000);
  // Wait for the durable package or actual launcher entry; never repeat Install.
  let installed=[];
  for(let attempt=0;attempt<60;attempt++){
    installed=packages().filter(name=>!before.includes(name));
    if(installed.length)break;
    await sleep(2000);
  }
  result.install={packages:installed};
  await writeFile(join(work,'install-shortcuts.txt'),adb('shell','dumpsys','shortcut'));
  const installLog=adb('logcat','-d');
  await writeFile(join(work,'post-install-logcat.txt'),installLog);
  // A legacy launcher shortcut may still have been created. Observe that
  // authorized alternative before treating a WebAPK account refusal as final.
  const warmStarted=Date.now();
  try{await launchPwa(installed);page=await findPage(true);}catch(error){
    if(!installed.length&&installLog.includes('WebAPK service unknown_account')){
      throw Error('BLOCKED-Android-PWA-GooglePlay-account: WebAPK account refused and launcher-entry recovery failed; no installation was replayed. '+String(error));
    }
    throw error;
  }
  page.setDefaultTimeout(60000);
  await page.getByText(note,{exact:true}).waitFor();
  assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).inputValue(),draft);
  result.warm.standalone=true;result.warm.observedRestoreMs=Date.now()-warmStarted;
  await screenshot('installed-pwa-online');await save();
  phase='settings-back-standalone';console.log('PHASE',phase);await verifySettingsBack(page,'standalone');
  phase='warm-transport-recovery';console.log('PHASE',phase);
  const mutations=[];page.on('request',request=>{if(request.url().startsWith(origin)&&!['GET','HEAD'].includes(request.method()))mutations.push(request.method()+' '+request.url());});
  command('systemctl','--user','stop','chiso.service');hostStopped=true;
  await assert.rejects(fetch(origin+'/api/health',{signal:AbortSignal.timeout(3000)}));
  command('systemctl','--user','is-active','--quiet','chiso-sessiond.service');
  adb('shell','cmd','connectivity','airplane-mode','enable');
  draft+='_TRANSIENT_EDIT';
  await page.getByRole('textbox',{name:'Message',exact:true}).fill(draft);
  await page.waitForTimeout(1000);
  assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).inputValue(),draft);
  command('systemctl','--user','start','chiso.service');hostStopped=false;
  adb('shell','cmd','connectivity','airplane-mode','disable');
  await waitFor(async()=>{const response=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(2000)});return response.ok;},'backend-recovery');
  await page.evaluate(()=>{window.dispatchEvent(new Event('online'));window.dispatchEvent(new Event('focus'));});
  await page.waitForTimeout(6000);
  assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).inputValue(),draft);
  assert.equal(mutations.length,0,'Transport recovery executed an action without an explicit Send');
  const history=await page.evaluate(async id=>(await(await fetch('/api/sdk-chats/'+id+'/history?view=messages')).json()).events,chat);
  assert.equal(history.filter(event=>event.type==='input.accepted').length,1);
  result.actionRecovery={automaticMutations:0,displayFixtureAcceptedInputs:1,newerDraftPreserved:true};

  phase='full-close-online';console.log('PHASE',phase);
  const closedPid=adb('shell','pidof','com.android.chrome');
  await browser.close();browser=undefined;
  for(const name of installed)adb('shell','am','force-stop',name);
  adb('shell','am','force-stop','com.android.chrome');
  const remaining=spawnSync(adbPath,['-s',serial,'shell','pidof','com.android.chrome'],{encoding:'utf8',timeout:10000});
  assert(!remaining.error&&[0,1].includes(remaining.status),'Unable to observe Chrome process closure');
  assert.equal(remaining.status,1,'Chrome still running after full close');
  assert.equal(remaining.stdout.trim(),'','Chrome still running after full close');
  assert((await fetch(origin+'/api/health')).ok,'Online cold launch requires the live backend');
  const coldStarted=Date.now();await launchPwa(installed);browser=await connect();page=await findPage(true);page.setDefaultTimeout(60000);
  await page.getByText(note,{exact:true}).waitFor();
  assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).inputValue(),draft);
  const shellCaches=await page.evaluate(async()=>(await caches.keys()).filter(name=>name.startsWith('chiso-shell:/:')||name==='chiso-shell-state:/'));
  assert.equal(shellCaches.length,0,'Retired offline shell caches remain');
  result.cold={fullProcessClose:true,closedPid,backendAvailable:true,realSessiondAlive:true,standalone:true,
    retiredShellCaches:0,observedRestoreMs:Date.now()-coldStarted};
  await screenshot('installed-pwa-cold-online');
  result.status='PASS';await screenshot('installed-pwa-reconnected');await save();
  console.log('ANDROID_CHROME_PWA_PASS',JSON.stringify(result));
  }
}catch(error){
  if(error.notificationTouchEvidence)result.notifications=error.notificationTouchEvidence;
  result.status=String(error).includes('BLOCKED-')?'BLOCKED':'FAIL';result.phase=phase;result.error=String(error);
  await screenshot('FAIL-Android-PWA').catch(()=>{});
  await tree().catch(()=>{});
  if(browser){
    const pages=[];
    for(const context of browser.contexts())for(const page of context.pages()){
      if(!page.url().startsWith(origin))continue;
      try{
        const session=await context.newCDPSession(page);
        const manifest=await session.send('Page.getAppManifest');
        const installability=await session.send('Page.getInstallabilityErrors').catch(cause=>({error:String(cause)}));
        pages.push({url:page.url(),manifest,installability,state:await page.evaluate(()=>({
          secureContext:isSecureContext,online:navigator.onLine,controlled:!!navigator.serviceWorker?.controller,
          standalone:matchMedia('(display-mode: standalone)').matches
        }))});
        await session.detach();
      }catch(cause){pages.push({url:page.url(),error:String(cause)});}
    }
    await writeFile(join(work,'failure-browser-state.json'),JSON.stringify(pages,null,2));
  }
  try{await writeFile(join(work,'chrome-logcat.txt'),adb('logcat','-d','-t','1000'));}catch{}
  await save();console.error(JSON.stringify(result));process.exitCode=1;
}finally{
  await browser?.close().catch(()=>{});
  if(hostStopped)try{command('systemctl','--user','start','chiso.service');}catch{}
  if(debugPort)try{adb('forward','--remove','tcp:'+debugPort);}catch{}
}
