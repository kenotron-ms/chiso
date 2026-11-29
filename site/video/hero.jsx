import React from 'react';
import {AbsoluteFill,Composition,registerRoot,Sequence,spring,useCurrentFrame} from 'remotion';
import {ScreenRecording} from './snapcn/screen-recording';
import {CursorTrack} from './snapcn/cursor-track';
import clicks from './epic-source/clicks.json';

const path=[{at:0,x:.5,y:.4},...clicks.map(({at,x,y},i)=>{
  const travel=i===1?7:16;
  return {at:at-travel,duration:travel,x:.05+.9*x,y,click:true};
})];
const cues=[
  [0,124,'Start with a brief.'],
  [124,222,'One brief becomes six Work items.'],
  [222,359,'Open the final kit in Work.'],
  [359,641,'See which three tasks it depends on.'],
];
function Callout(){
  const frame=useCurrentFrame();
  const cue=cues.find(([start,end])=>frame>=start && frame<end);
  if(!cue)return null;
  const [start,end,line]=cue;
  const rise=spring({frame:frame-start,fps:30,config:{damping:18,stiffness:170}});
  const opacity=Math.min(1,(frame-start)/8,(end-frame)/9);
  return <div style={{position:'absolute',left:58,bottom:45,opacity,transformOrigin:'20% 100%',transform:`translateY(${(1-rise)*14}px) scale(${.94+.06*rise})`,background:'#fff7eb',color:'#382d25',border:'2px solid #d7b799',borderRadius:26,padding:'13px 23px',boxShadow:'0 5px 18px #39261628',font:'600 30px/1.2 Arial,sans-serif',letterSpacing:'-.025em'}}>{line}</div>;
}
function Film(){
  return <AbsoluteFill style={{background:'#faf4ed'}}>
    <ScreenRecording src="/walkthrough.mp4" sourceAspect={1.6} fit="contain" backdropColor="#faf4ed" entrance="none"
      camera={[{at:14,duration:22,zoom:1.25,x:.63,y:.28},{at:168,duration:29,zoom:1},{at:409,duration:36,zoom:1.65,x:.79,y:.66},{at:620,duration:35,zoom:1}]}/>
    <Sequence durationInFrames={399}><CursorTrack path={path} size={23} color="#4e3529" outlineColor="#fffaf4" ringColor="#b76638"/></Sequence>
    <Callout/>
  </AbsoluteFill>
}
registerRoot(()=> <Composition id="Hero" component={Film} width={1280} height={720} fps={30} durationInFrames={660}/>);
