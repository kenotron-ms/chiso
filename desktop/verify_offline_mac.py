"""Cold transport refusal and online draft recovery on a disposable Mac runner."""

import http.client
import http.server
import json
import os
import socket
import socketserver
import subprocess
import threading
import time
from urllib.parse import urlsplit


def offline_proxy(server_url):
    if os.environ.get('GITHUB_ACTIONS') != 'true':
        raise RuntimeError('Native offline verification requires a disposable runner')
    state = {'offline': False, 'dropped': 0, 'documents': 0}

    class Proxy(http.server.BaseHTTPRequestHandler):
        def relay(self):
            if state['offline']:
                state['dropped'] += 1
                self.close_connection = True
                try: self.connection.shutdown(socket.SHUT_RDWR)
                except OSError: pass
                self.connection.close()
                return
            path = urlsplit(self.path).path
            if path == '/ws' or path.endswith('/events'):
                self.send_error(503, 'Streaming disabled in this read-only fixture')
                return
            handoff = server_url.read_text().strip()
            target = urlsplit(json.loads(handoff)['url'] if handoff.startswith('{') else handoff)
            if target.scheme != 'http' or target.hostname not in ('localhost', '127.0.0.1') or not target.port:
                raise RuntimeError('Refusing a non-loopback fixture backend')
            connection = http.client.HTTPConnection(target.hostname, target.port, timeout=15)
            try:
                body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
                headers = {key: value for key, value in self.headers.items()
                           if key.lower() not in ('connection', 'transfer-encoding', 'content-length')}
                connection.request(self.command, self.path, body=body, headers=headers)
                response = connection.getresponse()
                payload = response.read()
                if path == '/' and response.status == 200: state['documents'] += 1
                self.send_response(response.status)
                for key, value in response.getheaders():
                    if key.lower() not in ('connection', 'transfer-encoding', 'content-length'):
                        self.send_header(key, value)
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            finally:
                connection.close()

        do_GET = relay
        do_HEAD = relay
        do_POST = relay

        def log_message(self, *_args): pass

    class ProxyServer(http.server.ThreadingHTTPServer):
        def server_bind(self):
            socketserver.TCPServer.server_bind(self)
            self.server_name, self.server_port = self.server_address

    server = ProxyServer(('127.0.0.1', 0), Proxy)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    server.state = state
    return server


def verify_native_offline(native, native_ready, select_chat, wait_for, bundle,
                          home, data_home, server_url, log, captures, proxy):
    if os.environ.get('GITHUB_ACTIONS') != 'true' or not home.name.startswith('mb-'):
        raise RuntimeError('Refusing a non-fixture Mac app')
    marker = 'ZcabZcabZcab!'
    result = {'scenario': 'native Mac cold transport refusal, origin isolation, online draft recovery'}

    def show_chat():
        if native_ready('has-control', 'Show sidebar'): native('press', 'Show sidebar')
        select_chat('Browser control check')
        wait_for('native chat composer', lambda: native_ready('composer-visible'))

    def open_remote():
        native('open-settings')
        wait_for('native settings', lambda: native_ready('settings-ready'))
        native('press', 'Open remote Chiso')

    def terminal_ready():
        wait_for('painted native navigation', lambda:
                 native_ready('has-control', 'Terminal') or native_ready('has-control', 'Show sidebar'), timeout=45)
        if native_ready('has-control', 'Show sidebar'): native('press', 'Show sidebar')
        wait_for('native Terminal control', lambda: native_ready('has-control', 'Terminal'))
        native('press', 'Terminal')
        def attached():
            if not native_ready('has-control', 'New pane'): return False
            for path in server_url.parent.parent.glob('*/sessiond.sock'):
                try:
                    with socket.socket(socket.AF_UNIX) as connection:
                        connection.settimeout(1)
                        connection.connect(str(path))
                    return True
                except OSError: pass
            return False
        wait_for('real native sessiond', attached)

    def has_draft():
        return native_ready('composer-visible') and json.loads(native('state'))['draft'] == marker

    terminal_ready()
    open_remote()
    show_chat()
    native('composer')
    native('type', marker)
    wait_for('warm native draft', has_draft)
    time.sleep(3)
    if not proxy.state['documents']: raise AssertionError('Native app did not load the proxy origin')
    # Prove the draft belongs to the proxy origin, not the local page behind it.
    native('open-settings')
    wait_for('native settings', lambda: native_ready('settings-ready'))
    native('press', 'Open local Chiso')
    show_chat()
    if has_draft(): raise AssertionError('Remote draft leaked into the local origin')
    open_remote()
    show_chat()
    wait_for('saved remote draft', has_draft)
    subprocess.run(['screencapture', '-x', str(captures / 'native-offline-warm.png')], check=True)
    app = str(bundle / 'Contents/MacOS/muxterm')
    processes = [line.split(None, 2)[0] for line in subprocess.check_output(
        ['ps', '-axo', 'pid=,command='], text=True).splitlines()
        if len(line.split(None, 2)) >= 2 and line.split(None, 2)[1] == app]
    if len(processes) != 1: raise AssertionError('Cannot identify the isolated native app process')
    subprocess.run(['osascript', '-e', 'with timeout of 15 seconds', '-e',
                    'tell application id "io.ampbox.muxterm.desktop" to quit', '-e', 'end timeout'], check=True)
    def exited():
        status = subprocess.run(['ps', '-p', processes[0], '-o', 'state='], capture_output=True, text=True)
        return not status.stdout.strip() or status.stdout.strip().startswith('Z')
    wait_for('full native process exit', exited)
    result['fullProcessClose'] = True
    proxy.state['offline'] = True
    reopened = time.monotonic()
    subprocess.run(['open', '-n', '--env', f'HOME={home}', '--env', f'XDG_DATA_HOME={data_home}',
                    '--stdout', str(log), '--stderr', str(log), '-a', str(bundle)], check=True)
    wait_for('reopened native window', lambda: native_ready('window-ready'), timeout=45)
    terminal_ready()
    show_chat()
    if has_draft(): raise AssertionError('Proxy draft was restored from the wrong local origin')
    refused_before = proxy.state['dropped']
    open_remote()
    wait_for('cold remote request refusal', lambda: proxy.state['dropped'] > refused_before, timeout=15)
    # A cold page cannot authenticate or restore a protected remote view while
    # its origin is unreachable. A later successful online probe proves that
    # absent state here was not an accessibility-controller failure.
    unavailable_until = time.monotonic() + 5
    while time.monotonic() < unavailable_until:
        try:
            if has_draft(): raise AssertionError('Protected remote draft restored while its origin was unreachable')
        except subprocess.CalledProcessError:
            pass  # Navigation may remove the composer between the two probes.
        time.sleep(0.25)
    subprocess.run(['screencapture', '-x', str(captures / 'native-network-cold-unavailable.png')], check=True)
    result['coldUnreachableDraftRestored'] = False
    result['refusedRequests'] = proxy.state['dropped'] - refused_before

    proxy.state['offline'] = False
    # The native menu remains available when the remote document cannot load.
    native('open-settings')
    wait_for('native settings after transport recovery', lambda: native_ready('settings-ready'))
    native('press', 'Open local Chiso')
    terminal_ready()
    show_chat()
    if has_draft(): raise AssertionError('Remote draft leaked into the local origin after reconnect')
    requested = time.monotonic()
    open_remote()
    show_chat()
    def online_draft_ready():
        try:
            return has_draft()
        except subprocess.CalledProcessError:
            return False
    wait_for('cold online native draft', online_draft_ready, timeout=45)
    subprocess.run(['screencapture', '-x', str(captures / 'native-network-cold-online.png')], check=True)
    result.update(status='PASS', realSessiond=True, draft=marker, onlineDraftRestored=True,
                  remoteRestoreSeconds=round(time.monotonic()-requested, 3),
                  fullReopenSeconds=round(time.monotonic()-reopened, 3))
    (captures / 'native-network-recovery.json').write_text(json.dumps(result, indent=2)+'\n')
    print('Native cold network recovery evidence:', json.dumps(result), flush=True)
