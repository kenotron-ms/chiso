import assert from 'node:assert/strict';

/** Integration verification on the caller's disposable Android/sessiond fixture. */
export async function verifyNotificationTouch(page,{nativeTap,nativeSwipe,screenshot}) {
  const flag='chiso-notification-touch-verification';
  await page.evaluate(flag=>sessionStorage.setItem(flag,'1'),flag);
  await page.addInitScript(flag=>{
    window.__notificationTouchOpens=[];
    window.addEventListener('chiso-notification-open',event=>{
      if(sessionStorage.getItem(flag)!=='1')return;
      window.__notificationTouchOpens.push(event.detail.id);
      event.stopImmediatePropagation();
    },true);
  },flag);
  await page.reload();
  await page.locator('chiso-notification-host sonner-toaster').waitFor({state:'attached'});
  const key=await page.evaluate(()=>`chiso.browser.data:/:${document.querySelector('meta[name="chiso-account-scope"]').content}:muxterm:notifications:v2`);
  const previous=await page.evaluate(key=>localStorage.getItem(key),key);
  const observations={surface:'Android Chrome emulator',physicalDevice:false,cases:[]};
  const session=await page.context().newCDPSession(page);
  const read=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
  const opened=()=>page.evaluate(()=>window.__notificationTouchOpens.length);
  const seed=async id=>{
    await page.evaluate(({key,id})=>{
      localStorage.setItem(key,JSON.stringify({rows:[{id,type:'work.attention',workId:'notification-touch-fixture',severity:'error',title:'Android notification fixture',detail:'Review the recorded outcome.',at:new Date().toISOString()}],dismissed:[]}));
      window.dispatchEvent(new StorageEvent('storage',{key}));
    },{key,id});
    const row=page.locator(`chiso-notification-host [data-notification-id="${id}"]`);
    await row.waitFor({state:'visible'});await page.waitForTimeout(500);
    return row;
  };
  try {
    let row=await seed('android-notification-primary');
    assert(await nativeTap(['View work: Android notification fixture']),'Native Android primary target unavailable');
    await page.waitForFunction(()=>window.__notificationTouchOpens.length===1);
    assert.equal((await read()).rows[0].read,true);
    assert.deepEqual((await read()).dismissed,[]);
    observations.cases.push('OS touch activates the card body once and retains read history');

    row=await seed('android-notification-close');
    const close=await row.getByRole('button',{name:'Dismiss notification',exact:true}).boundingBox();
    const body=await row.locator('.notification-body').boundingBox();
    assert(close.width>=44&&close.height>=44&&close.x>=body.x+body.width-1);
    assert(await nativeTap(['Dismiss notification']),'Native Android dismiss target unavailable');
    await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key)).dismissed.includes('android-notification-close'),key);
    assert.equal(await opened(),1);
    observations.cases.push('OS touch on separate right44px close dismisses without primary activation');

    row=await seed('android-notification-swipe');
    observations.nativeSwipe=await nativeSwipe('View work: Android notification fixture');
    await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key)).dismissed.includes('android-notification-swipe'),key);
    assert.equal(await opened(),1);
    observations.cases.push('OS touch swipe dismisses without primary activation');

    row=await seed('android-notification-cancel');
    const bounds=await row.boundingBox();
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:bounds.x+60,y:bounds.y+25,id:1}]});
    await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:bounds.x+85,y:bounds.y+25,id:1}]});
    await session.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
    await page.waitForTimeout(450);
    assert.equal(await row.getAttribute('data-swipe'),'idle');
    assert.equal(await row.evaluate(element=>element.style.getPropertyValue('--swipe-amount-x')),'0px');
    assert.equal(await opened(),1);
    observations.cases.push('Browser touch cancellation snaps back without primary activation');

    await screenshot('notification-touch-card');
    const before=await page.evaluate(()=>visualViewport.scale);
    await session.send('Input.synthesizePinchGesture',{x:bounds.x+bounds.width/2,y:bounds.y+35,scaleFactor:1.3,relativeSpeed:200,gestureSourceType:'touch'});
    await page.waitForTimeout(400);
    const after=await page.evaluate(()=>visualViewport.scale);
    observations.pinch={before,after};
    assert(after>before,'Actual Android browser pinch did not increase viewport scale');
    assert.equal(await opened(),1);
    await screenshot('notification-touch-pinch');
    await session.send('Emulation.setPageScaleFactor',{pageScaleFactor:before});
    observations.cases.push('Android browser touch pinch zooms over the card without activating it');
    observations.status='PASS';
    return observations;
  } catch(error) {
    observations.status='FAIL';observations.error=String(error);
    await screenshot('notification-touch-failure').catch(()=>{});
    error.notificationTouchEvidence=observations;
    throw error;
  } finally {
    await session.detach().catch(()=>{});
    await page.evaluate(({key,previous,flag})=>{
      sessionStorage.removeItem(flag);
      if(previous===null)localStorage.removeItem(key);else localStorage.setItem(key,previous);
      window.dispatchEvent(new StorageEvent('storage',{key}));
    },{key,previous,flag}).catch(()=>{});
  }
}
