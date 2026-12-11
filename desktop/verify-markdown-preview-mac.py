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
# Keep HOME short for Darwin sockets, but use canonical file citations so the
# existing no-symlink write guard does not reject macOS's /tmp -> /private/tmp.
fixture_project = home.resolve()
readme = fixture_project / 'README.md'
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
long_file = fixture_project / 'long.md'
long_file.write_text('\n\n'.join(
    f'## Long section {index + 1}\n\n' + ('A wrapped paragraph with **emphasis** and a local preview. ' * 10)
    + '\n\n| Name | Value |\n| --- | --- |\n| Width | Readable |\n\n```text\n' + ('long code line ' * 40) + '\n```'
    for index in range(240)))
(chat_dir / f'{chat_id}.json').write_text(json.dumps({
    'id':chat_id, 'projectPath':str(fixture_project), 'title':'Markdown preview observation',
    'harness':'codex', 'state':'done', 'createdAt':'2026-12-11T00:00:00Z',
}))
(chat_dir / f'{chat_id}.ndjson').write_text(json.dumps({
    'type':'assistant.delta', 'sessionId':chat_id, 'at':'2026-12-11T00:00:00Z',
    'itemId':'preview-reference', 'text':f'Read [README.md]({readme}) and [long.md]({long_file}).',
}) + '\n')
(support / 'settings.json').write_text(json.dumps({'keepSessionsOnQuit':False}))
captures = Path(os.environ['RUNNER_TEMP']) / 'markdown-preview-captures'
phase = os.environ.get('CHISO_PREVIEW_PHASE', '')
if phase:
    if phase not in ('auto-visibility-control', 'candidate'):
        raise SystemExit('Unknown native observation phase')
    captures /= phase
captures.mkdir(parents=True,exist_ok=True)
bundle = root / 'desktop/bin/Muxterm.app'
helper = home / 'window-probe'
focus = home / 'focus-probe'
subprocess.run(['xcrun','swiftc',str(root/'desktop/preview-window-mac.swift'),'-o',str(helper)],check=True)
subprocess.run(['xcrun','swiftc',str(root/'desktop/verify-browser-focus-mac.swift'),'-o',str(focus)],check=True)
display = json.loads(subprocess.check_output([helper,'wide-display'],text=True))
display['afterHelperExit'] = wait_for('session-wide native display mode', lambda:
    (lambda value: value if value['width'] >= 1600 else None)(
        json.loads(subprocess.check_output([helper,'display-info'],text=True))))
(captures/'display.json').write_text(json.dumps(display,indent=2)+'\n')
log = captures / 'native.log'
subprocess.run(['open','-n','--env',f'HOME={home}','--env',f'XDG_DATA_HOME={data}',
                '--stdout',str(log),'--stderr',str(log),'-a',str(bundle)],check=True)
results = []
failures = []
expect_readable = os.environ.get('CHISO_PREVIEW_EXPECT_READABLE') == '1'
prefix = 'const q=window.__previewProbe.q; const c=q("chiso-sdk-chat"); const u=q("chiso-sdk-utility");'

def apply_visibility_control():
    if os.environ.get('CHISO_PREVIEW_FORCE_AUTO') != '1':
        return
    js(prefix+'''const root=u.getRootNode();let style=root.querySelector('#native-auto-visibility-control');
      if(!style){style=document.createElement('style');style.id='native-auto-visibility-control';
        if(root instanceof Document)root.head.append(style);else root.append(style);}
      // Restore the original chunk contract, including implicit containment.
      style.textContent='chiso-sdk-utility chiso-markdown-chunk { content-visibility:auto !important; contain:none !important; }';
      const cv=getComputedStyle(u.querySelector('chiso-markdown-chunk')).contentVisibility;
      if(cv!=='auto')throw new Error('Automatic-visibility control did not apply');return true;''')

def measure(label, expected_width=None):
    time.sleep(.35)
    window = json.loads(subprocess.check_output([helper,'info'],text=True))
    subprocess.run(['screencapture','-x','-o','-l',str(window['windowID']),str(captures/f'{label}-before-layout.png')],check=True)
    result = js(prefix + '''
      const v=u.querySelector('.viewer-body'), d=v.querySelector('chiso-markdown-document');
      const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};
      return {ua:navigator.userAgent, viewport:[innerWidth,innerHeight],width:u.clientWidth,
        body:rect(v),scrollTop:v.scrollTop,scrollHeight:v.scrollHeight,document:rect(d),
        sourceLength:d.source.length,sourceLines:d.source.split('\\n').length,
        totalChunks:d.chunks.length,renderedChunks:d.visibleChunks,
        parseError:d.error,parsing:d.parsing,sameDocument:d===window.__nativeOriginalDocument,
        sameParsedChunks:d.chunks===window.__nativeOriginalChunks,sameSource:d.source===window.__nativeOriginalSource,
        compact:u.hasAttribute('compact-files'),
        chunks:[...d.querySelectorAll('chiso-markdown-chunk')].map(e=>({rect:rect(e),
          textLength:e.textContent.length,visibility:getComputedStyle(e).visibility,
          contentVisibility:getComputedStyle(e).contentVisibility,contain:getComputedStyle(e).contain,
          active:e.hasAttribute('data-preview-visible'),inlineStyle:e.getAttribute('style'),
          firstBlock:e.firstElementChild ? {rect:rect(e.firstElementChild),
            display:getComputedStyle(e.firstElementChild).display,connected:e.firstElementChild.isConnected} : null})),
        visibleText:[...d.querySelectorAll('.md-h,.md-p')].filter(e=>{
          const r=e.getBoundingClientRect(),b=v.getBoundingClientRect(),c=e.closest('chiso-markdown-chunk').getBoundingClientRect();
          return r.height>0&&c.bottom>b.top&&c.top<b.bottom&&r.bottom>b.top&&r.top<b.bottom;
        }).map(e=>e.textContent.slice(0,80))};
    ''')
    result['label'] = label
    body = result['body']
    result['paint'] = json.loads(subprocess.check_output([helper,'paint',str(captures/f'{label}-before-layout.png'),
        *[str(body[key]) for key in ('x','y','width','height')],*[str(value) for value in result['viewport']]],text=True))
    if result['paint']['inkPixels'] < 20:
        failures.append(f'{label}: native viewport has no readable paint')
    if expected_width is not None:
        result['requestedWidth'] = expected_width
        if abs(result['width'] - expected_width) > 2:
            failures.append(f'{label}: native divider did not reach {expected_width}')
    if label.startswith(('visibility-only','scroll-','file-browser-')) or label in ('full-viewer','hidden-reveal'):
        if not result['sameDocument'] or not result['sameParsedChunks'] or not result['sameSource']:
            failures.append(f'{label}: original loaded Markdown was replaced or reparsed')
    window = json.loads(subprocess.check_output([helper,'info'],text=True))
    subprocess.run(['screencapture','-x','-l',str(window['windowID']),str(captures/f'{label}.png')],check=True)
    results.append(result)
    (captures/'geometry.json').write_text(json.dumps(results,indent=2)+'\n')
    print(json.dumps(result),flush=True)
    if not result['visibleText'] or result['paint']['inkPixels'] < 20:
        failures.append(label)
        override = js(prefix + '''
          const v=u.querySelector('.viewer-body'), d=v.querySelector('chiso-markdown-document');
          const b=v.getBoundingClientRect(); const source=d.source; const top=v.scrollTop;
          let activated=0;
          for(const chunk of d.querySelectorAll('chiso-markdown-chunk')) {
            const r=chunk.getBoundingClientRect();
            if(r.bottom>b.top && r.top<b.bottom) {
              chunk.style.setProperty('content-visibility','visible','important');
              chunk.style.setProperty('contain','layout style paint','important');activated++;
            }
          }
          await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
          return {activated,sourceUnchanged:d.source===source,scrollBefore:top,scrollAfter:v.scrollTop,
            computed:[...d.querySelectorAll('chiso-markdown-chunk')].map(e=>({style:e.getAttribute('style'),
              cv:getComputedStyle(e).contentVisibility,contain:getComputedStyle(e).contain,
              childHeight:e.firstElementChild?.getBoundingClientRect().height})),
            visibleText:[...d.querySelectorAll('.md-h,.md-p')].filter(e=>{
              const r=e.getBoundingClientRect();return r.height>0&&r.bottom>b.top&&r.top<b.bottom;
            }).map(e=>e.textContent.slice(0,80))};
        ''')
        result['activeChunkOverride'] = override
        subprocess.run(['screencapture','-x','-l',str(window['windowID']),str(captures/f'{label}-active-chunk-override.png')],check=True)
        (captures/'geometry.json').write_text(json.dumps(results,indent=2)+'\n')
        print('Active-chunk override:',json.dumps(override),flush=True)
        js(prefix+'for(const e of u.querySelectorAll("chiso-markdown-chunk")){e.style.removeProperty("content-visibility");e.style.removeProperty("contain");}return true')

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
    (captures/'environment.json').write_text(json.dumps({'sessiondSocket':daemon,'home':str(home),
        'platform':platform.platform(),'readmeBytes':readme.stat().st_size,
        'instrumentedBuildOnly':True},indent=2)+'\n')
    js(f'location.hash="#chat={chat_id}"; return true')
    wait_for('seeded chat', lambda: js(prefix + f'return c?.sessionId==="{chat_id}"'))
    js(prefix + '''const link=q('.md-file-link');
      if(!link)throw new Error('Native file reference did not render');link.click();return true;''')
    wait_for('loaded Markdown', lambda: js(prefix+'return !!u?.querySelector("chiso-markdown-chunk .md-h")'))
    response = js(prefix+'''const d=u.querySelector('chiso-markdown-document');
      const response=await fetch(u.endpoint('file',u.selected),{cache:'no-store'});const file=await response.json();
      window.__nativeOriginalDocument=d;window.__nativeOriginalChunks=d.chunks;window.__nativeOriginalSource=d.source;
      return {status:response.status,kind:file.kind,bytes:file.size,sourceMatches:file.text===d.source,
        revisionPresent:!!file.revision,cacheControl:response.headers.get('Cache-Control')};''')
    (captures/'file-response.json').write_text(json.dumps(response,indent=2)+'\n')
    if response['status']!=200 or not response['sourceMatches']:
        raise AssertionError(f'Native initial file response invalid: {response}')
    apply_visibility_control()
    js('await document.fonts.ready;return true')
    subprocess.run([helper,'resize','1943','1107'],check=True)
    wait_for('native expanded viewport',lambda:js('return innerWidth>=1600'))
    subprocess.run([focus,'hide-sidebar'],check=True)
    wait_for('native space for a 1000px drawer',lambda:js(prefix+'return c.widthLimits().available>=1480'))
    def drag_width(width):
        divider = js(prefix+'''const r=c.shadowRoot.querySelector('.drawer-resizer').getBoundingClientRect();
          const layout=c.shadowRoot.querySelector('.layout').getBoundingClientRect();
          return {x:r.x+.5,y:r.y+Math.min(250,r.height/2),right:layout.right};''')
        subprocess.run([helper,'drag',str(divider['x']),str(divider['y']),str(divider['right']-width)],check=True)
    # Isolate visibility from the reading-anchor correction before exercising
    # the complete product behavior below. This uses the same native divider.
    js(prefix+'''const d=u.querySelector('chiso-markdown-document');
      d.resizeObserver?.disconnect();d.position=undefined;return true;''')
    for width in [700,768,880]:
        drag_width(width)
        js(prefix+'const v=u.querySelector(".viewer-body");v.scrollTop=(v.scrollHeight-v.clientHeight)/2;return true')
        measure(f'visibility-only-width-{width}',width)
    js(prefix+'''const d=u.querySelector('chiso-markdown-document');
      if(d.resizeObserver&&d.scrollRoot)d.resizeObserver.observe(d.scrollRoot);return true;''')
    for position in [0,.5,1]:
        js(prefix+f'const v=u.querySelector(".viewer-body");v.scrollTop=(v.scrollHeight-v.clientHeight)*{position};return true')
        for width in [700,767,768,769,820,880,1000,700]:
            drag_width(width)
            measure(f'scroll-{position}-width-{width}-{len(results)}', width)
    drag_width(880)
    js(prefix+'''const button=u.querySelector('chiso-ui-button[accessible-label="Show file browser"]');
      if(!button)throw new Error('Native file browser toggle missing');button.click();return true;''')
    js(prefix+'''const d=u.querySelector('chiso-markdown-document');d.resizeObserver?.disconnect();d.position=undefined;
      const v=u.querySelector('.viewer-body');v.scrollTop=(v.scrollHeight-v.clientHeight)/2;return true;''')
    for width in [700,767,768,820,880,700]:
        drag_width(width)
        measure(f'file-browser-width-{width}',width)
    js(prefix+'''const d=u.querySelector('chiso-markdown-document');
      if(d.resizeObserver&&d.scrollRoot)d.resizeObserver.observe(d.scrollRoot);return true;''')
    drag_width(880)
    js(prefix+'''const button=u.querySelector('chiso-ui-button[accessible-label="Hide file browser"]');
      if(!button)throw new Error('Native file browser close toggle missing');button.click();return true;''')
    measure('file-browser-closed')
    js(prefix+'c.setPaneMode("preview");await c.updateComplete;return true')
    measure('full-viewer')
    js(prefix+'c.setPaneMode("chat");await c.updateComplete;c.setPaneMode("split");await c.updateComplete;return true')
    measure('hidden-reveal')
    js(prefix+'c.setPaneMode("split");await c.updateComplete;u.querySelector(".markdown-actions chiso-ui-button").click();return true')
    wait_for('native source editor', lambda: js(prefix+'return !!u.querySelector("chiso-monaco-source")?.editor?.getVisibleRanges().length'))
    typing_offset = js(prefix+'''const e=u.querySelector('chiso-monaco-source');e.editor.setPosition({lineNumber:100,column:1});
      e.editor.revealLineInCenter(100);e.editor.focus();return e.model.getOffsetAt(e.editor.getPosition());''')
    original_text = readme.read_text()
    subprocess.run([helper,'type-text','Work249 native draft marker'],check=True)
    wait_for('native typed draft', lambda: js(prefix+'return !!u.fileDraft?.text.includes("Work249 native draft marker")'))
    before = js(prefix+'''const e=u.querySelector('chiso-monaco-source');return {
      cursor:e.editor.getPosition(),scroll:e.editor.getScrollTop(),text:e.model.getValue()};''')
    expected_text = original_text[:typing_offset] + 'Work249 native draft marker' + original_text[typing_offset:]
    if before['text'] != expected_text:
        failures.append('native typing changed unrelated source text')
    js(prefix+'u.querySelector(".markdown-actions chiso-ui-button").click();return true')
    wait_for('native unsaved draft preview', lambda: js(prefix+'return !!u.querySelector("chiso-markdown-document")?.source.includes("Work249 native draft marker")'))
    measure('native-unsaved-preview')
    js(prefix+'u.querySelector(".markdown-actions chiso-ui-button").click();return true')
    wait_for('native source return', lambda: js(prefix+'return !!u.querySelector("chiso-monaco-source")?.editor'))
    after = js(prefix+'''const e=u.querySelector('chiso-monaco-source');return {
      cursor:e.editor.getPosition(),scroll:e.editor.getScrollTop(),text:e.model.getValue()};''')
    draft_result = {'cursorBefore':before['cursor'],'cursorAfter':after['cursor'],
                    'scrollBefore':before['scroll'],'scrollAfter':after['scroll'],'textPreserved':before['text']==after['text']}
    (captures/'source-roundtrip.json').write_text(json.dumps(draft_result,indent=2)+'\n')
    if before != after:
        failures.append('native source cursor/scroll/text roundtrip')
    js(prefix+'u.querySelectorAll(".markdown-actions chiso-ui-button")[1].click();return true')
    def fixture_saved():
        state = js(prefix+'''return {draft:!!u.fileDraft,errors:[...u.fileSaveErrors.values()],
          loaded:!!u.artifact?.text.includes('Work249 native draft marker'),
          editorReady:!!u.querySelector('chiso-monaco-source')?.editor};''')
        if state['errors']:
            raise AssertionError(f'Native fixture save rejected: {state}')
        return not state['draft'] and state['loaded'] and state['editorReady']
    wait_for('native fixture saved',fixture_saved)
    if readme.read_text() != after['text']:
        failures.append('native fixture save contents')
    js(prefix+'u.querySelector(".markdown-actions chiso-ui-button").click();return true')
    wait_for('saved native preview', lambda: js(prefix+'return !!u.querySelector("chiso-markdown-document")?.source.includes("Work249 native draft marker")'))
    time.sleep(.3)
    reload_before = js(prefix+'const d=u.querySelector("chiso-markdown-document");return d.position || null')
    js('window.__nativePreviewReloadMarker=true;setTimeout(()=>location.reload(),500);return true')
    time.sleep(1)
    wait_for('native page reloaded',lambda:js(prefix+'return !window.__nativePreviewReloadMarker && !!u?.querySelector("chiso-markdown-chunk")'))
    subprocess.run([focus,'hide-sidebar'],check=True)
    wait_for('native drawer space after reload',lambda:js(prefix+'return c.widthLimits().available>=1480'))
    apply_visibility_control()
    measure('native-saved-reload')
    reload_after = js(prefix+'return u.querySelector("chiso-markdown-document").position || null')
    if reload_before and (not reload_after or (not (reload_before['atEnd'] and reload_after['atEnd']) and
            any(reload_before[key]!=reload_after[key] for key in ('chunk','block')))):
        failures.append('native saved preview reload anchor')
    js(prefix+'u.querySelector(".markdown-actions chiso-ui-button").click();return true')
    wait_for('native editor after reload',lambda:js(prefix+'return !!u.querySelector("chiso-monaco-source")?.editor?.getVisibleRanges().length'))
    editor_reload = js(prefix+'''const e=u.querySelector('chiso-monaco-source');return {
      cursor:e.editor.getPosition(),scroll:e.editor.getScrollTop(),text:e.model.getValue(),
      cursorVisible:e.editor.getVisibleRanges().some(range=>range.startLineNumber<=e.editor.getPosition().lineNumber&&
        range.endLineNumber>=e.editor.getPosition().lineNumber)};''')
    draft_result['reloadCursor'] = editor_reload['cursor']
    draft_result['reloadScroll'] = editor_reload['scroll']
    if editor_reload['cursor'] != after['cursor'] or editor_reload['text'] != after['text'] or not editor_reload['cursorVisible']:
        failures.append('native saved source reload state')
    (captures/'source-roundtrip.json').write_text(json.dumps(draft_result,indent=2)+'\n')
    js(prefix+'''const link=[...c.shadowRoot.querySelectorAll('.md-file-link')].find(link=>link.textContent.includes('long.md'));
      if(!link)throw new Error('Native long-file reference missing');link.click();return true;''')
    wait_for('native worker-parsed long document',lambda:js(prefix+'''const d=u.querySelector('chiso-markdown-document');
      return !!d && d.source.length>131072 && !d.parsing && d.chunks.length>4 && d.visibleChunks>=4;'''))
    measure('native-long-initial')
    initial_long = js(prefix+'const d=u.querySelector("chiso-markdown-document");return {rendered:d.visibleChunks,total:d.chunks.length}')
    if initial_long['rendered'] != 4:
        failures.append('native long document was not initially batched')
    for width in [767,768,880]:
        drag_width(width)
        measure(f'native-long-width-{width}',width)
    js(prefix+'const v=u.querySelector(".viewer-body");v.scrollTop=v.scrollHeight;return true')
    wait_for('native next long-document batch',lambda:js(prefix+'return u.querySelector("chiso-markdown-document").visibleChunks>4'))
    measure('native-long-next-batch')
    final_long = js(prefix+'const d=u.querySelector("chiso-markdown-document");return {rendered:d.visibleChunks,total:d.chunks.length}')
    if final_long['rendered'] >= final_long['total']:
        failures.append('native long document rendered all chunks eagerly')
    batches = [initial_long,final_long]
    for _ in range(20):
        if batches[-1]['rendered'] == batches[-1]['total']:
            break
        js(prefix+'const v=u.querySelector(".viewer-body");v.scrollTop=v.scrollHeight;return true')
        time.sleep(.2)
        batches.append(js(prefix+'const d=u.querySelector("chiso-markdown-document");return {rendered:d.visibleChunks,total:d.chunks.length}'))
    long_end = None
    for _ in range(5):
        js(prefix+'const v=u.querySelector(".viewer-body");v.scrollTop=v.scrollHeight;return true')
        time.sleep(.2)
        long_end = js(prefix+'''const d=u.querySelector('chiso-markdown-document');
          const last=[...d.querySelectorAll('.md-h')].at(-1),r=last.getBoundingClientRect(),b=d.closest('.viewer-body').getBoundingClientRect();
          return {heading:last.textContent,visible:r.height>0&&r.bottom>b.top&&r.top<b.bottom};''')
        if long_end['visible']:
            break
    measure('native-long-end')
    if not long_end['visible'] or long_end['heading'] != 'Long section 240':
        failures.append('native long-document end was not readable')
    (captures/'long-batches.json').write_text(json.dumps({'initial':initial_long,'afterScroll':final_long,'batches':batches,'end':long_end},indent=2)+'\n')
    js(prefix+'''const link=[...c.shadowRoot.querySelectorAll('.md-file-link')].find(link=>link.textContent.includes('README.md'));
      if(!link)throw new Error('Native README reference missing');link.click();return true;''')
    wait_for('native saved file loaded after long document',lambda:js(prefix+'''return !!(
      u.querySelector('chiso-markdown-document')?.source.includes('Work249 native draft marker') ||
      u.querySelector('chiso-monaco-source')?.source.includes('Work249 native draft marker'));'''))
    js(prefix+'if(u.fileMode==="source")u.querySelector(".markdown-actions chiso-ui-button").click();return true')
    wait_for('native saved file returned',lambda:js(prefix+'return u.querySelector("chiso-markdown-document")?.source.includes("Work249 native draft marker")'))
    measure('native-return-from-long')
    js(prefix+f'await u.showCitation({json.dumps(str(readme))},12,u.fileContext);return true')
    wait_for('native line citation',lambda:js(prefix+'return !!u.querySelector("chiso-monaco-source")?.editor?.getVisibleRanges().length'))
    warm_citation = js(prefix+'return u.querySelector("chiso-monaco-source").editor.getPosition()')
    js(prefix+'''const e=u.querySelector('chiso-monaco-source');e.editor.setPosition({lineNumber:100,column:1});
      e.editor.revealLineInCenter(100);return true;''')
    js(prefix+f'await u.showFile({json.dumps(str(long_file))});return true')
    wait_for('native preview before cold citation',lambda:js(prefix+'return !!u.querySelector("chiso-markdown-chunk")'))
    js('window.__nativeCitationReloadMarker=true;setTimeout(()=>location.reload(),500);return true')
    time.sleep(1)
    wait_for('native cold-citation page',lambda:js(prefix+'return !window.__nativeCitationReloadMarker && !!u?.querySelector("chiso-markdown-chunk")'))
    cold_state = js(prefix+f'''await u.showCitation({json.dumps(str(readme))},12,u.fileContext);
      const e=u.querySelector('chiso-monaco-source');return {{editorReady:!!e?.editor,targetLine:e?.line}};''')
    wait_for('native cold citation editor',lambda:js(prefix+'return !!u.querySelector("chiso-monaco-source")?.editor?.getVisibleRanges().length'))
    cold_citation = js(prefix+'return u.querySelector("chiso-monaco-source").editor.getPosition()')
    js(prefix+'''const e=u.querySelector('chiso-monaco-source');e.editor.setPosition({lineNumber:100,column:1});
      e.editor.revealLineInCenter(100);u.querySelector('.markdown-actions chiso-ui-button').click();return true;''')
    wait_for('native citation preview',lambda:js(prefix+'return !!u.querySelector("chiso-markdown-chunk")'))
    apply_visibility_control()
    js(prefix+'u.querySelector(".markdown-actions chiso-ui-button").click();return true')
    wait_for('native citation mode return',lambda:js(prefix+'return !!u.querySelector("chiso-monaco-source")?.editor?.getVisibleRanges().length'))
    citation_mode_return = js(prefix+'return u.querySelector("chiso-monaco-source").editor.getPosition()')
    citation_result = {'warm':warm_citation,'coldStart':cold_state,'cold':cold_citation,'modeReturn':citation_mode_return}
    (captures/'line-citations.json').write_text(json.dumps(citation_result,indent=2)+'\n')
    if warm_citation['lineNumber']!=12 or cold_citation['lineNumber']!=12 or citation_mode_return['lineNumber']!=100:
        failures.append('native explicit citation/cursor restoration ordering')
    js(prefix+'u.querySelector(".markdown-actions chiso-ui-button").click();return true')
    wait_for('native final citation preview',lambda:js(prefix+'return !!u.querySelector("chiso-markdown-chunk")'))
    measure('native-citation-preview')
    js('''const saved=await fetch('/api/config',{method:'PATCH',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({theme:{mode:'light'}})});
      if(!saved.ok)throw new Error('Fixture light theme failed '+saved.status+': '+await saved.text());return true;''')
    wait_for('native light palette',lambda:js('return document.documentElement.dataset.appMode==="light"'))
    measure('native-light-saved-preview')
    (captures/'environment.json').write_text(json.dumps({'sessiondSocket':daemon,'home':str(home),
        'platform':platform.platform(),'readmeBytes':readme.stat().st_size,
        'instrumentedBuildOnly':True},indent=2)+'\n')
    (captures/'result.json').write_text(json.dumps({'expectReadable':expect_readable,'failures':failures,
        'status':'failed' if failures else 'passed'},indent=2)+'\n')
    if expect_readable and failures:
        raise AssertionError(f'Native preview verification failed: {failures}')
except BaseException as error:
    last_state = None
    try:
        last_state = js(prefix+'''return {selected:u?.selected,viewport:[innerWidth,innerHeight],
          draftPresent:!!u?.fileDraft,saveErrors:u?.fileSaveErrors?[...u.fileSaveErrors.values()]:[],
          draftRevisionMatches:!!u?.fileDraft&&u.fileDraft.revision===u.artifact?.revision,
          mode:u?.fileMode,focusedTag:u?.getRootNode().activeElement?.tagName};''',timeout=5)
        window = json.loads(subprocess.check_output([helper,'info'],text=True))
        subprocess.run(['screencapture','-x','-o','-l',str(window['windowID']),str(captures/'failure.png')],check=True)
    except Exception:
        pass
    (captures/'result.json').write_text(json.dumps({'expectReadable':expect_readable,'failures':failures,
        'status':'failed','error':str(error),'errorType':type(error).__name__,'lastState':last_state},indent=2)+'\n')
    raise
finally:
    (captures/'receipts.json').write_text(json.dumps(receipts,indent=2)+'\n')
    # Only the disposable CI app is quit. No host service is installed or touched.
    subprocess.run(['osascript','-e','tell application id "io.ampbox.muxterm.desktop" to quit'],timeout=20)
    server.shutdown()
    server.server_close()
