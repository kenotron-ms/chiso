/** Native utility WebViews must yield paint and input to app-owned surfaces. */
export type NativeShadow={X:number;Y:number;Blur:number;Spread:number;R:number;G:number;B:number;A:number};
export type NativeRegion={X:number;Y:number;Width:number;Height:number;Radius:number;PaintOutset?:number;PaintOnly?:boolean;PaintDiamond?:boolean;Shadows:NativeShadow[]};
export const nativeLayerChange='chiso-native-layer-change';
const surfaces=new Map<HTMLElement,()=>NativeRegion[]>();
const blockers=new Set<HTMLElement>();
let frame=0,until=0;
export function notifyNativeLayers(duration=0) {
  if(!window.__muxtermDesktopBrowser)return;
  until=Math.max(until,performance.now()+duration);
  if(frame)return;
  const tick=()=>{frame=0;window.dispatchEvent(new Event(nativeLayerChange));if(performance.now()<until)frame=requestAnimationFrame(tick);};
  frame=requestAnimationFrame(tick);
}
export function registerNativeSurface(owner:HTMLElement,regions:()=>NativeRegion[]):()=>void {
  surfaces.set(owner,regions);notifyNativeLayers();
  return()=>{surfaces.delete(owner);notifyNativeLayers();};
}
export function nativeLayerBlocker(owner:HTMLElement,open:boolean) {
  if(open)blockers.add(owner);else blockers.delete(owner);
  notifyNativeLayers();
}
export function containsComposed(owner:Node,node:Node):boolean {
  for(let current:Node|null=node;current;current=current instanceof Element && current.assignedSlot ? current.assignedSlot : current.parentNode || (current instanceof ShadowRoot ? current.host : null))if(current===owner)return true;
  return false;
}
export function nativeBrowserLayers(viewport:HTMLElement):{blocked:boolean;regions:NativeRegion[]} {
  const project=document.querySelector('chiso-app')?.shadowRoot?.querySelector('.palette-project-panel:modal');
  const blocked=[...blockers,...(project?[project]:[])].some(owner=>owner.isConnected&&!containsComposed(owner,viewport));
  return {blocked,regions:[...surfaces].flatMap(([owner,read])=>owner.isConnected?read():[]).slice(0,64)};
}
let colorCanvas:CanvasRenderingContext2D|null|undefined;
export function nativeRegion(element:HTMLElement):NativeRegion|null {
  if(!element.getClientRects().length)return null;
  const rect=element.getBoundingClientRect(),style=getComputedStyle(element);
  if(rect.width<=0||rect.height<=0)return null;
  const parts:string[]=[];let depth=0,start=0;
  for(let i=0;i<style.boxShadow.length;i++){const c=style.boxShadow[i];if(c==='(')depth++;else if(c===')')depth--;else if(c===','&&!depth){parts.push(style.boxShadow.slice(start,i));start=i+1;}}
  parts.push(style.boxShadow.slice(start));
  colorCanvas??=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
  const shadows=parts.filter(part=>part!=='none'&&!part.includes('inset')).flatMap(part=>{
    const lengths=part.match(/-?[\d.]+px/g)||[];if(lengths.length<2||!colorCanvas)return[];
    const [X,Y,Blur=0,Spread=0]=lengths.map(parseFloat),color=part.replace(/-?[\d.]+px/g,'').trim();
    colorCanvas.clearRect(0,0,1,1);colorCanvas.fillStyle=color;colorCanvas.fillRect(0,0,1,1);
    const [R,G,B,A]=colorCanvas.getImageData(0,0,1,1).data;
    return[{X,Y,Blur,Spread,R:R/255,G:G/255,B:B/255,A:A/255}];
  });
  let PaintOutset=0;
  if(colorCanvas && style.outlineStyle!=='none' && style.outlineStyle!=='hidden') {
    colorCanvas.clearRect(0,0,1,1);colorCanvas.fillStyle=style.outlineColor;colorCanvas.fillRect(0,0,1,1);
    if(colorCanvas.getImageData(0,0,1,1).data[3]>0) {
      const scale=Math.max(element.offsetWidth ? rect.width/element.offsetWidth : 1,element.offsetHeight ? rect.height/element.offsetHeight : 1);
      PaintOutset=Math.max(0,(parseFloat(style.outlineWidth)||0)+(parseFloat(style.outlineOffset)||0))*scale;
    }
  }
  return {X:rect.x,Y:rect.y,Width:rect.width,Height:rect.height,Radius:Math.min(parseFloat(style.borderTopLeftRadius)||0,rect.width/2,rect.height/2),PaintOutset,Shadows:shadows};
}
