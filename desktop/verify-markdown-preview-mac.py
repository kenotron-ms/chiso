#!/usr/bin/env python3
"""Observe the actual app's WKWebView; never instrument a distributable build.

Run --instrument before building, --restore immediately after building, and
then run without arguments. All modes refuse a non-disposable Mac runner.
"""
import http.server
import json
import os
from pathlib import Path
import platform
import queue
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time

if os.environ.get('GITHUB_ACTIONS') != 'true' or platform.system() != 'Darwin':
    raise SystemExit('Requires a disposable GitHub Actions Mac runner')

root = Path(__file__).resolve().parent.parent
bridge = root / 'desktop/assets/browser.js'
suffix = '\n' + (root / 'desktop/preview-probe-mac.js').read_text()
if len(sys.argv) > 1:
    text = bridge.read_text()
    if sys.argv[1] == '--instrument':
        if suffix in text:
            raise SystemExit('Build already instrumented; reconcile before retrying')
        bridge.write_text(text + suffix)
    elif sys.argv[1] == '--restore':
        if not text.endswith(suffix):
            raise SystemExit('Expected exact instrumentation suffix')
        bridge.write_text(text[:-len(suffix)])
    else:
        raise SystemExit('Unknown mode')
    raise SystemExit(0)

commands = queue.Queue()
receipts = {}
condition = threading.Condition()

class Collector(http.server.BaseHTTPRequestHandler):
    def reply(self, value):
        payload = json.dumps(value).encode()
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        try:
            self.reply(commands.get_nowait())
        except queue.Empty:
            self.reply({})

    def do_POST(self):
        row = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        with condition:
            receipts[row['id']] = row
            condition.notify_all()
        self.reply({})

    def log_message(self, *_args):
        pass

class Server(http.server.ThreadingHTTPServer):
    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address

server = Server(('127.0.0.1', 8379), Collector)
threading.Thread(target=server.serve_forever, daemon=True).start()
sequence = 0

def js(source, timeout=45):
    global sequence
    sequence += 1
    identity = sequence
    commands.put({'id': identity, 'source': source})
    with condition:
        if not condition.wait_for(lambda: identity in receipts, timeout):
            raise TimeoutError(f'Native observation {identity} has no receipt; do not replay mutations')
        row = receipts[identity]
    if 'error' in row:
        raise AssertionError(row)
    return row.get('value')

def wait_for(label, check, timeout=45):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(.2)
    raise AssertionError(f'Timed out: {label}')

home = Path(tempfile.mkdtemp(prefix='mp-', dir='/tmp'))
support = home / 'Library/Application Support/muxterm-desktop'
data = support / 'local/data'
chat_dir = data / 'muxterm/sdk-chat'
chat_dir.mkdir(parents=True)
chat_id = 'a' * 32
readme = home / 'README.md'
lines = ['# Android UML project guide', '', 'Small Markdown width observation.', '']
for index in range(12):
    lines += [f'## Step {index + 1}', '',
              'Install dependencies, build the application, and inspect the running preview. '
              'Keep the editor draft and useful reading position while changing the window width. '
              'A longer wrapped paragraph exercises line reflow and the chunk containment boundary. '
              'The text must remain visible when the utility divider moves in either direction.',
              '', '```sh', f'echo "preview verification section {index + 1}"', '```', '',
              '- Check readable content at narrow and wide viewer sizes.']
readme.write_text('\n'.join(lines))
(chat_dir / f'{chat_id}.json').write_text(json.dumps({
    'id':chat_id, 'projectPath':str(home), 'title':'Markdown preview observation',
    'harness':'codex', 'state':'done', 'createdAt':'2026-12-11T00:00:00Z',
}))
(chat_dir / f'{chat_id}.ndjson').write_text(json.dumps({
    'type':'assistant.delta', 'sessionId':chat_id, 'at':'2026-12-11T00:00:00Z',
    'itemId':'preview-reference', 'text':f'Read [README.md]({readme}).',
}) + '\n')
(support / 'settings.json').write_text(json.dumps({'keepSessionsOnQuit':False}))
captures = Path(os.environ['RUNNER_TEMP']) / 'markdown-preview-captures'
captures.mkdir(exist_ok=True)
bundle = root / 'desktop/bin/Muxterm.app'
helper = home / 'window-probe'
focus = home / 'focus-probe'
subprocess.run(['xcrun','swiftc',str(root/'desktop/preview-window-mac.swift'),'-o',str(helper)],check=True)
subprocess.run(['xcrun','swiftc',str(root/'desktop/verify-browser-focus-mac.swift'),'-o',str(focus)],check=True)
display = json.loads(subprocess.check_output([helper,'wide-display'],text=True))
(captures/'display.json').write_text(json.dumps(display,indent=2)+'\n')
log = captures / 'native.log'
subprocess.run(['open','-n','--env',f'HOME={home}','--env',f'XDG_DATA_HOME={data}',
                '--stdout',str(log),'--stderr',str(log),'-a',str(bundle)],check=True)
results = []
prefix = 'const q=window.__previewProbe.q; const c=q("chiso-sdk-chat"); const u=q("chiso-sdk-utility");'

def measure(label):
    time.sleep(.35)
    window = json.loads(subprocess.check_output([helper,'info'],text=True))
    subprocess.run(['screencapture','-x','-l',str(window['windowID']),str(captures/f'{label}-before-layout.png')],check=True)
    result = js(prefix + '''
      const v=u.querySelector('.viewer-body'), d=v.querySelector('chiso-markdown-document');
      const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};
      return {ua:navigator.userAgent, viewport:[innerWidth,innerHeight],width:u.clientWidth,
        body:rect(v),scrollTop:v.scrollTop,scrollHeight:v.scrollHeight,document:rect(d),
        sourceLength:d.source.length,sourceLines:d.source.split('\\n').length,
        chunks:[...d.querySelectorAll('chiso-markdown-chunk')].map(e=>({rect:rect(e),
          textLength:e.textContent.length,visibility:getComputedStyle(e).visibility,
          contentVisibility:getComputedStyle(e).contentVisibility})),
        visibleText:[...d.querySelectorAll('.md-h,.md-p')].filter(e=>{
          const r=e.getBoundingClientRect(),b=v.getBoundingClientRect();return r.bottom>b.top&&r.top<b.bottom;
        }).map(e=>e.textContent.slice(0,80))};
    ''')
    result['label'] = label
    window = json.loads(subprocess.check_output([helper,'info'],text=True))
    subprocess.run(['screencapture','-x','-l',str(window['windowID']),str(captures/f'{label}.png')],check=True)
    results.append(result)
    (captures/'geometry.json').write_text(json.dumps(results,indent=2)+'\n')
    print(json.dumps(result),flush=True)
    if not result['visibleText']:
        override = js(prefix + '''
          const v=u.querySelector('.viewer-body'), d=v.querySelector('chiso-markdown-document');
          const b=v.getBoundingClientRect(); const source=d.source; const top=v.scrollTop;
          let activated=0;
          for(const chunk of d.querySelectorAll('chiso-markdown-chunk')) {
            const r=chunk.getBoundingClientRect();
            if(r.bottom>b.top && r.top<b.bottom) {chunk.style.contentVisibility='visible';activated++;}
          }
          await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
          return {activated,sourceUnchanged:d.source===source,scrollBefore:top,scrollAfter:v.scrollTop,
            visibleText:[...d.querySelectorAll('.md-h,.md-p')].filter(e=>{
              const r=e.getBoundingClientRect();return r.bottom>b.top&&r.top<b.bottom;
            }).map(e=>e.textContent.slice(0,80))};
        ''')
        result['activeChunkOverride'] = override
        subprocess.run(['screencapture','-x','-l',str(window['windowID']),str(captures/f'{label}-active-chunk-override.png')],check=True)
        (captures/'geometry.json').write_text(json.dumps(results,indent=2)+'\n')
        print('Active-chunk override:',json.dumps(override),flush=True)
        js(prefix+'for(const e of u.querySelectorAll("chiso-markdown-chunk"))e.style.removeProperty("content-visibility");return true')

try:
    js('return {ready:!!document.querySelector("chiso-app"),ua:navigator.userAgent}')
    wait_for('native Terminal button', lambda: subprocess.run([focus,'has-control','Terminal'],capture_output=True).returncode==0)
    subprocess.run([focus,'press','Terminal'],check=True)
    def daemon_ready():
        for path in (support/'local/runtime').glob('*/sessiond.sock'):
            try:
                with socket.socket(socket.AF_UNIX) as connection:
                    connection.settimeout(1)
                    connection.connect(str(path))
                return str(path)
            except OSError:
                pass
        return False
    daemon = wait_for('real native sessiond', daemon_ready)
    js(f'location.hash="#chat={chat_id}"; return true')
    wait_for('seeded chat', lambda: js(prefix + f'return c?.sessionId==="{chat_id}"'))
    js(prefix + f'await c.navigateUI("file",undefined,undefined,{json.dumps(str(readme))});return true')
    wait_for('loaded Markdown', lambda: js(prefix+'return !!u?.querySelector("chiso-markdown-chunk .md-h")'))
    subprocess.run([helper,'resize','1943','1107'],check=True)
    for position in [0,.5,1]:
        js(prefix+f'const v=u.querySelector(".viewer-body");v.scrollTop=(v.scrollHeight-v.clientHeight)*{position};return true')
        for width in [440,700,820,880,920,1000,700,440]:
            js(prefix+f'c.drawerWidth={width};c.requestUpdate();await c.updateComplete;return true')
            measure(f'scroll-{position}-width-{width}-{len(results)}')
    js(prefix+'c.setPaneMode("preview");await c.updateComplete;return true')
    measure('full-viewer')
    js(prefix+'c.setPaneMode("chat");await c.updateComplete;c.setPaneMode("split");await c.updateComplete;return true')
    measure('hidden-reveal')
    (captures/'environment.json').write_text(json.dumps({'sessiondSocket':daemon,'home':str(home),
        'platform':platform.platform(),'readmeBytes':readme.stat().st_size,
        'instrumentedBuildOnly':True},indent=2)+'\n')
finally:
    (captures/'receipts.json').write_text(json.dumps(receipts,indent=2)+'\n')
    # Only the disposable CI app is quit. No host service is installed or touched.
    subprocess.run(['osascript','-e','tell application id "io.ampbox.muxterm.desktop" to quit'],timeout=20)
    server.shutdown()
