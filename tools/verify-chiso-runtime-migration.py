#!/usr/bin/env python3
"""Full browser/sessiond migration rehearsal, confined to a disposable CI VM."""
import functools
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import select
import shlex
import shutil
import sqlite3
import subprocess
import tarfile
import threading
import time
import zipfile
from urllib.request import urlopen

if os.environ.get('GITHUB_ACTIONS') != 'true' or not os.environ.get('RUNNER_TEMP'):
    raise SystemExit('BLOCKED-runtime-DTU-boundary: disposable runner required')
repo = Path.cwd()
temp = Path(os.environ['RUNNER_TEMP'])
work = temp / 'chiso-runtime-dtu'
work.mkdir(exist_ok=True)
inputs = temp / 'chiso-runtime-inputs'
candidate = inputs / 'chiso'
legacy = inputs / 'muxterm'
cli = temp / 'chiso-browser-tools/node_modules/@playwright/cli/playwright-cli.js'
home = Path.home()
installed = home / '.local/bin/chiso'
old_command = home / '.local/bin/muxterm'
origin = 'http://127.0.0.1:8350'
chat_id = '190' + 'a'*29
condition = 'Preserve this exact paused legacy migration goal and its later writes.'
password = secrets.token_hex(20)
children = []
browsers = set()
phase = 'preflight'
system_deploy_owned = False
ssh_fixture_owned = False
result = {'head': os.environ.get('GITHUB_SHA'), 'legacySource': '49658356c0c11ad0ff1fd265ef1f3534de16a114', 'passed': []}


def run(*args, env=None, ok=True, input=None, cwd=None):
    process = subprocess.run(list(map(str, args)), env=env, input=input, cwd=cwd, text=True,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    output = process.stdout.replace(password, '[fixture password]')
    if ok and process.returncode:
        raise RuntimeError('command failed: ' + ' '.join(map(str, args[:3])) + '\n' + output[-5000:])
    return process.returncode, output


def service(*args, ok=True):
    return run('systemctl', '--user', *args, ok=ok)


def prepare_scope_sidecars():
    # Use the real Go sidecar launchers with credential-free protocol fixtures.
    fixture = work / 'agent-scopes'
    fixture.mkdir()
    node = fixture / 'sidecar.mjs'
    node.write_text(r"""import fs from 'node:fs';
import net from 'node:net';
import { spawn } from 'node:child_process';
const child = spawn('sleep', ['180'], { stdio: 'ignore' });
fs.writeFileSync(new URL('tool.pid', import.meta.url), String(child.pid));
fs.writeFileSync(new URL('node.pid', import.meta.url), String(process.pid));
net.createServer(socket => {
  socket.on('data', data => {
    const {requestId} = JSON.parse(data);
    socket.end(JSON.stringify({requestId, result:{}}) + '\n');
  });
}).listen(process.argv[2]);
""")
    python = fixture / 'python'
    python.write_text("""#!/usr/bin/python3
import os, pathlib, sys
if sys.argv[1] == '-c':
    sys.exit(0)
pathlib.Path(__file__).with_name('python.pid').write_text(str(os.getpid()))
print('{"ev":"ready"}', flush=True)
for line in sys.stdin:
    pass
""")
    python.chmod(0o755)
    service('set-environment', 'CHISO_SDK_CHAT_SIDECAR='+str(node), 'CHISO_AMPLIFIER_PYTHON='+str(python))


def verify_agent_scopes():
    # A real provider-shaped PTY child with no external credentials. Only the
    # disposable runner's bounded child allocates memory to exercise a kernel OOM.
    fixture = work / 'agent-scopes'
    provider = home / '.local/bin/amplifier'
    if provider.exists() or provider.is_symlink():
        raise RuntimeError('fixture Amplifier command is occupied')
    provider.write_text("""#!/usr/bin/python3
import os, pathlib, subprocess, sys, time
root = pathlib.Path(%r)
role = sys.argv[2] if sys.argv[1:2] == ['run'] and len(sys.argv) > 2 else ''
if role not in ('pressure', 'sibling'):
    sys.exit(2)
(root / role).write_text(str(os.getpid()))
while not (root / 'allocate').exists():
    time.sleep(0.1)
if role == 'pressure':
    code = subprocess.call([sys.executable, '-c', "open('/proc/self/oom_score_adj','w').write('900'); p=bytearray(128 * 1024 * 1024); p[::4096]=b'x'*32768"])
    (root / 'exit').write_text(str(code))
time.sleep(180)
""" % str(fixture))
    provider.chmod(0o755)

    def wait_file(path):
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if path.exists() and path.read_text():
                return path.read_text()
            time.sleep(0.1)
        raise RuntimeError('missing agent fixture receipt: ' + path.name)

    try:
        units = ['chiso.service', 'chiso-sessiond.service']
        before = [service('show', name, '-p', 'MainPID', '--value')[1].strip() for name in units]
        api('clean', '/api/sdk-chat-start-options')
        # Start-options now comes from the agent library and does not launch
        # the shared SDK broker. Explicitly start that real fixture runtime.
        api('clean', '/api/ai/agents/copilot/runtime/restart', {}, 'POST')
        api('clean', '/api/ai/agents/amplifier/runtime/restart', {}, 'POST')
        def agent_group(pid):
            group = (Path('/proc') / pid / 'cgroup').read_text().strip().split('::')[-1]
            if '/chiso-agents.slice/chiso-agent-' not in group or not group.endswith('.scope'):
                raise RuntimeError('agent has unexpected cgroup: ' + group)
            return Path(group).name
        sdk_groups = [agent_group(wait_file(fixture / name)) for name in ('node.pid', 'python.pid')]
        if agent_group(wait_file(fixture / 'tool.pid')) != sdk_groups[0]:
            raise RuntimeError('sidecar tool did not inherit SDK scope')
        scopes = []
        processes = []
        for role in ('pressure', 'sibling'):
            run(installed, 'spawn-lane', role, '--harness', 'amplifier', '--prompt', role)
            pid = wait_file(fixture / role)
            processes.append(Path('/proc') / pid)
            scopes.append(agent_group(pid))
        scopes += sdk_groups
        if len(set(scopes)) != 4:
            raise RuntimeError('sidecars and panes must have independent agent scopes')
        service('set-property', '--runtime', scopes[0], 'MemoryMax=64M', 'MemorySwapMax=0')
        (fixture / 'allocate').touch()
        if wait_file(fixture / 'exit') != '-9' or not all(proc.exists() for proc in processes):
            raise RuntimeError('bounded child OOM affected an agent host or sibling')
        after = [service('show', name, '-p', 'MainPID', '--value')[1].strip() for name in units]
        if before != after or '0' in after:
            raise RuntimeError('agent OOM interrupted Chiso supervisors')
        if api('clean', '/api/sdk-chats') != []:
            raise RuntimeError('unexpected chat state after agent OOM')
        passed('PASS-agent-scope-oom', {'distinctScopes': len(set(scopes)), 'sameSupervisors': before == after})
        return scopes
    finally:
        provider.unlink(missing_ok=True)


def wait_http(port):
    deadline = time.monotonic()+120
    while time.monotonic() < deadline:
        try:
            with urlopen(f'http://127.0.0.1:{port}/api/health', timeout=2) as response:
                if response.status == 200:
                    return
        except Exception:
            pass
        time.sleep(1)
    raise RuntimeError('host did not become healthy at port ' + str(port))


def pw(session, command, *args):
    code, output = run('node', cli, '-s='+session, command, *args, ok=False, cwd=work)
    with (work / 'browser-actions.log').open('a') as log:
        log.write(output+'\n')
    if code or '### Error' in output:
        raise RuntimeError('browser command failed: ' + command + '\n' + output[-3000:])
    return output


def evaluate(session, code):
    output = pw(session, 'eval', code)
    match = re.search(r'### Result\n(.*?)\n### Ran Playwright code', output, re.S)
    if not match:
        raise RuntimeError('browser returned no structured observation: '+output[-2000:])
    return json.loads(match.group(1))


def browser_open(session, url):
    (temp/'chiso-browser-profiles').mkdir(exist_ok=True)
    pw(session, 'open', url, '--headed', '--persistent', '--profile='+str(temp/'chiso-browser-profiles'/session))
    browsers.add(session)


def browser_close(session):
    if session in browsers:
        pw(session, 'close')
        browsers.remove(session)


def api(session, path, body=None, method='GET', headers=None):
    options = {'method': method, 'headers': headers or {}}
    if body is not None:
        options['body'] = json.dumps(body)
        options['headers']['Content-Type'] = 'application/json'
    expression = '''async () => {
      const response=await fetch(PATH,OPTIONS); const text=await response.text();
      if (!response.ok) throw new Error(response.status+' '+text);
      try { return JSON.parse(text); } catch { return text; }
    }'''.replace('PATH', json.dumps(path)).replace('OPTIONS', json.dumps(options))
    return evaluate(session, expression)


def login(session):
    expression = '''async (page) => {
      await page.getByLabel('Device password').fill(PASSWORD);
      await page.getByRole('button',{name:'Continue',exact:true}).click();
      await page.waitForURL(url=>!url.pathname.startsWith('/auth/'),{timeout:45000});
    }'''.replace('PASSWORD', json.dumps(password))
    pw(session, 'run-code', expression)


def select_chat(session, draft=None):
    action = '''async (page) => {
      const target=page.getByRole('button',{name:'Legacy migration fixture',exact:true});
      if(!await target.isVisible())await page.getByRole('button',{name:'Chat',exact:true}).click();
      await target.click();
      await page.getByText('LEGACY_TRANSCRIPT_MARKER',{exact:false}).first().waitFor();
    }'''
    pw(session, 'run-code', action)
    if draft is not None:
        pw(session, 'run-code', '''async (page) => {
          await page.getByRole('textbox',{name:'Message',exact:true}).fill(DRAFT);
        }'''.replace('DRAFT', json.dumps(draft)))


def screenshot(session, name):
    pw(session, 'screenshot', '--filename='+str(work / (name+'.png')))


def passed(name, evidence):
    result['passed'].append({'name': name, 'evidence': evidence})
    print(name+': '+json.dumps(evidence), flush=True)



def inspect_mcp(binary, label, command=None, expected_name=None, env=None):
    process=subprocess.Popen(command or [str(binary),'mcp'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                             stderr=(work/('mcp-'+label+'.log')).open('wb'),bufsize=0,env=env)
    buffer=b''
    sequence=0
    def request(method,params,expected_error=None):
        nonlocal buffer,sequence
        sequence+=1
        message={'jsonrpc':'2.0','id':sequence,'method':method,'params':params}
        process.stdin.write((json.dumps(message)+'\n').encode())
        deadline=time.monotonic()+45
        while time.monotonic()<deadline:
            while b'\n' in buffer:
                line,buffer=buffer.split(b'\n',1)
                if not line.strip():continue
                reply=json.loads(line)
                if reply.get('id')!=sequence:continue
                if 'error' in reply or reply.get('result',{}).get('isError'):
                    if expected_error and expected_error in json.dumps(reply):return reply
                    raise RuntimeError('MCP '+label+' '+method+' failed: '+json.dumps(reply))
                if expected_error:raise RuntimeError('MCP '+label+' unexpectedly bypassed its chat capability boundary')
                return reply['result']
            ready,_,_=select.select([process.stdout],[],[],max(0,deadline-time.monotonic()))
            if ready:
                block=os.read(process.stdout.fileno(),65536)
                if not block:raise RuntimeError('MCP '+label+' exited without a response')
                buffer+=block
        raise RuntimeError('MCP '+label+' response timeout')
    try:
        hello=request('initialize',{'protocolVersion':'2024-11-05','capabilities':{},'clientInfo':{'name':'migration-rehearsal','version':'1'}})
        if expected_name and hello.get('serverInfo',{}).get('name')!=expected_name:
            raise RuntimeError('MCP '+label+' used the wrong executable identity: '+json.dumps(hello))
        process.stdin.write((json.dumps({'jsonrpc':'2.0','method':'notifications/initialized'})+'\n').encode())
        workspaces=request('tools/call',{'name':'list_workspaces','arguments':{}})
        catalog=request('tools/list',{})
        names={tool['name'] for tool in catalog['tools']}
        if not {'list_workspaces','list_chat_sessions'}.issubset(names):raise RuntimeError('MCP '+label+' lost advertised tools')
        # This standalone process is not a harness-owned chat. Preserve the
        # existing capability requirement instead of fabricating an origin.
        request('tools/call',{'name':'list_chat_sessions','arguments':{}},expected_error='HTTP 403: chat capability required')
        passed('PASS-MCP-'+label,{'serverInfo':hello.get('serverInfo'),'workspaceResponse':bool(workspaces),'chatToolAdvertised':True,'unscopedChatAccessDenied':True})
    finally:
        process.stdin.close()
        try:process.wait(timeout=5)
        except subprocess.TimeoutExpired:process.terminate();process.wait(timeout=10)


def package_release(version, binary, names):
    directory = temp / 'chiso-runtime-releases' / ('v'+version)
    directory.mkdir(parents=True)
    sums=[]
    for archive in names:
        path=directory / archive
        with tarfile.open(path,'w:gz') as bundle:
            if binary == candidate:
                bundle.add(binary,arcname='chiso')
            bundle.add(binary,arcname='muxterm')
        sums.append(hashlib.sha256(path.read_bytes()).hexdigest()+'  '+archive)
    (directory/'checksums.txt').write_text('\n'.join(sums)+'\n')
    (directory/'bad-checksums.txt').write_text('0'*64+'  chiso_linux_amd64.tar.gz\n')


def install_version(version, corrupt=False, success=True):
    env=os.environ.copy()
    env['PATH']=str(work/'shims')+os.pathsep+env['PATH']
    if corrupt:
        env['CHISO_FIXTURE_CORRUPT']='1'
    code,output=run('bash',repo/'install.sh','--version','v'+version,'--no-modify-path',env=env,ok=False)
    (work/('installer-'+version+('-corrupt' if corrupt else '')+'.log')).write_text(output)
    if success and code:
        raise RuntimeError('installer failed: '+output[-4000:])
    if not success and code==0:
        raise RuntimeError('corrupt installation unexpectedly succeeded')
    return output


def observe(session, draft, attachment, extra_work=()):
    chat=api(session,'/api/sdk-chats/'+chat_id)
    goal=api(session,'/api/sdk-chats/'+chat_id+'/goal')
    work_item=api(session,'/api/sdk-work/migration-work')
    config=api(session,'/api/config')
    credential=api(session,'/api/ai/status')
    if chat['nativeId']!='legacy-native-session' or chat['title']!='Legacy migration fixture':
        raise RuntimeError('chat identity did not survive')
    if goal['mode']!='muxterm-work' or not goal['humanPaused'] or goal['revisions'][0]['condition']!=condition or goal['controlVersion']!=3:
        raise RuntimeError('paused goal ownership/control/condition changed: '+json.dumps(goal))
    if work_item['goalCondition']!=condition or work_item['title']!='Legacy Work fixture':
        raise RuntimeError('filed Work condition changed')
    if config['theme']['palette']!='dracula' or not credential['enabled']:
        raise RuntimeError('configuration or stored credential unavailable')
    for item in extra_work:
        api(session,'/api/sdk-work/'+item)
    data=api(session,'/api/sdk-chat-attachments/'+attachment)
    if data!='LEGACY_ATTACHMENT_MARKER':
        raise RuntimeError('legacy attachment bytes changed')
    select_chat(session)
    selected=evaluate(session,'''() => {
      const app=document.querySelector('chiso-app,muxterm-app,mux-app');
      const chat=app?.shadowRoot?.querySelector('chiso-sdk-chat,muxterm-sdk-chat,mux-sdk-chat');
      return chat?.shadowRoot?.querySelector('textarea[aria-label="Message"]')?.value ?? null;
    }''')
    if selected!=draft:
        raise RuntimeError('legacy draft missing from the composer: '+repr(selected))
    return {'chatId':chat['id'],'goalMode':goal['mode'],'humanPaused':goal['humanPaused'],
            'goalControlVersion':goal['controlVersion'],'workId':work_item['id'],
            'palette':config['theme']['palette'],'credentialSource':credential['source'],
            'attachment':attachment,'draft':selected}


def verify_authenticated_logout(session):
    output=pw(session, 'run-code', '''async (page) => {
      const origin=new URL(page.url()).origin;
      const cookie=(await page.context().cookies()).find(row=>row.name==='muxterm_session');
      if(!cookie)throw Error('PAM session cookie missing before logout');
      const options={headers:{Authorization:'Bearer '+cookie.value},maxRedirects:0};
      const before=await page.context().request.get(origin+'/api/sdk-chats',options);
      if(before.status()!==200)throw Error('PAM token was not accepted before logout');
      let posts=0;
      const count=request=>{if(request.method()==='POST'&&request.url()===origin+'/auth/logout')posts++;};
      page.on('request',count);
      // Clear-Site-Data may destroy the evaluating document before its fetch
      // acknowledgement arrives. Reconcile revocation; never retry logout.
      await Promise.race([
        page.evaluate(()=>fetch('/auth/logout',{method:'POST'}).then(response=>response.status)).catch(()=>null),
        new Promise(resolve=>setTimeout(resolve,5000))
      ]);
      const after=await page.context().request.get(origin+'/api/sdk-chats',options);
      if(![401,403].includes(after.status()))throw Error('Revoked PAM token was still accepted: '+after.status());
      page.off('request',count);
      if(posts!==1)throw Error('Logout was not issued exactly once');
      return {before:before.status(),after:after.status(),posts};
    }''')
    match=re.search(r'### Result\n(.*?)\n### Ran Playwright code',output,re.S)
    if not match:
        raise RuntimeError('PAM revocation checked, but structured receipt observation was unavailable')
    receipt=json.loads(match.group(1))
    # Reopening the same persistent profile releases any document held by
    # Chromium's Clear-Site-Data processing. It does not repeat the mutation.
    browser_close(session)
    browser_open(session,origin+'/auth/login')
    pw(session,'run-code',"async(page)=>{await page.getByLabel('Device password').waitFor();}")
    cleared=evaluate(session,'''async()=>({
      origin:location.origin,
      privateKeys:Object.keys(localStorage).filter(key=>key.startsWith('chiso.browser.data:')||key.startsWith('chiso.offline.data:')||key.startsWith('chiso.offline.identity:')).length,
      caches:(await caches.keys()).length,
      workers:(await navigator.serviceWorker.getRegistrations()).length
    })''')
    if cleared['origin']!=origin or any(cleared[key] for key in ('privateKeys','caches','workers')):
        raise RuntimeError('Logout did not clear private browser state: '+json.dumps(cleared))
    return {**receipt,**cleared,'sameProfileReopen':True}


def new_work(session, ref):
    return api(session,'/api/sdk-work',{'clientRef':ref,'title':ref,'draft':True},'POST')['id']


def verify_actual_legacy_ssh():
    # Exercise the pre-rename helpers against their own live server/runtime,
    # rather than putting an old helper in a new system-runtime receipt fixture.
    if installed.exists() or installed.is_symlink():
        raise RuntimeError('legacy SSH fixture unexpectedly has the canonical command')
    if hashlib.sha256(old_command.read_bytes()).digest()!=hashlib.sha256(legacy.read_bytes()).digest():
        raise RuntimeError('legacy SSH command is not the compiled pre-rename executable')
    secret_dir=temp/'chiso-ssh-legacy-fixture';secret_dir.mkdir(mode=0o700)
    run('ssh-keygen','-q','-t','ed25519','-N','','-f',secret_dir/'client')
    run('ssh-keygen','-q','-t','ed25519','-N','','-f',secret_dir/'host')
    (secret_dir/'authorized_keys').write_text((secret_dir/'client.pub').read_text())
    (secret_dir/'known_hosts').write_text('[127.0.0.1]:2223 '+(secret_dir/'host.pub').read_text())
    user=os.environ['USER']
    (secret_dir/'sshd_config').write_text('Port 2223\nListenAddress 127.0.0.1\nHostKey '+str(secret_dir/'host')+'\nPidFile '+str(secret_dir/'sshd.pid')+'\nAuthorizedKeysFile '+str(secret_dir/'authorized_keys')+'\nStrictModes no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\nAllowUsers '+user+'\nUsePAM yes\nSetEnv XDG_RUNTIME_DIR='+os.environ['XDG_RUNTIME_DIR']+' PATH='+str(old_command.parent)+':/usr/local/bin:/usr/bin:/bin\n')
    config=secret_dir/'ssh_config'
    config.write_text('Host chiso-legacy-dtu\n  HostName 127.0.0.1\n  Port 2223\n  User '+user+'\n  IdentityFile '+str(secret_dir/'client')+'\n  IdentitiesOnly yes\n  StrictHostKeyChecking yes\n  UserKnownHostsFile '+str(secret_dir/'known_hosts')+'\n')
    run('sudo','mkdir','-p','/run/sshd')
    unit='chiso-fixture-legacy-sshd-191'
    admitted=False
    try:
        run('sudo','systemd-run','--unit='+unit,'--collect','/usr/sbin/sshd','-D','-e','-f',secret_dir/'sshd_config')
        admitted=True
        target=user+'@chiso-legacy-dtu'
        for _ in range(30):
            code,_=run('/usr/bin/ssh','-F',config,target,'true',ok=False)
            if code==0:break
            time.sleep(1)
        else:
            raise RuntimeError('actual legacy SSH fixture did not accept its generated key')
        identity_script='set -eu; test -z "$(command -v chiso || true)"; muxterm version; sha256sum "$(command -v muxterm)"; id -u; printf "%s\\n" "$HOME" "$XDG_RUNTIME_DIR" "$PATH"'
        _,identity=run('/usr/bin/ssh','-F',config,target,'bash -lc '+shlex.quote(identity_script))
        identity_lines=identity.strip().splitlines()
        legacy_digest=hashlib.sha256(legacy.read_bytes()).hexdigest()
        if len(identity_lines)!=6 or identity_lines[0]!='muxterm 0.1.190 (MCP: stdio)' or identity_lines[1].split()[0]!=legacy_digest:
            raise RuntimeError('unexpected actual legacy remote executable identity: '+identity)
        if identity_lines[2]!=str(os.getuid()) or identity_lines[3]!=str(home) or identity_lines[4]!=os.environ['XDG_RUNTIME_DIR']:
            raise RuntimeError('actual legacy SSH did not retain its user/home/runtime: '+identity)
        # Reaffirm real shell I/O while this exact old daemon is live.
        pw('migration','run-code',"""async(page)=>{
          await page.getByRole('button',{name:'Terminal',exact:true}).click();
          await page.waitForFunction(()=>window.__muxterm?.isAuthoritative(1));
          await page.getByRole('textbox',{name:'Terminal input',exact:true}).focus();
          await page.keyboard.type('echo ACTUAL_LEGACY_SSH_SESSIOND_OK');
          await page.keyboard.press('Enter');
          await page.waitForFunction(()=>window.__muxterm.snapshot(1).rowText.some(line=>line.trim()==='ACTUAL_LEGACY_SSH_SESSIOND_OK'));
        }""")
        screenshot('migration','actual-legacy-ssh-terminal')
        env=os.environ.copy();env['CHISO_SSH_CONFIG']=str(config);env['MUXTERM_SSH_CONFIG']=str(config)
        _,observed=run('go','run','./tools/verify-chiso-ssh-compat','muxterm','legacy',env=env)
        evidence=json.loads(observed);evidence.update(legacyVersion=identity_lines[0],legacyExecutableSha256=legacy_digest,legacySource=result['legacySource'],actualLegacyServerAndDaemon=True,remoteUid=int(identity_lines[2]),remoteHome=identity_lines[3],remoteRuntime=identity_lines[4],remotePath=identity_lines[5])
        (work/'ssh-actual-legacy.json').write_text(json.dumps(evidence,indent=2)+'\n')
        passed('PASS-SSH-actual-legacy-remote',evidence)
        # Resolve the actual saved legacy include, then launch its declared MCP
        # command in this old installation's PATH/runtime without registrations.
        import sys
        sys.path.insert(0,str(temp/'chiso-yaml'))
        import yaml
        behavior=yaml.safe_load((repo/'behaviors/muxterm.yaml').read_text())
        mcp_modules=[tool for tool in behavior['tools'] if tool['module']=='tool-mcp']
        if len(mcp_modules)!=1 or set(mcp_modules[0]['config']['servers'])!={'chiso'}:
            raise RuntimeError('refreshed behavior lost the canonical MCP namespace')
        launch=mcp_modules[0]['config']['servers']['chiso']
        mcp_env=os.environ.copy();mcp_env['PATH']=str(old_command.parent)+os.pathsep+mcp_env['PATH']
        if shutil.which('chiso',path=mcp_env['PATH']):
            raise RuntimeError('legacy behavior fixture unexpectedly has a canonical executable')
        inspect_mcp(None,'refreshed-behavior-legacy-cli',command=[launch['command'],*launch.get('args',[])],expected_name='muxterm',env=mcp_env)
        select_chat('migration','DRAFT_BEFORE_UPGRADE')
    finally:
        if admitted:run('sudo','systemctl','stop',unit,ok=False)


def verify_system_deployment():
    global system_deploy_owned,ssh_fixture_owned
    for unit in ('chiso.service','chiso-sessiond.service','muxterm.service','muxterm-sessiond.service'):
        _,state=run('systemctl','show',unit,'-p','LoadState','--value',ok=False)
        if state.strip() not in ('','not-found'):
            raise RuntimeError('BLOCKED-system-fixture-not-fresh: '+unit+' '+state.strip())
    secret_dir=temp/'chiso-ssh-fixture';secret_dir.mkdir(mode=0o700)
    run('ssh-keygen','-q','-t','ed25519','-N','','-f',secret_dir/'client')
    run('ssh-keygen','-q','-t','ed25519','-N','','-f',secret_dir/'host')
    (secret_dir/'authorized_keys').write_text((secret_dir/'client.pub').read_text())
    (secret_dir/'known_hosts').write_text('[127.0.0.1]:2222 '+(secret_dir/'host.pub').read_text())
    (secret_dir/'sshd_config').write_text('Port 2222\nListenAddress 127.0.0.1\nHostKey '+str(secret_dir/'host')+'\nPidFile '+str(secret_dir/'sshd.pid')+'\nAuthorizedKeysFile '+str(secret_dir/'authorized_keys')+'\nStrictModes no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\nUsePAM yes\nSetEnv XDG_RUNTIME_DIR=/run/user/0\nSubsystem sftp /usr/lib/openssh/sftp-server\n')
    (secret_dir/'ssh_config').write_text('Host chiso-dtu\n  HostName 127.0.0.1\n  Port 2222\n  User root\n  IdentityFile '+str(secret_dir/'client')+'\n  IdentitiesOnly yes\n  StrictHostKeyChecking yes\n  UserKnownHostsFile '+str(secret_dir/'known_hosts')+'\n')
    run('sudo','mkdir','-p','/run/sshd')
    run('sudo','install','-d','-m','700','-o','root','-g','root','/run/user/0')
    # Use a real system service, not a sudo child of the runner's login
    # session: that would inherit the runner UID's XDG runtime into root SSH.
    run('sudo','systemd-run','--unit=chiso-fixture-sshd-190','--collect','/usr/sbin/sshd','-D','-e','-f',secret_dir/'sshd_config')
    ssh_fixture_owned=True
    for tool in ('ssh','scp'):
        wrapper=work/'shims'/tool
        wrapper.write_text('#!/bin/sh\nexec /usr/bin/'+tool+' -F '+shlex.quote(str(secret_dir/'ssh_config'))+' "$@"\n')
        wrapper.chmod(0o755)
    deployment=os.environ.copy();deployment['PATH']=str(work/'shims')+os.pathsep+deployment['PATH']
    for _ in range(30):
        code,_=run('ssh','root@chiso-dtu','true',env=deployment,ok=False)
        if code==0:break
        time.sleep(1)
    system_deploy_owned=True
    run(candidate,'deploy','root@chiso-dtu',env=deployment)
    wait_http(8080)
    run('ssh','root@chiso-dtu','systemctl is-active --quiet chiso.service chiso-sessiond.service',env=deployment)
    _,scope=run('ssh','root@chiso-dtu','id -u; printf \'HOME=%s XDG_RUNTIME_DIR=%s\\n\' \"$HOME\" \"${XDG_RUNTIME_DIR-}\"',env=deployment)
    (work/'ssh-client-scope.txt').write_text(scope)
    _,remote=run('ssh','root@chiso-dtu','/usr/local/bin/chiso workspace list --json',env=deployment)
    if not json.loads(remote):
        raise RuntimeError('deployed CLI did not discover the real system daemon')
    _,doctor=run('ssh','root@chiso-dtu','/usr/local/bin/chiso doctor',env=deployment)
    (work/'ssh-doctor.txt').write_text(doctor)
    if not re.search(r'daemon:\s+running',doctor):
        raise RuntimeError('read-only doctor disagreed with daemon discovery: '+doctor)

    _,remote_via_transport=run(candidate,'--remote','root@chiso-dtu','workspace','list','--json',env=deployment)
    if json.loads(remote_via_transport) != json.loads(remote):
        raise RuntimeError('SSH sessiond-connect discovered a different daemon')
    code,isolated=run('ssh','root@chiso-dtu','XDG_RUNTIME_DIR=/run/chiso-isolated-check /usr/local/bin/chiso workspace list --json',env=deployment,ok=False)
    if code == 0 or 'daemon not running' not in isolated:
        raise RuntimeError('custom runtime escaped to the system daemon: '+isolated)
    passed('PASS-SSH-runtime-discovery',{'plainRootCLI':True,'remoteTransportMatches':True,'doctorAgrees':True,'customRuntimeStayedIsolated':True})

    browser_open('deployed','http://127.0.0.1:8080/')
    pw('deployed','run-code',"""async(page)=>{
      await page.getByRole('button',{name:'Terminal',exact:true}).click();
      await page.waitForFunction(()=>window.__chiso?.isAuthoritative(1));
      await page.getByRole('textbox',{name:'Terminal input',exact:true}).focus();
      await page.keyboard.type('echo SSH_DEPLOY_REAL_SESSIOND_OK');
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=>window.__chiso?.snapshot(1)?.rowText.some(line=>line.trim()==='SSH_DEPLOY_REAL_SESSIOND_OK'));
    }""")
    screenshot('deployed','ssh-deployed-terminal')
    lookup_env=deployment.copy()
    lookup_env['CHISO_SSH_CONFIG']=str(secret_dir/'ssh_config')
    lookup_env['MUXTERM_SSH_CONFIG']=str(secret_dir/'ssh_config')
    _,canonical_lookup=run('go','run','./tools/verify-chiso-ssh-compat','chiso',env=lookup_env)
    (work/'ssh-canonical-command.json').write_text(canonical_lookup)
    passed('PASS-SSH-canonical-command-discovery',json.loads(canonical_lookup))
    browser_close('deployed')
    passed('PASS-SSH-system-deploy',{'supervisedWebAndDaemon':True,'plainSSHDiscovery':True,'remoteTransportDiscovery':True,'customRuntimeStayedIsolated':True,'realBrowserAndDaemon':True})
    run('sudo','systemctl','stop','chiso.service','chiso-sessiond.service')
    code,stopped=run('ssh','root@chiso-dtu','/usr/local/bin/chiso workspace list --json',env=deployment,ok=False)
    if code == 0 or 'daemon not running' not in stopped:
        raise RuntimeError('stopped system runtime receipt remained discoverable: '+stopped)
    passed('PASS-stopped-system-receipt-ignored',{'noImplicitSpawn':True})


fixture_admitted=False

try:
    # A fresh hosted VM must have no installed app before this rehearsal.
    roots=[(home/'.config','config'),(home/'.local/share','data'),(home/'.cache','cache'),(Path(os.environ['XDG_RUNTIME_DIR']),'runtime')]
    for base,_ in roots:
        for name in ('chiso','muxterm'):
            if (base/name).exists() or (base/name).is_symlink():
                raise RuntimeError('BLOCKED-runtime-fixture-not-fresh: '+str(base/name))
    if installed.exists() or old_command.exists():
        raise RuntimeError('BLOCKED-runtime-fixture-not-fresh: executable already installed')
    fixture_admitted=True
    run('sudo','chpasswd',input=os.environ['USER']+':'+password+'\n')
    old_command.parent.mkdir(parents=True,exist_ok=True)
    shutil.copy2(legacy,old_command)
    data=home/'.local/share/muxterm/sdk-chat'
    data.mkdir(parents=True)
    now='2026-01-01T00:00:00Z'
    chat={'id':chat_id,'projectPath':str(work),'title':'Legacy migration fixture','harness':'codex',
          'nativeId':'legacy-native-session','state':'done','createdAt':now}
    (data/(chat_id+'.json')).write_text(json.dumps(chat))
    (data/(chat_id+'.ndjson')).write_text(json.dumps({'type':'assistant.delta','sessionId':chat_id,
        'at':now,'itemId':'migration-message','text':'LEGACY_TRANSCRIPT_MARKER'})+'\n')
    (data/'work').mkdir()
    (data/'work/migration-work.json').write_text(json.dumps({'id':'migration-work','reference':'Work #1',
        'clientRef':'migration-work','title':'Legacy Work fixture','goalCondition':condition,'goalRevision':1,
        'goalFiledRevision':1,'readiness':'draft','status':'open','revision':1,'createdAt':now,'updatedAt':now}))
    document={'schema':1,'chatId':chat_id,'harness':'codex','mode':'muxterm-work','version':3,
        'controlVersion':3,'requestedRevision':1,'appliedRevision':1,'humanPaused':True,'state':'paused',
        'revisions':[{'revision':1,'condition':condition,'provenance':'legacy-fixture','at':now}],
        'receipts':[],'observations':[]}
    with sqlite3.connect(data/'goals.sqlite') as db:
        db.execute('CREATE TABLE goals (chat_id TEXT PRIMARY KEY, version INTEGER NOT NULL, document TEXT NOT NULL CHECK(json_valid(document)))')
        db.execute('INSERT INTO goals VALUES (?,?,?)',(chat_id,3,json.dumps(document)))
    package_release('0.1.190',legacy,['muxterm_linux_amd64.tar.gz'])
    package_release('0.99.190',candidate,['chiso_linux_amd64.tar.gz','muxterm_linux_amd64.tar.gz'])
    mixed=temp/'chiso-runtime-releases/v0.52.289';mixed.mkdir()
    shutil.copy2(inputs/'chiso_linux_amd64.tar.gz',mixed/'chiso_linux_amd64.tar.gz')
    shutil.copy2(inputs/'checksums.txt',mixed/'checksums.txt')
    handler=functools.partial(SimpleHTTPRequestHandler,directory=str(temp/'chiso-runtime-releases'))
    release_server=ThreadingHTTPServer(('127.0.0.1',8359),handler)
    threading.Thread(target=release_server.serve_forever,daemon=True).start()
    (work/'shims').mkdir()
    (work/'shims/curl').write_text('''#!/usr/bin/env python3
import os,sys
args=sys.argv[1:]
for i,value in enumerate(args):
 for prefix in ['https://github.com/kenotron-ms/chiso/releases/download/','https://github.com/kenotron-ms/muxterm/releases/download/']:
  if value.startswith(prefix):
   value='http://127.0.0.1:8359/'+value[len(prefix):]
   if os.environ.get('CHISO_FIXTURE_CORRUPT')=='1' and value.endswith('/checksums.txt'): value=value.removesuffix('checksums.txt')+'bad-checksums.txt'
   args[i]=value
os.execv('/usr/bin/curl',['curl',*args])
''')
    (work/'shims/curl').chmod(0o755)
    nginx=work/'nginx';nginx.mkdir()
    (nginx/'nginx.conf').write_text('''pid PATH/nginx.pid;\nevents {}\nhttp {
 map $http_upgrade $connection_upgrade { default upgrade; '' close; }
 client_body_temp_path PATH/client; proxy_temp_path PATH/proxy;
 log_format migration '$request_method $uri $status';
 access_log PATH/access.log migration; error_log PATH/error.log;
 server { listen 127.0.0.1:8350; location / {
 proxy_pass http://127.0.0.1:8351; proxy_http_version 1.1; proxy_buffering off;
 proxy_set_header Host $http_host; proxy_set_header Upgrade $http_upgrade;
 proxy_set_header Connection $connection_upgrade;
 } } }\n'''.replace('PATH',str(nginx)))
    children.append(subprocess.Popen(['/usr/sbin/nginx','-p',str(nginx),'-c',str(nginx/'nginx.conf'),'-g','daemon off;'],stdout=(work/'nginx.log').open('w'),stderr=subprocess.STDOUT))
    phase='legacy-install'
    run(old_command,'install','--addr','127.0.0.1:8351','--public-origin',origin,'--behind-reverse-proxy')
    wait_http(8351)
    browser_open('migration',origin)
    login('migration')
    api('migration','/api/config',{'theme':{'palette':'dracula'}},'PATCH')
    api('migration','/api/ai/key',{'apiKey':'sk-ant-migration-fixture-190-not-a-live-provider-key'},'PUT')
    upload=evaluate('migration',"""async () => {
      const form=new FormData();form.append('file',new File(['LEGACY_ATTACHMENT_MARKER'],'legacy.txt',{type:'text/plain'}));
      const response=await fetch('/api/sdk-chat-attachments',{method:'POST',headers:{'X-Muxterm-Chat-Attachment':'1'},body:form});
      if(!response.ok)throw new Error(await response.text());return response.json();
    }""")
    select_chat('migration','DRAFT_BEFORE_UPGRADE')
    passed('PASS-legacy-fixture',observe('migration','DRAFT_BEFORE_UPGRADE',upload['id']))
    screenshot('migration','legacy-chat')
    wheels=temp/'chiso-hook-wheels';wheels.mkdir()
    _,build_log=run('python3','-m','pip','wheel','--no-deps',repo/'modules/hooks-muxterm-session','--wheel-dir',wheels)
    (work/'legacy-hook-source-build.log').write_text(build_log)
    wheel=next(wheels.glob('amplifier_module_hooks_chiso_session-*.whl'))
    with zipfile.ZipFile(wheel) as bundle:
        metadata=bundle.read(next(name for name in bundle.namelist() if name.endswith('/entry_points.txt'))).decode()
    if 'hooks-muxterm-session' not in metadata or 'hooks-chiso-session' not in metadata:
        raise RuntimeError('cached legacy hook source lost an entry-point alias')
    passed('PASS-legacy-hook-source-build',{'sourceAlias':'modules/hooks-muxterm-session','canonicalWheel':wheel.name,'bothEntryPoints':True})
    inspect_mcp(candidate,'new-client-legacy-server')
    phase='legacy-ssh'
    verify_actual_legacy_ssh()
    phase='legacy-installed-pwa'
    before_pwa=evaluate('migration',"""async () => {
      const href=document.querySelector('link[rel=manifest]').href;
      const manifest=await(await fetch(href)).json();
      const registration=await navigator.serviceWorker.register('/sw.js',{scope:'/'});await navigator.serviceWorker.ready;
      const start=new URL(manifest.start_url||'.',href).href;
      return {id:manifest.id?new URL(manifest.id,new URL(start).origin+'/').href:start,
              start,scope:new URL(manifest.scope||'.',href).href,worker:registration.scope,
              raw:{id:manifest.id,start:manifest.start_url,scope:manifest.scope}};
    }""")
    pw('migration','run-code', """async (page) => {
      const cdp=await page.context().browser().newBrowserCDPSession();
      await cdp.send('PWA.install',{manifestId:ORIGIN,installUrlOrBundleUrl:ORIGIN});
      const installed=await cdp.send('PWA.getOsAppState',{manifestId:ORIGIN});
      const launched=await cdp.send('PWA.launch',{manifestId:ORIGIN});
      if(!launched.targetId)throw new Error('PWA launch returned no target');
      return {installed,launched};
    }""".replace('ORIGIN',json.dumps(origin+'/')))
    phase='candidate-upgrade'
    daemon_pid=service('show','muxterm-sessiond.service','-p','MainPID','--value')[1].strip()
    install_version('0.99.190')
    wait_http(8351)
    pw('migration','reload')
    passed('PASS-upgrade-state',observe('migration','DRAFT_BEFORE_UPGRADE',upload['id']))
    screenshot('migration','chiso-chat-after-upgrade')
    inspect_mcp(legacy,'legacy-client-new-server')
    inspect_mcp(old_command,'retained-command-registration')
    for base,label in roots:
        if not (base/'muxterm').is_dir() or (base/'chiso').exists() or (base/'chiso').is_symlink():
            raise RuntimeError('upgrade did not retain a single legacy '+label+' root')
    duplicate=run(candidate,'sessiond',ok=False)
    if duplicate[0]==0 or service('show','muxterm-sessiond.service','-p','MainPID','--value')[1].strip()!=daemon_pid:
        raise RuntimeError('competing new daemon disturbed the old owner')
    passed('PASS-old-new-daemon-fence',{'legacyDaemonPidUnchanged':True,'refusal':duplicate[1].strip()})
    after_pwa=evaluate('migration',"""async () => {
      const registration=await navigator.serviceWorker.getRegistration('/');await registration.update();
      const href=document.querySelector('link[rel=manifest]').href;
      const manifest=await(await fetch(href)).json();
      const start=new URL(manifest.start_url||'.',href).href;
      return {id:manifest.id?new URL(manifest.id,new URL(start).origin+'/').href:start,
              start,scope:new URL(manifest.scope||'.',href).href,worker:registration.scope,
              registrations:(await navigator.serviceWorker.getRegistrations()).length,
              raw:{id:manifest.id,start:manifest.start_url,scope:manifest.scope}};
    }""")
    if any(after_pwa[key]!=before_pwa[key] for key in ('id','start','scope','worker')) or after_pwa['registrations']!=1:
        raise RuntimeError('PWA identity or registration changed')
    pw('migration','run-code', """async (page) => {
      const cdp=await page.context().browser().newBrowserCDPSession();
      const state=await cdp.send('PWA.getOsAppState',{manifestId:ORIGIN});
      const launched=await cdp.send('PWA.launch',{manifestId:ORIGIN});
      if(!launched.targetId)throw new Error('installed PWA identity disappeared');
      return {state,launched};
    }""".replace('ORIGIN',json.dumps(origin+'/')))
    passed('PASS-installed-PWA-update',after_pwa)
    # A completed new visit includes its versioned worker. Let it activate by
    # closing every browser client, never by forcing skipWaiting over a draft.
    pw('migration','run-code',"""async(page)=>{
      await page.evaluate(()=>navigator.serviceWorker.register('/service-worker.js',{scope:'/'}));
      await page.waitForFunction(async()=>{
        const registration=await navigator.serviceWorker.getRegistration('/');
        return [registration?.waiting,registration?.active].some(worker=>
          worker?.scriptURL.endsWith('/service-worker.js')&&['installed','activated'].includes(worker.state));
      },undefined,{timeout:60000});
    }""")
    browser_close('migration')
    browser_open('migration',origin)
    select_chat('migration')
    passed('PASS-versioned-shell-cold-upgrade',observe('migration','DRAFT_BEFORE_UPGRADE',upload['id']))
    later=new_work('migration','WRITTEN_AFTER_UPGRADE')
    digest=hashlib.sha256(installed.read_bytes()).hexdigest()
    failure=install_version('0.99.190',corrupt=True,success=False)
    if 'checksum mismatch' not in failure or hashlib.sha256(installed.read_bytes()).hexdigest()!=digest:
        raise RuntimeError('corrupt download changed executable')
    phase='rollback-and-retry'
    install_version('0.1.190')
    wait_http(8351);pw('migration','reload')
    passed('PASS-rollback-keeps-new-writes',observe('migration','DRAFT_BEFORE_UPGRADE',upload['id'],[later]))
    rollback_write=new_work('migration','WRITTEN_AFTER_ROLLBACK')
    select_chat('migration','DRAFT_AFTER_ROLLBACK')
    install_version('0.99.190')
    wait_http(8351);pw('migration','reload')
    passed('PASS-retry-keeps-rollback-writes',observe('migration','DRAFT_AFTER_ROLLBACK',upload['id'],[later,rollback_write]))
    phase='authenticated-logout'
    passed('PASS-PAM-logout-offline-invalidation',verify_authenticated_logout('migration'))
    browser_close('migration')
    phase='clean-install'
    service('disable','--now','muxterm.service','muxterm-sessiond.service')
    for name in ('muxterm.service','muxterm-sessiond.service','chiso.service','chiso-sessiond.service'):
        (home/'.config/systemd/user'/name).unlink(missing_ok=True)
    service('daemon-reload')
    for base,label in roots:
        destination=temp/'chiso-runtime-retained'/label;destination.mkdir(parents=True)
        for name in ('chiso','muxterm'):
            path=base/name
            if path.exists() or path.is_symlink():shutil.move(str(path),destination/name)
    prepare_scope_sidecars()
    clean_env = {**os.environ, 'PATH': str(home/'.local/bin') + os.pathsep + os.environ['PATH']}
    run(installed,'install','--addr','127.0.0.1:8351','--public-origin',origin,'--behind-reverse-proxy',env=clean_env)
    wait_http(8351);browser_open('clean',origin);login('clean')
    for base,label in roots:
        expected, absent = ('muxterm', 'chiso') if label == 'runtime' else ('chiso', 'muxterm')
        if not (base/expected).is_dir() or (base/expected).is_symlink() or (base/absent).exists() or (base/absent).is_symlink():
            raise RuntimeError('clean '+label+' root must be a single real '+expected+' directory')
    if api('clean','/api/sdk-chats'):
        raise RuntimeError('clean install discovered retained fixture chats')
    passed('PASS-clean-canonical-install',{'chats':0,'service':service('show','chiso.service','-p','Names','--value')[1].strip()})
    agent_scopes = verify_agent_scopes()
    screenshot('clean','clean-chiso')
    home_work=new_work('clean','HOME_INSTANCE_SENTINEL')
    api('clean','/api/ai/key',{'apiKey':'sk-ant-home-instance-fixture-not-a-live-key'},'PUT')
    browser_close('clean')
    phase='independent-store-refusal'
    service('stop','chiso.service','chiso-sessiond.service')
    service('unset-environment', 'CHISO_SDK_CHAT_SIDECAR', 'CHISO_AMPLIFIER_PYTHON')
    for scope in agent_scopes:
        if service('is-active', scope, ok=False)[0] == 0:
            raise RuntimeError('agent scope outlived its stopped supervisor')
    root=home/'.local/share'
    (root/'muxterm').mkdir()
    sentinel=root/'chiso/migration-sentinel';sentinel.write_text('LATER_WRITES_MUST_STAY')
    blocked=run(candidate,'sessiond',ok=False)
    if blocked[0]==0 or 'independent directories' not in blocked[1] or sentinel.read_text()!='LATER_WRITES_MUST_STAY':
        raise RuntimeError('independent stores were not refused safely: '+blocked[1])
    (root/'muxterm').rmdir();(root/'muxterm').symlink_to('chiso',target_is_directory=True)
    service('start','chiso-sessiond.service','chiso.service');wait_http(8351)
    passed('PASS-mixed-store-refusal-and-retry',{'refusal':blocked[1].strip(),'laterWritePreserved':True})
    phase='foreign-owned-state-alias'
    service('stop','chiso.service','chiso-sessiond.service')
    state_alias=home/'.local/share/muxterm'
    run('sudo','chown','-h','65534:65534',state_alias)
    try:
        refused=run('timeout','10',candidate,'sessiond',ok=False)
        if refused[0]==0 or 'alias '+str(state_alias)+' is not owned by the current user' not in refused[1]:
            raise RuntimeError('foreign-owned alias was not refused: '+refused[1])
    finally:
        run('sudo','chown','-h',str(os.getuid())+':'+str(os.getgid()),state_alias)
    service('start','chiso-sessiond.service','chiso.service');wait_http(8351)
    passed('PASS-foreign-owned-alias-refusal',{'refusal':refused[1].strip(),'ownershipRepairRetry':True})
    phase='environment-precedence'
    canonical_ssh=work/'canonical-ssh-config';legacy_ssh=work/'legacy-ssh-config'
    for key,path,name in [('CHISO_SSH_CONFIG',canonical_ssh,'canonical-migration-ci'),('MUXTERM_SSH_CONFIG',legacy_ssh,'legacy-migration-ci')]:
        setup=os.environ.copy();setup.pop('CHISO_SSH_CONFIG',None);setup.pop('MUXTERM_SSH_CONFIG',None);setup[key]=str(path)
        run(installed,'remote','add',name,'--host','127.0.0.1',env=setup)
    cases=[('canonical',{ 'CHISO_SSH_CONFIG':str(canonical_ssh),'MUXTERM_SSH_CONFIG':str(legacy_ssh)},'canonical-migration-ci'),
           ('legacy',{ 'MUXTERM_SSH_CONFIG':str(legacy_ssh)},'legacy-migration-ci')]
    for name,overrides,expected in cases:
        env=os.environ.copy();env.pop('CHISO_SSH_CONFIG',None);env.update(overrides)
        _,output=run(installed,'remote','list',env=env)
        if expected not in output:
            raise RuntimeError('environment precedence failed: '+name+' '+output)
    env=os.environ.copy();env.update(CHISO_SSH_CONFIG='',MUXTERM_SSH_CONFIG=str(legacy_ssh))
    _,empty=run(installed,'remote','list',env=env,ok=False)
    if 'legacy-migration-ci' in empty:
        raise RuntimeError('empty canonical environment did not suppress the legacy override')
    passed('PASS-environment-precedence',{'canonicalWins':True,'legacyFallback':True,'canonicalEmptySuppressesLegacy':True})
    phase='explicit-XDG-instance'
    case=temp/'chiso-explicit-xdg';runtime=case/'runtime';config=case/'config'
    (config/'chiso').mkdir(parents=True)
    (config/'chiso/config.toml').write_text('[server]\naddr = "127.0.0.1:8353"\n[voice]\nauth_mode = "api_key"\napi_key_env = "CHISO_MIGRATION_VOICE_KEY"\ngemini_key_env = "MUXTERM_MIGRATION_GEMINI_KEY"\n')
    env=os.environ.copy()
    env.pop('INVOCATION_ID',None);env.pop('CHISO_SERVICE_SCOPE',None);env.pop('MUXTERM_SERVICE_SCOPE',None)
    env.update(XDG_RUNTIME_DIR=str(runtime),XDG_CONFIG_HOME=str(config),XDG_DATA_HOME=str(runtime/'data'),
               XDG_CACHE_HOME=str(case/'cache'),CHISO_DEV_INSTANCE='1',
               MUXTERM_MIGRATION_VOICE_KEY='legacy-voice-fixture',
               CHISO_MIGRATION_GEMINI_KEY='',MUXTERM_MIGRATION_GEMINI_KEY='legacy-value-must-be-suppressed')
    daemon=subprocess.Popen([str(candidate),'sessiond'],env=env,stdout=(work/'xdg-sessiond.log').open('w'),stderr=subprocess.STDOUT)
    children.append(daemon)
    server=subprocess.Popen([str(candidate),'serve'],env=env,stdout=(work/'xdg-server.log').open('w'),stderr=subprocess.STDOUT)
    children.append(server)
    wait_http(8353);browser_open('xdg','http://127.0.0.1:8353/')
    if api('xdg','/api/sdk-chats') or api('xdg','/api/sdk-work')['work'] or api('xdg','/api/ai/status')['enabled']:
        raise RuntimeError('explicit XDG instance discovered HOME credentials or state')
    voice_state=api('xdg','/api/voice/settings')
    if not voice_state['openaiKeyConfigured'] or voice_state['geminiKeyConfigured']:
        raise RuntimeError('configured provider environment aliases did not honor canonical/empty precedence: '+json.dumps(voice_state))
    passed('PASS-configured-credential-environment',{'canonicalReferenceReadsLegacyKey':True,'canonicalEmptySuppressesOldKey':True})
    pw('xdg','run-code',"""async(page)=>{
      await page.getByRole('button',{name:'Terminal',exact:true}).click();
      await page.getByRole('textbox',{name:'Terminal input',exact:true}).fill("printf 'XDG_INSTANCE_REAL_SESSIOND_OK\\n'");
      await page.keyboard.press('Enter');
    }""")
    screenshot('xdg','explicit-xdg-terminal')
    browser_close('xdg')
    server.terminate();server.wait(timeout=20);children.remove(server)
    daemon.terminate();daemon.wait(timeout=20);children.remove(daemon)
    passed('PASS-explicit-XDG-precedence',{'homeWorkNotImported':home_work,'homeCredentialNotImported':True,'realBrowserAndDaemon':True})
    # A different runtime directory must not evade the shared data-owner lock.
    alternate=os.environ.copy();alternate['XDG_RUNTIME_DIR']=str(temp/'chiso-competing-runtime')
    competing=run(candidate,'sessiond',env=alternate,ok=False)
    if competing[0]==0 or 'data already has an owner' not in competing[1]:
        raise RuntimeError('a second runtime escaped the shared data owner: '+competing[1])
    passed('PASS-cross-runtime-owner-fence',{'refusal':competing[1].strip()})
    phase='complete'
    result['status']='PASS-runtime-migration-core'
except Exception as error:
    result.update(status='FAIL-runtime-migration',failedPhase=phase,error=str(error))
    for session in list(browsers):
        try:
            (work/('FAIL-'+phase+'-snapshot.txt')).write_text(pw(session,'snapshot'))
            screenshot(session,'FAIL-'+phase)
        except Exception:pass
finally:
    # SSH/system deployment is independent of the user-store/PAM rehearsal.
    # Attempt it even if an earlier case failed, preserving both outcomes.
    if fixture_admitted:
        try:
            verify_system_deployment()
        except Exception as error:
            result.setdefault('failedCases',[]).append({'name':'FAIL-SSH-system-deploy','error':str(error)})
            if 'deployed' in browsers:
                try:
                    (work/'FAIL-SSH-browser-snapshot.txt').write_text(pw('deployed','snapshot'))
                    screenshot('deployed','FAIL-SSH-browser')
                    (work/'FAIL-SSH-browser-terminals.json').write_text(json.dumps(evaluate('deployed', '()=>Array.from({length:20},(_,i)=>window.__chiso?.snapshot(i+1))'), indent=2))
                except Exception:pass
                try:
                    deployment=os.environ.copy();deployment['PATH']=str(work/'shims')+os.pathsep+deployment['PATH']
                    _,screen=run('ssh','root@chiso-dtu','/usr/local/bin/chiso read-screen 1 --json',env=deployment,ok=False)
                    (work/'FAIL-SSH-daemon-screen.txt').write_text(screen)
                except Exception:pass
    for session in list(browsers):
        try:browser_close(session)
        except Exception:pass
    service('stop','chiso.service','chiso-sessiond.service','muxterm.service','muxterm-sessiond.service',ok=False)
    if system_deploy_owned:
        _,system_journal=run('sudo','journalctl','-u','chiso.service','-u','chiso-sessiond.service','-n','150','--no-pager',ok=False)
        (work/'system-service-journal.log').write_text(system_journal)
        run('sudo','systemctl','stop','chiso.service','chiso-sessiond.service',ok=False)
    if ssh_fixture_owned:
        _,sshd_journal=run('sudo','journalctl','-u','chiso-fixture-sshd-190.service','-n','80','--no-pager',ok=False)
        (work/'sshd.log').write_text(sshd_journal)
        run('sudo','systemctl','stop','chiso-fixture-sshd-190.service',ok=False)
    for child in reversed(children):
        child.terminate()
        try:child.wait(timeout=10)
        except subprocess.TimeoutExpired:child.kill();child.wait()
    _,journal=run('journalctl','--user','-u','chiso.service','-u','muxterm.service','-n','150','--no-pager',ok=False)
    (work/'service-journal.log').write_text(journal)
    if result.get('error') or result.get('failedCases'):
        result['status']='FAIL-runtime-migration'
    (work/'runtime-result.json').write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps(result,indent=2),flush=True)

if not result.get('status','').startswith('PASS'):
    raise SystemExit(1)
