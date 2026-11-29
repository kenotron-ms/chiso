import React from 'react';
import {AbsoluteFill,Composition,Img,staticFile,Sequence,registerRoot,useCurrentFrame} from 'remotion';
import {ScreenRecording} from './snapcn/screen-recording';
import names from './feature-source/harnesses/names.json';
import {Caption} from './overlays';
const features={
 Chat:{duration:10},
 Files:{duration:7,shots:[[0,'files.mp4','Open the guide beside its chat.']]},
 Work:{duration:9,shots:[[0,'workshop-light.mp4','Leave a change request on the plan.']]},
 Epic:{duration:15,shots:[[0,'epic-brief.png','File six tasks from one brief.'],[4,'graph.webp','Two starting points. Three handoffs.'],[9,'workspace.mp4','Inspect the final kit’s prerequisites.']]},
 Phone:{duration:6,phone:true,shots:[[0,'phone.mp4','Tap Files to read the guide.']]},
 Research:{duration:21,paired:true,screenHeight:860,shots:[[0,'catalog-research.mp4','Search for binoculars.']],captions:[[0,'Search the catalog.'],[7,'Compare prices with shipping.'],[10,'Read the rainy-day reviews.'],[15,'Choose within the $80 budget.']]},
 Browser:{duration:14,paired:true,shots:[[0,'browser-chat-test.mp4','Ask for the test in chat.']],captions:[[0,'Ask for the test in chat.'],[4,'Watch the agent operate the form.'],[9,'Compare the confirmation with the chat.']]}
};
function Film({id}){
 const f=features[id], t=useCurrentFrame()/30;
 if(id==='Chat'){
   const index=Math.min(names.length-1,Math.floor(t/1.25));
   const washes=['#bc865b','#ca8060','#789a9a','#aa83af','#947db9','#789f8f','#7d91b2','#9b82a8'];
   return <AbsoluteFill style={{background:'#292629',alignItems:'center',justifyContent:'center'}}>
     <div style={{position:'absolute',inset:0,background:'radial-gradient(ellipse at center,'+washes[index]+'80,transparent 76%)'}}/>
     <Img alt={names[index]} src={staticFile('feature/harnesses/'+index+'.png')} style={{position:'relative',width:594,borderRadius:14,boxShadow:'0 14px 44px #17131666'}}/>
   </AbsoluteFill>;
 }
 const shot=(f.captions||f.shots).filter(s=>s[0]<=t).at(-1);
 return <AbsoluteFill style={{background:'#f6eee6',fontFamily:'Arial,sans-serif'}}>
 <div style={{position:'relative',height:f.paired?(f.screenHeight||620):f.phone?844:900,overflow:'hidden'}}>
 {f.shots.map(([at,src],i)=><Sequence key={src} from={at*30} durationInFrames={((f.shots[i+1]?.[0]??f.duration)-at)*30}>
 <ScreenRecording src={'/feature/'+src} sourceAspect={f.paired?1350/(f.screenHeight||620):f.phone?390/844:1.6} fit="contain" entrance="none" camera={[]} backdropColor="#faf4ed"/>
 </Sequence>)}

 </div><Caption compact={f.phone||f.paired} label={id} line={f.captions?shot[1]:shot[2]} age={t-shot[0]}/></AbsoluteFill>
}
registerRoot(()=> <>{Object.entries(features).map(([id,f])=><Composition key={id} id={id} component={Film} defaultProps={{id}} width={f.paired?1350:id==="Chat"?860:f.phone?390:1440} height={f.paired?(f.screenHeight||620)+100:id==="Chat"?630:f.phone?944:1020} fps={30} durationInFrames={f.duration*30}/>)}</>);
