// Real decoded/presented FPS and input-to-visible latency, never a requested-rate label.
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {withSharedContext} from '../../web/scripts/browser/client.mjs';
const base=process.env.PROTOTYPE_URL||'http://127.0.0.1:18320/';
const key=(await readFile(process.env.PROTOTYPE_PASSWORD_FILE,'utf8')).trim();
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const results=[];
for(const dpr of [1,2])await withSharedContext({owner:'fps-'+dpr,contextOptions:{viewport:{width:1280,height:820},deviceScaleFactor:dpr}},async({context,artifactDir})=>{
 const p=await context.newPage();await p.addInitScript(()=>{const Native=RTCPeerConnection;window.__peers=[];window.RTCPeerConnection=class extends Native{constructor(...args){super(...args);__peers.push(this);}};});
 const until=async(label,fn,timeout=30000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await fn())return;await wait(50);}throw Error('Timed out '+label);};
 const inspect=async()=>{const r=await p.request.get(new URL('inspect',base).href);if(!r.ok())return null;return JSON.parse((await r.json()).result.value);};
 try{
  await p.goto(base+'#key='+encodeURIComponent(key));await until('connected',()=>p.evaluate(()=>window.liveSpike?.stats().connection==='connected'));
  await p.getByRole('button',{name:'Take control',exact:true}).click();await until('decoded dimensions',()=>p.evaluate(s=>{const v=window.liveSpike.stats();return v.width===1280*s&&v.height===720*s;},dpr));
  const old=(await inspect()).id;await p.getByRole('button',{name:'Reset demo'}).click();await until('new document',async()=>{const s=await inspect();return s&&s.id!==old;});
  await p.evaluate(()=>{const v=document.querySelector('video');window.presented=0;function frame(_now,metadata){window.presented=metadata.presentedFrames;v.requestVideoFrameCallback(frame);}v.requestVideoFrameCallback(frame);});
  await wait(4000);
  const sample=()=>p.evaluate(async()=>{const v=document.querySelector('video'),q=v.getVideoPlaybackQuality(),stats=[...(await __peers.at(-1).getStats()).values()],inbound=stats.find(s=>s.type==='inbound-rtp'&&s.kind==='video'),codec=stats.find(s=>s.id===inbound?.codecId),transport=stats.find(s=>s.type==='transport'&&s.selectedCandidatePairId),pair=stats.find(s=>s.id===transport?.selectedCandidatePairId);return{at:performance.now(),decoded:inbound?.framesDecoded??q.totalVideoFrames,dropped:q.droppedVideoFrames,presented:window.presented,width:v.videoWidth,height:v.videoHeight,rtpFrames:inbound?.framesDecoded,jitterBufferDelay:inbound?.jitterBufferDelay,jitterEmitted:inbound?.jitterBufferEmittedCount,totalDecodeTime:inbound?.totalDecodeTime,codec:codec?.mimeType,rtcRTT:pair?.currentRoundTripTime,rtpFPS:inbound?.framesPerSecond};});
  const a=await sample();await wait(10000);const b=await sample(),seconds=(b.at-a.at)/1000;
  const box=await p.locator('video').boundingBox();const pixel=()=>p.evaluate(()=>{const v=document.querySelector('video'),c=document.createElement('canvas');c.width=1;c.height=1;const x=c.getContext('2d');x.drawImage(v,1160/1280*v.videoWidth,45/720*v.videoHeight,1,1,0,0,1,1);return [...x.getImageData(0,0,1,1).data];});
  const latency=[];for(let i=0;i<3;i++){const old=await pixel(),at=Date.now();await p.mouse.click(box.x+1160,box.y+60);await until('visible click',async()=>{const x=await pixel();return Math.abs(x[0]-old[0])>80&&Math.abs(x[1]-old[1])>80;},5000);latency.push(Date.now()-at);await wait(200);}
  const result={dpr,width:b.width,height:b.height,decodedFPS:(b.decoded-a.decoded)/seconds,presentedFPS:(b.presented-a.presented)/seconds,rtpDecodedFPS:(b.rtpFrames-a.rtpFrames)/seconds,dropped:b.dropped-a.dropped,rtpFPS:b.rtpFPS,codec:b.codec,rtcRTT:b.rtcRTT,meanJitterBufferMs:1000*(b.jitterBufferDelay-a.jitterBufferDelay)/(b.jitterEmitted-a.jitterEmitted),meanDecodeMs:1000*(b.totalDecodeTime-a.totalDecodeTime)/(b.rtpFrames-a.rtpFrames),latencyMs:latency};
  assert.ok(result.decodedFPS>0);await p.screenshot({path:artifactDir+'/fps.png'});await writeFile(artifactDir+'/results.json',JSON.stringify(result,null,2));results.push(result);console.log(JSON.stringify(result,null,2));
 }catch(e){console.log(await p.evaluate(()=>window.liveSpike?.stats()).catch(()=>null));await p.screenshot({path:artifactDir+'/failure.png'}).catch(()=>{});throw e;}
});
console.log('Summary:',JSON.stringify(results));
