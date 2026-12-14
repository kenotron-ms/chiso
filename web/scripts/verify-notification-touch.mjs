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
  const observations={surface:'Android Chrome emulator',physicalDevice:false,cases:[],targets:[]};
  const session=await page.context().newCDPSession(page);
  const read=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
  const opened=()=>page.evaluate(()=>window.__notificationTouchOpens.length);
  const seed=async (id,extra={})=>{
    const origin=new URL(page.url()).origin;
    assert.equal(page.context().pages().filter(candidate=>candidate.url().startsWith(origin+'/')).length,1,'Notification touch fixture has competing site tabs');
    await page.evaluate(({key,id,extra})=>{
      localStorage.setItem(key,JSON.stringify({rows:[{id,type:'work.attention',workId:'notification-touch-fixture',severity:'error',title:'Android notification fixture',detail:'Review the recorded outcome.',at:new Date().toISOString(),...extra}],dismissed:[]}));
      window.dispatchEvent(new StorageEvent('storage',{key}));
    },{key,id,extra});
    const row=page.locator(`chiso-notification-host [data-notification-id="${id}"]`);
    await page.locator(`chiso-notification-host [data-notification-id="${id}"][data-state="mounted"]`).waitFor({state:'visible'});
    await row.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await row.evaluate(element=>Promise.all((element.closest('[data-sonner-toaster]') || element).getAnimations({subtree:true}).filter(animation=>animation.effect?.getComputedTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{}))));
    observations.targets.push(await row.evaluate(element=>({id:element.dataset.notificationId,state:element.dataset.state,rect:element.getBoundingClientRect().toJSON(),transform:getComputedStyle(element).transform,dpr:devicePixelRatio,viewport:{scale:visualViewport.scale,offsetTop:visualViewport.offsetTop,height:visualViewport.height}})));
    return row;
  };
  await page.evaluate(()=>{
    window.__notificationSwipeTrace=[];
    const cleanup=[];
    for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture','click']) for(const capture of [true,false]) {
      const record=event=>{
        if(window.__notificationSwipeTrace.length>=256) return;
        const row=event.composedPath().find(node=>node instanceof HTMLElement&&node.hasAttribute('data-sonner-toast'));
        window.__notificationSwipeTrace.push({type,capture,pointerId:event.pointerId,pointerType:event.pointerType,x:event.clientX,y:event.clientY,detail:event.detail,target:event.target?.localName,id:row?.dataset.notificationId,swipe:row?.dataset.swipe,offset:row?.style.getPropertyValue('--swipe-amount-x'),selection:getSelection()?.toString(),at:performance.now()});
      };
      window.addEventListener(type,record,{capture,passive:true});
      cleanup.push(()=>window.removeEventListener(type,record,capture));
    }
    window.__notificationSwipeStop=()=>cleanup.forEach(stop=>stop());
  });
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

    row=await seed('android-notification-old-state',{type:'work.state',workId:'shared-notification-work'});
    await page.evaluate(()=>{
      function find(root){for(const node of root.querySelectorAll('*')){if(node.localName==='chiso-notification-host')return node;if(node.shadowRoot){const found=find(node.shadowRoot);if(found)return found;}}}
      const toast=find(document).shadowRoot.querySelector('sonner-toaster').getToasts().find(toast=>toast.el.dataset.notificationId==='android-notification-old-state');
      const original=toast.dismiss.bind(toast);window.__notificationTouchDismissals=0;
      toast.dismiss=()=>{window.__notificationTouchDismissals++;return original();};
    });
    const oldBounds=await row.boundingBox();
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:oldBounds.x+60,y:oldBounds.y+25,id:1}]});
    await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:oldBounds.x+120,y:oldBounds.y+25,id:1}]});
    await page.evaluate(key=>{
      const stored=JSON.parse(localStorage.getItem(key));stored.rows.push({id:'android-notification-new-state',type:'work.state',workId:'shared-notification-work',severity:'warning',title:'Updated native Work state',at:new Date().toISOString()});
      localStorage.setItem(key,JSON.stringify(stored));window.dispatchEvent(new StorageEvent('storage',{key}));
    },key);
    await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:oldBounds.x+175,y:oldBounds.y+25,id:1}]});
    await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key)).dismissed.includes('android-notification-old-state'),key);
    await page.locator('chiso-notification-host [data-notification-id="android-notification-new-state"]').waitFor({state:'visible'});
    assert.equal(await page.evaluate(()=>window.__notificationTouchDismissals),1);
    assert.equal(await opened(),1);
    observations.cases.push('A newer state for the same Work waits for swipe completion: one durable old dismissal and no primary activation');

    row=await seed('android-newer-occurrence',{revision:1,occurrences:1,attentionVersion:1});
    const occurrenceBounds=await row.boundingBox();
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:occurrenceBounds.x+60,y:occurrenceBounds.y+25,id:1}]});
    await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:occurrenceBounds.x+120,y:occurrenceBounds.y+25,id:1}]});
    await page.evaluate(key=>{const stored=JSON.parse(localStorage.getItem(key));Object.assign(stored.rows[0],{revision:2,occurrences:2,attentionVersion:2,title:'New native failure occurrence',read:false,presented:false});delete stored.rows[0].presenter;localStorage.setItem(key,JSON.stringify(stored));window.dispatchEvent(new StorageEvent('storage',{key}));},key);
    await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:occurrenceBounds.x+175,y:occurrenceBounds.y+25,id:1}]});
    await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await page.waitForFunction(key=>{const stored=JSON.parse(localStorage.getItem(key));return stored.rows.some(row=>row.id==='android-newer-occurrence'&&row.attentionVersion===2&&row.presented&&!row.read)&&!stored.dismissed.includes('android-newer-occurrence');},key);
    await page.getByText('New native failure occurrence',{exact:true}).waitFor({state:'visible'});
    assert.equal(await opened(),1);
    observations.cases.push('Dismissing the displayed occurrence preserves and presents a newer unseen failure under the same receipt ID');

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
    observations.failureState=await page.evaluate(key=>{
      function find(root){for(const node of root.querySelectorAll('*')){if(node.localName==='chiso-notification-host')return node;if(node.shadowRoot){const found=find(node.shadowRoot);if(found)return found;}}}
      const host=find(document),stack=host?.shadowRoot?.querySelector('sonner-toaster');
      return {stored:JSON.parse(localStorage.getItem(key)),windowId:sessionStorage.getItem(key+':window'),opens:window.__notificationTouchOpens,trace:window.__notificationSwipeTrace,selection:getSelection()?.toString(),hasFocus:document.hasFocus(),visibility:document.visibilityState,viewport:{width:innerWidth,height:innerHeight,scale:visualViewport?.scale},host:host?{pumping:host.pumping,restored:host.restored,visible:[...host.visible.keys()],claimed:[...host.claimed],pointers:[...host.pointers],toasts:stack?.getToasts().map(toast=>({id:toast.id,connected:toast.el.isConnected,data:{...toast.el.dataset}}))}:null};
    },key).catch(failure=>({error:String(failure)}));
    await screenshot('notification-touch-failure').catch(()=>{});
    error.notificationTouchEvidence=observations;
    throw error;
  } finally {
    await session.detach().catch(()=>{});
    await page.evaluate(({key,previous,flag})=>{
      window.__notificationSwipeStop?.();delete window.__notificationSwipeStop;
      sessionStorage.removeItem(flag);
      if(previous===null)localStorage.removeItem(key);else localStorage.setItem(key,previous);
      window.dispatchEvent(new StorageEvent('storage',{key}));
    },{key,previous,flag}).catch(()=>{});
  }
}
