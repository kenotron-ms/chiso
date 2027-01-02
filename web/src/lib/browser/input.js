// Keyboard normalization is the same Apache Guacamole implementation used by
// Neko 3.2.0. The small adapter below targets CDP's DOM-key/input interface.
import GuacamoleKeyboard from './guacamole-keyboard.js';

const named = new Map([
 [0xff08,['Backspace','Backspace',8]], [0xff09,['Tab','Tab',9]],
 [0xff0d,['Enter','Enter',13]], [0xff1b,['Escape','Escape',27]],
 [0xffff,['Delete','Delete',46]], [0xff50,['Home','Home',36]],
 [0xff51,['ArrowLeft','ArrowLeft',37]], [0xff52,['ArrowUp','ArrowUp',38]],
 [0xff53,['ArrowRight','ArrowRight',39]], [0xff54,['ArrowDown','ArrowDown',40]],
 [0xff55,['PageUp','PageUp',33]], [0xff56,['PageDown','PageDown',34]],
 [0xff57,['End','End',35]], [0xff63,['Insert','Insert',45]],
 [0xffe1,['Shift','ShiftLeft',16,8]], [0xffe2,['Shift','ShiftRight',16,8]],
 [0xffe3,['Control','ControlLeft',17,2]], [0xffe4,['Control','ControlRight',17,2]],
 [0xffe9,['Alt','AltLeft',18,1]], [0xffea,['Alt','AltRight',18,1]],
 [0xffe7,['Meta','MetaLeft',91,4]], [0xffe8,['Meta','MetaRight',92,4]],
 [0xffeb,['Meta','MetaLeft',91,4]], [0xffec,['Meta','MetaRight',92,4]],
 [0xffe5,['CapsLock','CapsLock',20]], [0xff7f,['NumLock','NumLock',144]],
 [0xff14,['ScrollLock','ScrollLock',145]], [0xff13,['Pause','Pause',19]],
 [0xff61,['PrintScreen','PrintScreen',44]], [0xff8d,['Enter','NumpadEnter',13,0,3]], [0xff67,['ContextMenu','ContextMenu',93]],
 [0xff7e,['AltGraph','AltRight',225]], [0xfe03,['AltGraph','AltRight',225]],
]);
const punctuation={
 ' ':['Space',32], ';':['Semicolon',186], ':':['Semicolon',186],
 '=':['Equal',187], '+':['Equal',187], ',':['Comma',188], '<':['Comma',188],
 '-':['Minus',189], '_':['Minus',189], '.':['Period',190], '>':['Period',190],
 '/':['Slash',191], '?':['Slash',191], '`':['Backquote',192], '~':['Backquote',192],
 '[':['BracketLeft',219], '{':['BracketLeft',219], '\\':['Backslash',220], '|':['Backslash',220],
 ']':['BracketRight',221], '}':['BracketRight',221], "'":['Quote',222], '"':['Quote',222],
};
function keyInfo(sym,native){
 if(named.has(sym)){const [key,code,vk,mask=0,location]=named.get(sym);return{key,code,windowsVirtualKeyCode:vk,mask,location:location??(code.endsWith('Right')?2:code.endsWith('Left')?1:0)};}
 if(sym>=0xffb0&&sym<=0xffb9){const n=sym-0xffb0;return{key:String(n),code:'Numpad'+n,windowsVirtualKeyCode:96+n,location:3,printable:true};}
 if(sym>=0xffbe&&sym<=0xffd5){const n=sym-0xffbe+1;return{key:'F'+n,code:'F'+n,windowsVirtualKeyCode:111+n};}
 if(sym>=0xfe00&&sym<=0xffff)return native&&!['Dead','Process','Unidentified'].includes(native.key)?{...native}:null;
 const cp=(sym&0xff000000)===0x01000000?sym&0xffffff:sym;
 if(cp<32||cp>0x10ffff)return null;
 const key=String.fromCodePoint(cp);let code='',vk=0;
 if(/^[a-z]$/i.test(key)){code='Key'+key.toUpperCase();vk=key.toUpperCase().charCodeAt(0);}
 else if(/^[0-9]$/.test(key)){code='Digit'+key;vk=key.charCodeAt(0);}
 else if(')!@#$%^&*('.includes(key)){const digit=')!@#$%^&*('.indexOf(key);code='Digit'+digit;vk=48+digit;}
 else if(punctuation[key]) [code,vk]=punctuation[key];
 return{key,code,windowsVirtualKeyCode:vk,printable:true};
}
const buttons=['left','middle','right','back','forward'];
const bits=[1,4,2,8,16];
const buttonFor=mask=>mask&1?'left':mask&2?'right':mask&4?'middle':mask&8?'back':mask&16?'forward':'none';

export function attachInput({video,send,getViewport,canControl=()=>true,hostOS='linux'}){
 const abort=new AbortController();
 const input=document.createElement('textarea');
 input.setAttribute('aria-label','Remote browser input');input.spellcheck=false;
 input.autocapitalize='off';input.autocomplete='off';
 input.style.cssText='position:absolute;inset:0;width:100%;height:100%;min-width:0;min-height:0;max-width:none;max-height:none;box-sizing:border-box;field-sizing:fixed;overflow:hidden;resize:none;border:0;outline:0;padding:0;color:transparent;caret-color:transparent;background:transparent;font-size:16px;touch-action:none;cursor:default;';
 video.parentElement.append(input);
 let nativeKey=null;input.addEventListener('keydown',e=>{nativeKey={key:e.key,code:e.code,windowsVirtualKeyCode:e.keyCode,location:e.location,printable:e.key.length===1};},{capture:true});
 const keyboard=new GuacamoleKeyboard(input),held=new Map(),ignored=new Set();
 const isMac=/Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
 const linuxMacMap={0xffe7:0xffe3,0xffeb:0xffe9,0xffec:0xffeb,0xffe9:0xff7e,0xffea:0xfe03};
 const hostMac=hostOS==='darwin',primaryMask=hostMac?4:2;
 const macMap=hostMac?(isMac?{}:{0xffe3:0xffe7,0xffe4:0xffe8}):(isMac?linuxMacMap:{});
 let mouseButtons=0,moving=null,moveRAF=0,wheel=null,wheelRAF=0,wheelBusy=false;
 let lastClient=null,lastClick=null,clickCount=1,lastPoint={x:0,y:0};
 const stats={wheelEvents:0,wheelPackets:0,lastWheelMode:0,lastWheelDelta:0};
 const mods=()=>[...held.values()].reduce((n,k)=>n|(k.mask||0),0);
 const eventMods=e=>(e.altKey?1:0)|((hostMac?(isMac&&e.ctrlKey):(e.ctrlKey||(isMac&&e.metaKey)))?2:0)|((hostMac?(e.metaKey||(!isMac&&e.ctrlKey)):(!isMac&&e.metaKey))?4:0)|(e.shiftKey?8:0);
 const emit=(type,params)=>{if(!canControl())return Promise.resolve();const p=send(type,params);return p&&typeof p.then==='function'?p:Promise.resolve();};
 function keyParams(info,type,repeat=false){const p={type,key:info.key,code:info.code,windowsVirtualKeyCode:info.windowsVirtualKeyCode,location:info.location||0,modifiers:mods(),autoRepeat:repeat};if(type==='keyDown'&&info.printable&&!(mods()&7))p.text=info.key;else if(type==='keyDown'&&info.key==='Enter'&&!(mods()&7))p.text='\r';return p;}
 keyboard.onkeydown=original=>{
  if(!canControl())return true;
  const sym=macMap[original]||original,info=held.get(original)||keyInfo(sym,nativeKey);if(!info)return false;
  if(info.key.toLowerCase()==='v'&&(mods()&primaryMask)){ignored.add(original);return true;}
  flushMove();const repeat=held.has(original);held.set(original,info);emit('key',keyParams(info,'keyDown',repeat));return false;
 };
 keyboard.onkeyup=original=>{if(ignored.delete(original))return;const info=held.get(original);if(!info)return;held.delete(original);emit('key',keyParams(info,'keyUp'));};
 function point(e){const r=video.getBoundingClientRect(),w=video.videoWidth||1280,h=video.videoHeight||720,s=Math.min(r.width/w,r.height/h),dx=(r.width-w*s)/2,dy=(r.height-h*s)/2,v=getViewport();const x=(e.clientX-r.left-dx)/s*v.width/w,y=(e.clientY-r.top-dy)/s*v.height/h;return{x,y,inside:x>=0&&y>=0&&x<v.width&&y<v.height};}
 function flushMove(){if(moveRAF)cancelAnimationFrame(moveRAF);moveRAF=0;if(moving){const p=moving;moving=null;emit('mouse',p);}}
 input.addEventListener('pointermove',e=>{lastClient={clientX:e.clientX,clientY:e.clientY};const p=point(e);if(!mouseButtons&&!p.inside)return;lastPoint={x:p.x,y:p.y};moving={type:'mouseMoved',...lastPoint,button:buttonFor(mouseButtons),buttons:mouseButtons,modifiers:eventMods(e)};if(!moveRAF)moveRAF=requestAnimationFrame(flushMove);});
 input.addEventListener('pointerdown',e=>{
  const p=point(e);if(!canControl()||!p.inside)return;e.preventDefault();flushMove();flushWheel(true);input.focus({preventScroll:true});
  const now=performance.now(),m=eventMods(e);
  clickCount=lastClick&&e.button===lastClick.button&&m===lastClick.mods&&now-lastClick.at<500&&Math.hypot(e.clientX-lastClick.x,e.clientY-lastClick.y)<5?Math.min(3,lastClick.count+1):1;
  lastClick={button:e.button,mods:m,at:now,x:e.clientX,y:e.clientY,count:clickCount};
  mouseButtons|=bits[e.button]||0;lastPoint={x:p.x,y:p.y};input.setPointerCapture(e.pointerId);
  emit('mouse',{type:'mousePressed',...lastPoint,button:buttons[e.button]||'none',buttons:mouseButtons,clickCount,modifiers:m});
 });
 input.addEventListener('pointerup',e=>{if(!(mouseButtons&(bits[e.button]||0)))return;e.preventDefault();flushMove();const p=point(e);mouseButtons&=~(bits[e.button]||0);lastPoint={x:p.x,y:p.y};emit('mouse',{type:'mouseReleased',...lastPoint,button:buttons[e.button]||'none',buttons:mouseButtons,clickCount,modifiers:eventMods(e)});if(input.hasPointerCapture(e.pointerId))input.releasePointerCapture(e.pointerId);});
 function release(){lastClick=null;if(wheelRAF)cancelAnimationFrame(wheelRAF);wheelRAF=0;wheel=null;flushMove();for(let b=0;b<bits.length;b++)if(mouseButtons&bits[b]){mouseButtons&=~bits[b];emit('mouse',{type:'mouseReleased',...lastPoint,button:buttons[b],buttons:mouseButtons,clickCount:1,modifiers:mods()});}keyboard.reset();for(const [sym,k] of held){held.delete(sym);emit('key',keyParams(k,'keyUp'));}ignored.clear();}
 input.addEventListener('pointercancel',release);input.addEventListener('lostpointercapture',()=>{if(mouseButtons)release();});input.addEventListener('blur',release);window.addEventListener('blur',release,{signal:abort.signal});
 input.addEventListener('contextmenu',e=>e.preventDefault());
 function flushWheel(force=false){if(wheelRAF)cancelAnimationFrame(wheelRAF);wheelRAF=0;if(!wheel||(!force&&wheelBusy))return;const p=wheel;wheel=null;wheelBusy=true;stats.wheelPackets++;emit('mouse',p).finally(()=>{wheelBusy=false;if(wheel&&!wheelRAF)wheelRAF=requestAnimationFrame(()=>flushWheel());});}
 input.addEventListener('wheel',e=>{const p=point(e);if(!canControl()||!p.inside)return;e.preventDefault();const v=getViewport(),factor=e.deltaMode===1?19:e.deltaMode===2?v.height:1;stats.wheelEvents++;stats.lastWheelMode=e.deltaMode;stats.lastWheelDelta=e.deltaY;
  let dx=e.deltaX*factor,dy=e.deltaY*factor;
  // Pixel deltas already include platform acceleration; preserve them.
  if(!wheel)wheel={type:'mouseWheel',x:p.x,y:p.y,deltaX:0,deltaY:0,modifiers:eventMods(e)};
  wheel.deltaX+=dx;wheel.deltaY+=dy;wheel.x=p.x;wheel.y=p.y;wheel.modifiers=eventMods(e);
  if(!wheelRAF)wheelRAF=requestAnimationFrame(()=>flushWheel());
 },{passive:false});
 input.addEventListener('paste',e=>{e.preventDefault();emit('text',{text:e.clipboardData?.getData('text/plain')||''});});
 input.addEventListener('input',e=>{if(!e.isComposing)input.value='';});input.addEventListener('compositionend',()=>{input.value='';});
 return{element:input,release,dispose:()=>{release();abort.abort();if(moveRAF)cancelAnimationFrame(moveRAF);if(wheelRAF)cancelAnimationFrame(wheelRAF);input.remove();},pointer:()=>lastClient?point(lastClient):({...lastPoint}),stats:()=>({...stats,heldKeys:held.size,mouseButtons})};
}
