// Real VNC/Chromium/Openbox verification in a disposable room, never the live demo.
import {readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {withSharedContext} from '../../web/scripts/browser/client.mjs';

const name=process.env.SPIKE_NAME||'chiso-kasm-frame-check';
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
assert.equal(docker('inspect','--format','{{index .Config.Labels "com.chiso.prototype"}}',name),'kasm');
const run=(...args)=>docker('exec','-e','DISPLAY=:1',name,...args);
const snapshot=()=>JSON.parse(run('/prototype/inspect'));
const windowState=()=>{
 const ids=run('xdotool','search','--onlyvisible','--name','^Field notes$').split('\n');assert.equal(ids.length,1);
 const id=ids[0],geometry=Object.fromEntries(run('xdotool','getwindowgeometry','--shell',id).split('\n').map(s=>s.split('=')));
 const display=run('xdotool','getdisplaygeometry').split(' ').map(Number);
 return{id,x:+geometry.X,y:+geometry.Y,width:+geometry.WIDTH,height:+geometry.HEIGHT,display,
  frame:run('xprop','-id',id,'_NET_FRAME_EXTENTS'),state:run('xprop','-id',id,'_NET_WM_STATE')};
};
const fillsStream=state=>{assert.equal(state.x,0);assert.equal(state.y,0);assert.equal(state.width,state.display[0]);assert.equal(state.height,state.display[1]);assert.match(state.frame,/= 0, 0, 0, 0$/)};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(label,fn)=>{const deadline=Date.now()+10000;while(Date.now()<deadline){if(await fn())return;await wait(100)}throw Error('Timed out: '+label)};
const password=(await readFile(process.env.PROTOTYPE_PASSWORD_FILE,'utf8')).trim();
await withSharedContext({owner:'kasm-window-frame',contextOptions:{viewport:{width:1280,height:720},deviceScaleFactor:2,
 extraHTTPHeaders:{Authorization:'Basic '+Buffer.from('viewer:'+password).toString('base64')}}},async({context,artifactDir})=>{
 const p=await context.newPage();
 await p.goto((process.env.PROTOTYPE_URL||'http://127.0.0.1:18334/')+'?resize=remote&enable_hidpi=true&video_quality=10&framerate=60');
 await until('initial viewport',()=>{const s=snapshot();return s.width===1280&&s.height===720});
 await p.bringToFront();await p.mouse.move(630,290);await wait(200);await p.mouse.click(630,290);
 await p.keyboard.type('frame state stays',{delay:40});
 await until('source typing',()=>snapshot().draft==='frame state stays');
 const before=snapshot(),initial=windowState();fillsStream(initial);assert.ok(!initial.state.includes('_NET_WM_STATE_FULLSCREEN'));
 run('xdotool','key','--window',initial.id,'F11');
 await until('entered fullscreen',()=>windowState().state.includes('_NET_WM_STATE_FULLSCREEN'));
 const fullscreen=windowState();fillsStream(fullscreen);
 run('xdotool','key','--window',fullscreen.id,'F11');
 await until('left fullscreen',()=>!windowState().state.includes('_NET_WM_STATE_FULLSCREEN'));
 const afterExit=windowState();fillsStream(afterExit);
 await p.setViewportSize({width:1440,height:900});
 await until('resized source',()=>{const s=snapshot();return s.width===1440&&s.height===900});
 const resized=windowState(),after=snapshot();fillsStream(resized);
 assert.equal(after.id,before.id);assert.equal(after.draft,before.draft);
 await p.mouse.move(1100,800);await wait(2500);
 await p.screenshot({path:artifactDir+'/window-after-exit.png'});
 const result={initial,fullscreen,afterExit,resized,documentPreserved:true,draftPreserved:true};
 await writeFile(artifactDir+'/window-result.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
});
