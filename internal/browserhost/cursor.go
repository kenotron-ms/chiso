package browserhost

func CursorExpression(position string) string {
	return `(()=>{
   if(!globalThis.observer){globalThis.observer={x:0,y:0,seen:false,buttons:0};for(const name of ['mousemove','mousedown','mouseup'])addEventListener(name,e=>{observer.x=e.clientX;observer.y=e.clientY;observer.buttons=e.buttons;observer.seen=true;},{capture:true,passive:true});}
   const point=` + position + `,p=point||observer,x=p.x,y=p.y;
   let el=document.elementFromPoint(x,y);for(let n=0;n<8&&el?.shadowRoot;n++){const next=el.shadowRoot.elementFromPoint(x,y);if(!next||next===el)break;el=next;}
   let shape='default';
   if(el){const style=getComputedStyle(el),rect=el.getBoundingClientRect();shape=style.cursor;
    if(shape.includes('url('))shape=shape.slice(shape.lastIndexOf(',')+1).trim();
    if(shape==='auto'){
     const editable=el.closest('textarea,input:not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]):not([type=image])');
     shape=editable&&!editable.disabled||el.isContentEditable?'text':el.closest('a[href]')?'pointer':'default';
     if(shape==='default'&&!el.closest('button,select,input,textarea,[role=button]')){const range=document.caretRangeFromPoint?.(x,y);if(range?.startContainer.nodeType===Node.TEXT_NODE){const t=range.startContainer,o=range.startOffset;for(const offset of [o-1,o]){if(offset<0||offset>=t.length)continue;const r=document.createRange();r.setStart(t,offset);r.setEnd(t,offset+1);const b=r.getBoundingClientRect();if(x>=b.left&&x<=b.right&&y>=b.top&&y<=b.bottom){shape='text';break;}}}}
    }
    if(style.resize!=='none'&&x>=rect.right-16&&y>=rect.bottom-16)shape=style.resize==='vertical'?'ns-resize':style.resize==='horizontal'?'ew-resize':'nwse-resize';
   }
   const allowed=['default','context-menu','help','pointer','progress','wait','cell','crosshair','text','vertical-text','alias','copy','move','no-drop','not-allowed','grab','grabbing','all-scroll','col-resize','row-resize','n-resize','e-resize','s-resize','w-resize','ne-resize','nw-resize','se-resize','sw-resize','ew-resize','ns-resize','nesw-resize','nwse-resize','zoom-in','zoom-out','none'];
   if(!allowed.includes(shape))shape='default';
   return {x,y,shape,target:el?.tagName,visible:!!point||observer.seen,width:innerWidth,height:innerHeight};
  })()`
}
