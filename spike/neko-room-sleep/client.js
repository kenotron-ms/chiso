/*! Neko client core: Apache-2.0; Zustand: MIT. See THIRD_PARTY_NOTICES.txt. */
import { NekoClient, Overlay } from '@m1k1o/neko';

const $ = id => document.getElementById(id);
const viewerId = crypto.randomUUID();
const client = new NekoClient({autoplay:true, autoconnect:false, autologin:false});
const overlay = new Overlay(client);
const box = document.createElement('div');
box.style.position = 'relative';
$('stream').append(box);
client.transport.attach(box);
overlay.attach(box);
client.setUrl(location.origin);
let signedIn = false, selected = 'browser', visible = false, serial = Promise.resolve();

async function request(path, body) {
  const response = await fetch('/prototype/'+path, {method:body ? 'POST':'GET',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Prototype-Request':'1'},body:body ? JSON.stringify(body):undefined});
  if (!response.ok) throw Error((await response.text()).trim());
  return response.json();
}

function error(e) {
  $('status').textContent = e.message || 'Connection unavailable';
  $('reconnect').hidden = !signedIn || !visible;
}

// Acquire/wake before connecting media. Disconnect media before releasing
// viewership: pausing a video element alone would leave the encoder running.
function syncVisibility() {
  const wanted = signedIn && selected === 'browser' && !document.hidden;
  if (!wanted) client.disconnect();
  visible = wanted;
  serial = serial.catch(()=>{}).then(async()=>{
    if (!signedIn) return;
    await request('viewer',{id:viewerId,visible:wanted});
    if (wanted && visible && client.state.authenticated) client.connect();
  }).catch(error);
}

for (const tab of ['browser','notes']) $(tab+'-tab').onclick = () => {
  selected = tab;
  for (const name of ['browser','notes']) {
    $(name).hidden = name !== tab || !signedIn;
    $(name+'-tab').setAttribute('aria-selected',String(name===tab));
  }
  syncVisibility();
};

$('login').onsubmit = async event => {
  event.preventDefault();
  const password = $('password').value;
  try {
    await request('login',{password});
    await client.login('Viewer '+viewerId.slice(0,6),password);
    client.mute();
    signedIn = true;
    $('password').value = '';
    $('login').hidden = true;
    $(selected).hidden = false;
    syncVisibility();
  } catch(e) { error(e); }
};

$('control').onclick = () => client.controlling ? client.release() : client.request();
$('keyboard').onclick = () => overlay.mobileKeyboardToggle();
$('reconnect').onclick = () => { $('reconnect').hidden=true;syncVisibility(); };
$('address').onsubmit = async event => {
  event.preventDefault();
  try { await request('navigate',{action:'navigate',url:$('url').value}); } catch(e) { error(e); }
};
for (const action of ['back','forward','reload']) $(action).onclick = async () => {
  try { await request('navigate',{action}); } catch(e) { error(e); }
};

client.store.subscribe(s=>s.control.host_id,()=>{ $('control').textContent=client.controlling?'Release control':'Take control'; });
client.events.on('connection.closed',err=>{ if(err && visible)error(Error('Reconnect browser')); });
document.addEventListener('visibilitychange',syncVisibility);
window.addEventListener('pagehide',()=>{
  client.disconnect();
  // keepalive is a best effort. The server also expires abandoned viewers.
  if (signedIn) void fetch('/prototype/viewer',{method:'POST',credentials:'same-origin',keepalive:true,headers:{'Content-Type':'application/json','X-Prototype-Request':'1'},body:JSON.stringify({id:viewerId,visible:false})});
});

setInterval(async()=>{
  if (!signedIn) return;
  try {
    await request('viewer',{id:viewerId,visible});
    if (visible && client.state.authenticated && client.state.connection.status === 'disconnected') client.connect();
    const state=await request('state');
    $('status').textContent=state.error || (state.state==='sleeping'?'Sleeping':visible?(client.connected?'Connected':'Connecting…'):state.agents?'Agent working':'Ready');
  } catch(e) { error(e); }
},2000);

// Small read-only diagnostics for the real-browser verification script.
window.nekoPrototype = {
  state:()=>({visible,controlling:client.controlling,connection:client.state.connection.status,video:client.state.video}),
  async stats(){
    // Do not depend on Neko transport internals for product behavior.
    const video=box.querySelector('video');
    return {videoWidth:video?.videoWidth,videoHeight:video?.videoHeight,frames:video?.getVideoPlaybackQuality?.().totalVideoFrames};
  },
};

const supplied = new URLSearchParams(location.hash.slice(1)).get('key');
if (supplied) {
  history.replaceState(null,'',location.pathname+location.search);
  $('password').value=supplied;
  $('login').requestSubmit();
}
