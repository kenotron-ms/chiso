import React from 'react';
import {spring} from 'remotion';

export function Caption({label,line,age,compact=false}) {
  const f=Math.max(0,age*30);
  const rise=spring({frame:f,fps:30,config:{damping:17,stiffness:170}});
  return <div style={{height:compact?100:120,display:'flex',justifyContent:'center',alignItems:'center',background:'#f6eee6'}}>
    <div style={{display:'flex',alignItems:'center',gap:compact?8:20,padding:compact?'11px 14px':'16px 28px',maxWidth:'94%',background:'#fffaf4',color:'#382a23',border:'1px solid #dac1ab',borderRadius:compact?19:30,boxShadow:'0 3px 10px #51341a14',opacity:Math.min(1,f/9),transformOrigin:'50% 100%',transform:`translateY(${(1-rise)*12}px) scale(${.91+.09*rise})`}}>
      <b style={{color:'#964822',fontSize:compact?14:23}}>{label}</b>
      <span style={{fontSize:compact?18:34,letterSpacing:'-.025em'}}>{line}</span>
    </div>
  </div>;
}

export function Pointer({x,y,pulse=0}) {
  return <svg aria-hidden="true" style={{position:'absolute',left:x-12,top:y-12,width:58,height:64,pointerEvents:'none',overflow:'visible'}}>
    {pulse>0&&<circle cx="12" cy="12" r={8+21*pulse} fill="none" stroke="#c86d3a" strokeWidth="3" opacity={1-pulse}/>}
    <path d="M12 12L16 43L23 35L30 48L36 44L29 32L40 31Z" fill="#563523" stroke="#fffaf4" strokeWidth="2.6" strokeLinejoin="round"/>
  </svg>;
}
