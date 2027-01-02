export const counterPaint = `    function paint(n) {
      for(let i=0;i<18;i++) {
        ctx.fillStyle=i===17 || (i>0 && ((n >> (i-1)) & 1)) ? 'white' : 'black';
        ctx.fillRect(i*16,0,16,16);
      }
    }`;

// Binary bands have wide, uniform sample areas after JPEG compression.
export function documentHTML(marker) {
  return `<!doctype html><title>Shared Mac draft</title>
  <style>
    html{background:#be3048}
    canvas{position:fixed;top:0;left:0;width:100vw;height:10vh;image-rendering:pixelated}
    textarea{position:absolute;top:12vh}
    #mark{position:absolute;top:24vh;left:18vw;width:160px;height:64px}
    .corner{position:fixed;margin:0;padding:0;width:20px;height:20px;border:0;background:#ffaaff}
    #TL,#TR{top:0} #BL,#BR{bottom:0} #TL,#BL{left:0} #TR,#BR{right:0}
    #phrase{position:absolute;top:56vh;left:20px;font:20px monospace;white-space:pre}
    #scroller{position:absolute;top:66vh;left:24px;width:220px;height:90px;overflow:auto}
    #scrollBody{height:700px;background:#ffd37a}
  </style>
  <canvas width="288" height="16"></canvas><textarea id="draft"></textarea>
  <button id="mark">Mark this target</button>
  <span id="phrase">Select these exact words</span>
  <div id="scroller"><div id="scrollBody">Scroll here</div></div>
  ${['TL','TR','BL','BR'].map(id=>`<button class="corner" id="${id}">${id}</button>`).join('')}
  <script>
    document.documentElement.dataset.load=${JSON.stringify(marker)};
    const ctx=document.querySelector('canvas').getContext('2d');
    window.motion={count:0, callbacks:[], events:[]};
${counterPaint}
    let layoutKey='';
    function measureLayout() {
      const key=innerWidth+'x'+innerHeight;
      if(layoutKey===key) return;
      layoutKey=key;
      const rect=id=>document.querySelector(id).getBoundingClientRect();
      const r=rect('#mark'), phrase=rect('#phrase'), scroll=rect('#scroller'), draft=rect('#draft');
      const pt=(x,y)=>({x:x/innerWidth,y:y/innerHeight});
      record({type:'layout',w:innerWidth,h:innerHeight,x:r.x+r.width/2,y:r.y+r.height/2,
        start:pt(phrase.left+1,phrase.top+phrase.height/2),end:pt(phrase.right-1,phrase.top+phrase.height/2),
        field:pt(draft.x+12,draft.y+12),scroll:pt(scroll.left+60,scroll.top+40)});
    }
    let lastEditor='';
    function frame() {
      measureLayout();
      const e=document.querySelector('#draft');
      const editor={value:e.value,start:e.selectionStart,end:e.selectionEnd,field:document.activeElement?.id};
      const snapshot=JSON.stringify(editor);
      if (snapshot!==lastEditor) {
        lastEditor=snapshot;
        record({type:'editor',editor});
      }
      motion.callbacks.push(Date.now());
      if(motion.callbacks.length>8192) motion.callbacks.shift();
      paint(++motion.count);
      requestAnimationFrame(frame);
    }
    document.querySelector('#mark').onclick=e=>{
      e.currentTarget.textContent=String(1+Number(e.currentTarget.dataset.count||0));
      e.currentTarget.dataset.count=e.currentTarget.textContent;
      record({type:'activation', target:e.currentTarget.id, count:Number(e.currentTarget.dataset.count)});
      document.documentElement.style.background='#287c50';
    };
    for (const type of ['beforeinput','input','compositionstart','compositionupdate','compositionend']) {
      document.querySelector('#draft').addEventListener(type,e=>record({
        type,data:e.data,inputType:e.inputType,trusted:e.isTrusted
      }));
    }
    paint(0);
    requestAnimationFrame(frame);
    function record(event) {
      const row={...event, seq:motion.events.length};
      motion.events.push(row);
      fetch('/event', {method:'POST',body:JSON.stringify(row)});
    }
    for(const type of ['mousemove','mousedown','mouseup','click','wheel','scroll']) {
      document.addEventListener(type, e => {
        record({
          type, target:e.target.id, x:e.clientX, y:e.clientY, trusted:e.isTrusted, detail:e.detail,
          buttons:e.buttons, dy:e.deltaY, mode:e.deltaMode, scroll:scroller.scrollTop,
          selection:getSelection().toString(), screenX:e.screenX
        });
      },{capture:true,passive:true});
    }
  </script>`;
}

// Read pixels after each real drawImage call on the passive viewer's canvas.
// A redraw carrying the same counter is included in the transport cadence.
export async function measurePaints(canvas) {
  return canvas.evaluate(async el => {
    const ctx=el.getContext('2d');
    const decode=()=>{
      const band=i=>ctx.getImageData(Math.floor(el.width*(i+0.5)/18),Math.floor(el.height/20),1,1).data[0];
      if(band(0)>30 || band(17)<225) throw Error('missing counter guard bands');
      let value=0;
      for(let i=0;i<16;i++) if(band(i+1)>127) value+=2**i;
      return value;
    };
    const initial=decode(), draws=[];
    const start=Date.now(), clock=performance.now();
    const drawImage=ctx.drawImage;
    ctx.drawImage=function(...args) {
      drawImage.apply(this,args);
      draws.push({ms:performance.now()-clock,value:decode()});
    };
    try {
      await new Promise(resolve=>setTimeout(resolve,5000));
      return {start,end:Date.now(),elapsedMs:performance.now()-clock,initial,draws};
    } finally {
      delete ctx.drawImage;
    }
  });
}
