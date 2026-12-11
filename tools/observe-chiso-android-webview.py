#!/usr/bin/env python3
"""Read the failed signed app's real DOM in a rooted disposable emulator."""
import json
import os
from pathlib import Path
import subprocess
import threading
import time

if os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('CHISO_ANDROID_DTU_SERIAL') != 'emulator-5580':
    raise SystemExit('BLOCKED-Android-observation-boundary')
import frida

serial = os.environ['CHISO_ANDROID_DTU_SERIAL']
adb = str(Path(os.environ['ANDROID_HOME'])/'platform-tools/adb')
temp = Path(os.environ['RUNNER_TEMP'])
work = Path(os.environ['CHISO_ANDROID_DTU_WORK'])
remote = '/data/local/tmp/chiso-190-frida'
server_pid = None
forward = None
session = None
messages = []
captured = False
done = threading.Event()


def device(*args):
    return subprocess.check_output([adb, '-s', serial, *map(str, args)], text=True, stderr=subprocess.STDOUT, timeout=30).strip()


observation = r"""
JSON.stringify((()=>{
  if(location.origin!=='http://127.0.0.1:8340')return {unexpectedOrigin:location.origin};
  function describe(node){
    const style=getComputedStyle(node);
    return {tag:node.tagName,class:node.className,label:node.getAttribute('aria-label'),
      popover:node.getAttribute('popover'),display:style.display,visibility:style.visibility,
      opacity:style.opacity,position:style.position,zIndex:style.zIndex,
      rect:node.getBoundingClientRect().toJSON()};
  }
  const app=document.querySelector('chiso-app,muxterm-app,mux-app');
  const chat=app?.shadowRoot?.querySelector('chiso-sdk-chat,muxterm-sdk-chat');
  const roots=[];
  function collect(root,depth){
    if(depth>4)return;
    roots.push({host:root.host?.tagName||'document',
      children:Array.from(root.children||[]).slice(0,15).map(describe),
      popovers:Array.from(root.querySelectorAll('[popover]')).slice(0,30).map(describe),
      html:root.innerHTML?.slice(0,12000)});
    for(const node of root.querySelectorAll('*')){
      if(node.shadowRoot&&roots.length<35)collect(node.shadowRoot,depth+1);
    }
  }
  if(app)collect(app.shadowRoot||app,0);
  return {url:location.href,readyState:document.readyState,title:document.title,
    body:describe(document.body),bodyHtml:document.body.innerHTML.slice(0,12000),
    appDefined:!!customElements.get(app?.localName||'chiso-app'),
    terminalHook:typeof(window.__chiso||window.__muxterm),
    draftRecovery:{controlled:!!navigator.serviceWorker?.controller,chatId:chat?.sessionId,
      draft:chat?.shadowRoot?.querySelector('textarea[aria-label="Message"]')?.value,
      serverNote:!!chat?.shadowRoot?.textContent.includes('Android recovery content comes from the live server.')},roots};
})())
"""


def message(data, payload):
    messages.append(data)
    if data.get('type') == 'error' or data.get('payload', {}).get('kind') in ('dom', 'error'):
        done.set()


try:
    binary = temp/'chiso-frida/frida-server-16.7.19-android-x86_64'
    if not binary.exists():
        raise RuntimeError('BLOCKED-Android-DOM-observer-dependency: pinned Frida server unavailable')
    device('push', binary, remote)
    device('shell', 'chmod', '700', remote)
    server_pid = int(device('shell', remote+' -l 127.0.0.1:27042 >/data/local/tmp/chiso-190-frida.log 2>&1 </dev/null & echo $!'))
    forward = device('forward', 'tcp:0', 'tcp:27042')
    target = frida.get_device_manager().add_remote_device('127.0.0.1:'+forward)
    deadline = time.monotonic()+20
    while True:
        try:
            target.enumerate_processes()
            break
        except Exception:
            if time.monotonic()>deadline:
                raise
            time.sleep(1)
    pid = int(device('shell', 'pidof', 'io.ampbox.muxterm').split()[0])
    command = device('shell', 'cat', '/proc/'+str(pid)+'/cmdline')
    if command.split('\0')[0] != 'io.ampbox.muxterm':
        raise RuntimeError('refusing a different Android process')
    session = target.attach(pid)
    source = """
Java.perform(()=>{
  const Callback=Java.registerClass({
    name:'io.ampbox.muxterm.ChisoMigrationObservation'+Date.now(),
    implements:[Java.use('android.webkit.ValueCallback')],
    methods:{onReceiveValue(value){send({kind:'dom',value:String(value)});}}
  });
  let found=false;
  Java.choose('io.ampbox.muxterm.MainActivity',{
    onMatch(instance){
      found=true;
      const view=Java.retain(instance.webView.value);
      Java.scheduleOnMainThread(()=>{
        try{view.evaluateJavascript(EXPRESSION,Callback.$new());}
        catch(error){send({kind:'error',error:String(error)});}
      });
      return 'stop';
    },
    onComplete(){if(!found)send({kind:'error',error:'no live app WebView'});}
  });
});
""".replace('EXPRESSION', json.dumps(observation))
    script = session.create_script(source)
    script.on('message', message)
    script.load()
    if not done.wait(25):
        messages.append({'observationTimeout': True})
    (work/'failed-webview-observation.json').write_text(json.dumps(messages, indent=2)+'\n')
    for entry in messages:
        if entry.get('payload', {}).get('kind') == 'dom':
            value = json.loads(entry['payload']['value'])
            if isinstance(value, str):
                value = json.loads(value)
            (work/'failed-webview-dom.json').write_text(json.dumps(value, indent=2)+'\n')
            captured = True
except Exception as error:
    (work/'failed-webview-observer-error.txt').write_text(str(error)+'\n')
    raise
finally:
    if session:
        try: session.detach()
        except Exception: pass
    if server_pid:
        try:
            if device('shell', 'readlink', '/proc/'+str(server_pid)+'/exe') == remote:
                device('shell', 'kill', str(server_pid))
        except Exception:
            pass
    try:
        device('pull', '/data/local/tmp/chiso-190-frida.log', work/'failed-webview-frida-server.log')
    except Exception:
        pass
    if forward:
        device('forward', '--remove', 'tcp:'+forward)

if not captured:
    raise SystemExit(1)
