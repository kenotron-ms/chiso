// Bounded native-Mac exception: temporary Chrome profile, never a human profile.
import {chromium} from 'playwright';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
if(process.platform!=='darwin')throw Error('Use the shared verification browser on Linux');
const {cases,output}=JSON.parse(await readFile(process.argv[2],'utf8'));
await mkdir(output,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--autoplay-policy=no-user-gesture-required']});
const results=[];
try{
 for(const item of cases){
  const context=await browser.newContext({viewport:{width:1280,height:item.kind==='direct'?820:720},deviceScaleFactor:item.dpr||1,
   ...(item.kind==='kasm'?{extraHTTPHeaders:{Authorization:'Basic '+Buffer.from('viewer:'+item.password).toString('base64')}}:{})});
  const p=await context.newPage();p.setDefaultTimeout(20000);
  await p.addInitScript(()=>{
   const Native=RTCPeerConnection;window.spikePeers=[];
   window.RTCPeerConnection=class extends Native{constructor(...args){super(...args);spikePeers.push(this)}};
   window.spikeDecoded=0;
   if(window.VideoDecoder){
    const D=VideoDecoder;
    window.VideoDecoder=class extends D{
     constructor(init){super({...init,output:frame=>{spikeDecoded++;Reflect.apply(init.output,undefined,[frame])}})}
    };
   }
  });
  try{
   if(item.kind==='direct'){
    await p.goto(item.url+'#key='+encodeURIComponent(item.password));
    await p.waitForFunction(()=>window.liveSpike?.stats().connection==='connected');
    await p.getByRole('button',{name:'Take control',exact:true}).click();
    await p.waitForFunction(scale=>window.liveSpike.stats().width===1280*scale,item.dpr||1);
    await p.getByRole('button',{name:'Reset demo',exact:true}).click();
   }else if(item.kind==='wolf'){
    const base=item.url.replace(/\/$/,'');
    await p.goto(base);
    assert.equal(await p.evaluate(async password=>(await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'viewer',password})})).status,item.password),200);
    const hosts=await p.evaluate(async()=>JSON.parse((await(await fetch('/api/hosts')).text()).split('\n')[0]).hosts);
    const host=hosts[0].host_id,apps=await p.evaluate(async id=>(await fetch('/api/apps?host_id='+id)).json(),host);
    await p.evaluate(({transport,width,height})=>localStorage.setItem('mlSettings',JSON.stringify({fps:60,videoSize:'custom',videoSizeCustom:{width,height},bitrate:10000,videoCodec:'h264',mouseMode:'follow',dataTransport:transport,forceVideoElementRenderer:transport==='webrtc'})),{transport:item.transport||'webrtc',width:item.width||1280,height:item.height||720});
    await p.goto(base+'/stream.html?hostId='+host+'&appId='+apps.apps[0].app_id);
    await p.waitForFunction(()=>[...document.querySelectorAll('video')].some(v=>v.videoWidth>0)||[...document.querySelectorAll('canvas')].some(c=>c.getClientRects().length&&c.width>=1280));
   }else{
    await p.goto(item.url);
    await p.evaluate(async()=>{const{R}=await import('/assets/ui-DKMQOe2K.js');const fn=R.prototype._handleDataRect;R.prototype._handleDataRect=function(...a){window.spikeRFB=this;return fn.apply(this,a)}});
    await p.waitForFunction(()=>window.spikeRFB);
   }
   await p.bringToFront();await p.waitForTimeout(2500);
   const nativeVideo=item.kind!=='kasm'&&await p.evaluate(()=>[...document.querySelectorAll('video')].some(v=>v.videoWidth>0&&v.getClientRects().length));
   if(nativeVideo)await p.evaluate(()=>new Promise(resolve=>{window.spikePresented=0;let first=true;const v=[...document.querySelectorAll('video')].find(v=>v.videoWidth>0&&v.getClientRects().length);function frame(_now,metadata){spikePresented=metadata.presentedFrames;if(first){first=false;resolve()}v.requestVideoFrameCallback(frame)}v.requestVideoFrameCallback(frame)}));
   else if(item.kind==='kasm')await p.evaluate(()=>{window.spikePresented=0;const d=spikeRFB._display,flip=d.flip;d.flip=function(...a){spikePresented++;return flip.apply(this,a)}});
   const sample=()=>p.evaluate(async kind=>{
    if(kind==='kasm')return{at:performance.now(),presented:window.spikePresented,reportedFPS:spikeRFB._display._fps,requestedFPS:spikeRFB.frameRate,width:spikeRFB._display._fbWidth,height:spikeRFB._display._fbHeight};
    const v=[...document.querySelectorAll('video')].find(v=>v.videoWidth>0&&v.getClientRects().length);if(!v){const c=[...document.querySelectorAll('canvas')].find(c=>c.getClientRects().length&&c.width>=1280);return{at:performance.now(),decoded:window.spikeDecoded,width:c?.width,height:c?.height}};
    const q=v.getVideoPlaybackQuality(),stats=spikePeers.length?[...(await spikePeers[0].getStats()).values()]:[],r=stats.find(x=>x.type==='inbound-rtp'&&x.kind==='video'),t=stats.find(x=>x.type==='transport'&&x.selectedCandidatePairId),pair=stats.find(x=>x.id===t?.selectedCandidatePairId);
    return{at:performance.now(),presented:window.spikePresented,decoded:r?.framesDecoded||window.spikeDecoded||q.totalVideoFrames,dropped:q.droppedVideoFrames,width:v.videoWidth,height:v.videoHeight,rtpFPS:r?.framesPerSecond,rtcRTT:pair?.currentRoundTripTime};
   },item.kind);
   const a=await sample();await p.waitForTimeout(8000);const b=await sample();
   const result={name:item.name,browser:browser.version(),width:b.width,height:b.height,requestedFPS:b.requestedFPS,presentedFPS:(b.presented-a.presented)/((b.at-a.at)/1000),decodedFPS:(b.decoded-a.decoded)/((b.at-a.at)/1000),dropped:b.dropped-a.dropped,rtpFPS:b.rtpFPS,rtcRTT:b.rtcRTT};
   {
    const surface=p.locator(nativeVideo?'video:visible':'canvas:visible').first(),box=await surface.boundingBox();
    const pixel=()=>p.evaluate(({video})=>{const s=video?[...document.querySelectorAll('video')].find(v=>v.videoWidth>0&&v.getClientRects().length):[...document.querySelectorAll('canvas')].find(c=>c.getClientRects().length&&c.width>=1280),w=video?s.videoWidth:s.width,h=video?s.videoHeight:s.height,c=document.createElement('canvas');c.width=c.height=1;const x=c.getContext('2d');x.drawImage(s,w-90/1280*w,55/720*h,1,1,0,0,1,1);return [...x.getImageData(0,0,1,1).data]},{video:nativeVideo});
    const x=box.x+1190/1280*box.width,y=box.y+55/720*box.height;await p.mouse.move(x,y);await p.waitForTimeout(150);result.latencyMs=[];
    for(let i=0;i<3;i++){const old=await pixel(),at=Date.now();await p.mouse.click(x,y,{delay:20});let changed=false;while(Date.now()-at<5000){if(Math.abs((await pixel())[0]-old[0])>80){changed=true;break}await p.waitForTimeout(5)}assert.ok(changed,'visible response');result.latencyMs.push(Date.now()-at);await p.waitForTimeout(100)}
   }
   if(item.testKeyboard){
    const box=await p.locator(nativeVideo?'video:visible':'canvas:visible').first().boundingBox();
    await p.mouse.move(box.x+630/1280*box.width,box.y+290/720*box.height);await p.waitForTimeout(150);
    await p.mouse.click(box.x+630/1280*box.width,box.y+290/720*box.height,{delay:20});
    await p.keyboard.down('Control');await p.waitForTimeout(30);await p.keyboard.press('a',{delay:30});await p.keyboard.up('Control');
    await p.keyboard.type('native mac shortcut',{delay:40});await p.waitForTimeout(200);
    await p.keyboard.down('Meta');await p.waitForTimeout(30);await p.keyboard.press('a',{delay:30});await p.keyboard.up('Meta');await p.waitForTimeout(300);
    result.macSelectAllBluePixels=await p.evaluate(video=>{
     const s=video?[...document.querySelectorAll('video')].find(v=>v.videoWidth>0&&v.getClientRects().length):[...document.querySelectorAll('canvas')].find(c=>c.getClientRects().length&&c.width>=1280);
     const w=video?s.videoWidth:s.width,h=video?s.videoHeight:s.height,c=document.createElement('canvas');c.width=210;c.height=25;
     const x=c.getContext('2d');x.drawImage(s,290/1280*w,255/720*h,210/1280*w,25/720*h,0,0,210,25);
     const data=x.getImageData(0,0,210,25).data;let blue=0;for(let i=0;i<data.length;i+=4)if(data[i+2]>data[i]*1.3+40&&data[i+2]>data[i+1]*1.05)blue++;return blue;
    },nativeVideo);
   }
   await p.screenshot({path:output+'/'+item.name+'.png'});results.push(result);console.log(JSON.stringify(result));
  }catch(e){results.push({name:item.name,error:e.message});await p.screenshot({path:output+'/'+item.name+'-failure.png'}).catch(()=>{});console.log(item.name,e.message)}
  finally{await context.close()}
 }
}finally{await browser.close();await writeFile(output+'/results.json',JSON.stringify(results,null,2))}
if(results.some(x=>x.error))process.exitCode=1;
