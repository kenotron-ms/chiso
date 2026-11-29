import {Caption,Pointer} from './overlays';
import React from 'react';
import {AbsoluteFill,Composition,Img,registerRoot,staticFile,useCurrentFrame} from 'remotion';
import items from './epic-items.json';
const locations={10:[65,205],12:[65,490],11:[558,105],14:[558,347],13:[558,590],15:[1052,347]};
const clamp=x=>Math.min(1,Math.max(0,x));
const smooth=x=>{const u=clamp(x);return u*u*(3-2*u)};
const timeIn=n=>({10:0,12:.35,11:2,13:2.3,14:3.8,15:6.5}[n]);
function Graph({t}){
 return <svg viewBox="0 0 1440 900" style={{width:'100%',height:'100%',background:'#fbf4ed'}}>
 <text x="68" y="70" fontSize="34" fill="#392e27" fontWeight="bold">Printable bird-walk kit</text>
 {items.flatMap(w=>w.needs.map(d=>{
 const [x,y]=locations[d], [u,v]=locations[w.number], a=x+318,b=y+65,c=v+65;
 return <path key={d+'-'+w.number} d={`M ${a} ${b} C ${a+100} ${b}, ${u-100} ${c}, ${u} ${c}`} fill="none" stroke="#aa623d" strokeWidth="4" pathLength="1" strokeDasharray="1" strokeDashoffset={1-smooth((t-timeIn(w.number))/.7)}/>;
 }))}
 {items.map(w=>{const [x,y]=locations[w.number];const words=w.title.split(' '),lines=[''];for(const word of words){if((lines.at(-1)+' '+word).trim().length>23)lines.push('');lines[lines.length-1]=(lines.at(-1)+' '+word).trim();}
 return <g key={w.number} transform={`translate(${x} ${y})`} opacity={smooth((t-timeIn(w.number)+.1)/.55)}>
 <rect width="318" height="148" rx="13" fill="white" stroke="#d8bca7" strokeWidth="2"/><text x="20" y="31" fontSize="19" fill="#965127">Work #{w.number}</text>
 {lines.map((line,i)=><text key={i} x="20" y={68+30*i} fontSize="23" fontWeight="600" fill="#332b27">{line}</text>)}</g>})}</svg>
}
function Epic(){
 const t=useCurrentFrame()/30;const graph=t>=5&&t<15;
 const frame=Math.round(40+Math.max(0,t-15)*12);
 const z=t<5?1+.38*smooth(t/2):1+.65*smooth((t-15)/2);
 const caption=t<5?'Ask for a printable bird-walk kit.':t<8?'Route and species notes can start independently.':t<11?'The leader briefing needs both sets of notes.':t<15?'Three deliverables feed the final kit.':'Open the epic to inspect its prerequisites.';
 return <AbsoluteFill style={{fontFamily:'Arial,sans-serif',background:'#292520'}}>
 <div style={{height:900,overflow:'hidden'}}>{graph?<Graph t={t-5}/>:<Img src={staticFile('epic/'+(t<5?'epic-brief.png':String(Math.min(frame,90)).padStart(3,'0')+'.jpg'))} style={{width:1440,height:900,transform:`scale(${z})`,transformOrigin:t<5?'65% 20%':'right center'}}/>}</div>
 {!graph&&<Pointer x={t<5?860:1110} y={t<5?170:510}/>}
 <Caption label={graph?'Handoffs':'Epic'} line={caption} age={t-[0,5,8,11,15].filter(start=>start<=t).at(-1)}/>
 </AbsoluteFill>
}
registerRoot(()=> <Composition id="Epic" component={Epic} width={1440} height={1020} fps={30} durationInFrames={720}/>);
