import { counterPaint } from './motion.mjs';

export function movingPage(marker, direct) {
  return `<!doctype html><meta charset="utf-8"><title>Motion counter</title><style>
  *{box-sizing:border-box}body{margin:0;font:22px system-ui;color:#183348}
  #sheet{position:fixed;inset:0;overflow:hidden;background:#ece9df}
  #rows{display:grid;grid-template-columns:repeat(4,1fr);gap:15px;padding:12px}
  article{height:155px;padding:16px;border:1px solid #617684;background:#f9f7ef}
  article i{display:block;height:68px;margin-bottom:10px}
  #code{position:fixed;inset:0 0 auto;width:100vw;height:10vh;image-rendering:pixelated}
  #draft{position:fixed;top:12vh;left:12px}
  </style><section id="sheet"><div id="rows"></div></section><canvas id="code" width="288" height="16"></canvas>
  <textarea id="draft"></textarea><script>
  const marker=${JSON.stringify(marker)},direct=${direct};
  document.documentElement.dataset.load=marker;
  const texture=document.createElement('canvas');texture.width=256;texture.height=96;
  const brush=texture.getContext('2d');let seed=81;
  function random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
  for(let i=0;i<1600;i++){brush.fillStyle='hsl('+Math.floor(160+100*random())+' 38% '+Math.floor(30+50*random())+'%)';
    brush.fillRect(random()*256,random()*96,1+random()*25,1+random()*8)}
  const pattern='url('+texture.toDataURL()+')';
  for(let i=0;i<192;i++){
    const card=document.createElement('article'),swatch=document.createElement('i');swatch.style.backgroundImage=pattern;
    swatch.style.backgroundPosition=i*13+'px '+i*7+'px';card.append(swatch,document.createTextNode('Field study '+(i+1)+' · Section '+(1+i%11)));rows.append(card)
  }
  const ctx=code.getContext('2d');${counterPaint}
  let id=0,armed=false,start=null,done=false,rowsSeen=[];
  const origin=performance.timeOrigin ?? (Date.now()-performance.now());
  const now=()=>origin+performance.now();
  const geometry=()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,ua:navigator.userAgent,visible:document.visibilityState});
  window.armMotion=()=>{armed=true};
  if(!direct)fetch('/start-motion').then(response=>response.text()).then(window.armMotion);
  function frame(raf){
    id++;sheet.scrollTop=(id*3)%(sheet.scrollHeight-sheet.clientHeight);paint(id);
    const t=now();
    if(armed && start===null)start=t+4000;
    if(armed && !done){
      rowsSeen.push({id,t,raf:origin+raf,offset:sheet.scrollTop});
      if(t>=start+31500){
        done=true;
        const journal={marker,start,end:start+30000,rows:rowsSeen,geometry:geometry()};
        if(direct)window.webkit.messageHandlers.finished.postMessage(journal);
        else fetch('/journal',{method:'POST',body:JSON.stringify(journal)});
      }
    }
    window.counter=id;
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
  </script>`;
}

// Sample the already-drawn band in one read. Intensity checks include both guards.
export function decodeBand(canvas) {
  const pixels=canvas.getContext('2d').getImageData(0,Math.floor(canvas.height/20),canvas.width,1).data;
  const sample=i=>pixels[Math.floor(canvas.width*(i+0.5)/18)*4];
  if(sample(0)>30 || sample(17)<225)return null;
  let id=0;
  for(let i=1;i<=16;i++)if(sample(i)>127)id+=2**(i-1);
  return id;
}

// One rendezvous per source document. The server arms the source only after
// the real viewer has installed its draw observer.
export function motionRecording() {
  let waiting, journal;
  return {
    handle(req,res) {
      if (req.url==='/start-motion') { waiting=res; return true; }
      if (req.url!=='/journal' || req.method!=='POST') return false;
      let body='';
      req.setEncoding('utf8').on('data',chunk=>{body+=chunk}).on('end',()=>{
        journal=JSON.parse(body);
        res.writeHead(204).end();
      });
      return true;
    },
    start() {
      if (!waiting) throw Error('Motion source is unavailable');
      waiting.end('start');
      waiting=null;
    },
    journal:()=>journal
  };
}
