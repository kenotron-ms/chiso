#!/usr/bin/env python3
"""Rehearse launchd migration on a fresh disposable Mac, never the user's host."""
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import subprocess
import sys
import time
from urllib.request import urlopen

if sys.platform != 'darwin' or os.environ.get('GITHUB_ACTIONS') != 'true' or not os.environ.get('RUNNER_TEMP'):
    raise SystemExit('BLOCKED-Mac-launchd-DTU: fresh hosted Mac required')
temp = Path(os.environ['RUNNER_TEMP'])
work = temp / 'chiso-launchd-evidence'
work.mkdir(exist_ok=True)
home = Path.home()
agents = home / 'Library/LaunchAgents'
old_plist, new_plist = agents/'com.muxterm.plist', agents/'com.chiso.plist'
candidate = temp/'chiso-launchd-candidate/Muxterm.app/Contents/MacOS/muxterm-server'
published = temp/'chiso-launchd-published/Muxterm.app/Contents/MacOS/muxterm-server'
cli = temp/'chiso-launchd-tools/node_modules/@playwright/cli/playwright-cli.js'
local_bin = home/'.local/bin'
old_bin, new_bin = local_bin/'muxterm', local_bin/'chiso'
runtime = Path(os.environ.get('XDG_RUNTIME_DIR', os.environ.get('TMPDIR', '/tmp')))
roots = [(home/'.config', 'chiso', 'muxterm'), (home/'.local/share', 'chiso', 'muxterm'),
         (home/'Library/Caches', 'chiso', 'muxterm')]
if os.environ.get('XDG_RUNTIME_DIR'):
    roots.append((runtime, 'chiso', 'muxterm'))
else:
    roots.append((runtime, 'chiso-'+str(os.getuid()), 'muxterm-'+str(os.getuid())))
result = {'head': os.environ.get('GITHUB_SHA'), 'passed': []}
owned = False
browser = False
daemon_pids = set()
update_environment = {}


def run(*args, ok=True):
    p = subprocess.run(list(map(str, args)), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=120)
    if ok and p.returncode:
        raise RuntimeError(' '.join(map(str, args[:3]))+': '+p.stdout[-4000:])
    return p.returncode, p.stdout


def pw(command, *args):
    _, output = run('node', cli, '-s=launchd190', command, *args)
    with (work/'browser-actions.log').open('a') as log:
        log.write(output+'\n')
    if '### Error' in output:
        raise RuntimeError(output[-3000:])
    return output


def passed(name, data):
    result['passed'].append({'name': name, 'evidence': data})
    print(name+': '+json.dumps(data), flush=True)


def healthy():
    deadline = time.monotonic()+90
    while time.monotonic() < deadline:
        try:
            with urlopen('http://127.0.0.1:8360/api/health', timeout=2) as response:
                if response.status == 200:
                    return
        except Exception:
            pass
        time.sleep(1)
    raise RuntimeError('launchd server did not become healthy')


def daemon(binary):
    _, doctor = run(binary, 'doctor')
    (work/'doctor.txt').write_text(doctor)
    match = re.search(r'socket:\s+([^\n]+)', doctor)
    if not match:
        raise RuntimeError('doctor returned no daemon socket')
    _, pids = run('lsof', '-t', match.group(1).strip())
    found = {int(pid) for pid in pids.split()}
    if not found:
        raise RuntimeError('real launchd sessiond has no socket owner')
    daemons = set()
    for pid in found:
        _, command = run('ps', '-p', str(pid), '-o', 'args=')
        if not any(str(p) in command for p in (old_bin, new_bin)):
            raise RuntimeError('refusing foreign socket owner '+command)
        if 'sessiond' in command:
            daemons.add(pid)
    if len(daemons) != 1:
        raise RuntimeError('expected exactly one real launchd daemon: '+repr(daemons))
    daemon_pids.update(daemons)
    return sorted(daemons)


def stop_daemons():
    for pid in list(daemon_pids):
        code, command = run('ps', '-p', str(pid), '-o', 'args=', ok=False)
        if code:
            continue
        if 'sessiond' not in command or not any(str(p) in command for p in (old_bin, new_bin)):
            raise RuntimeError('refusing changed daemon owner '+command)
        os.kill(pid, signal.SIGTERM)
    deadline = time.monotonic()+30
    while time.monotonic() < deadline:
        if all(run('ps', '-p', str(pid), '-o', 'pid=', ok=False)[0] for pid in daemon_pids):
            daemon_pids.clear()
            return
        time.sleep(1)
    raise RuntimeError('owned launchd daemon did not stop')


def open_browser(stage, marker):
    global browser
    if browser:
        pw('close')
        browser = False
    profile=temp/'chiso-launchd-profiles'/stage
    profile.parent.mkdir(exist_ok=True)
    pw('open', 'http://127.0.0.1:8360/', '--browser=chrome', '--persistent', '--profile='+str(profile))
    browser = True
    expected_root = 'mux-app' if stage in ('legacy-launchd','rolled-back-launchd') else 'chiso-app'
    pw('run-code', """async(page)=>{
      await page.locator(ROOT).waitFor();
      await page.getByRole('button',{name:'Terminal',exact:true}).click();
      await page.waitForFunction(()=> (window.__chiso||window.__muxterm)?.isAuthoritative(1));
      await page.getByRole('textbox',{name:'Terminal input',exact:true}).focus();
      await page.keyboard.type(COMMAND);
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=> (window.__chiso||window.__muxterm)?.snapshot(1)?.rowText.some(line=>line.trim()===MARKER));
    }""".replace('ROOT', json.dumps(expected_root)).replace('COMMAND', json.dumps('echo '+marker)).replace('MARKER', json.dumps(marker)))
    pw('screenshot', '--filename='+str(work/(stage+'.png')))


def attachment(text):
    output = pw('eval', """async()=>{
      const form=new FormData();form.append('file',new File([TEXT],'launchd.txt',{type:'text/plain'}));
      const response=await fetch('/api/sdk-chat-attachments',{method:'POST',headers:{'X-Muxterm-Chat-Attachment':'1'},body:form});
      if(!response.ok)throw new Error(response.status+' '+await response.text());
      return response.json();
    }""".replace('TEXT', json.dumps(text)))
    match = re.search(r'### Result\n(.*?)\n### Ran Playwright code', output, re.S)
    return json.loads(match.group(1))['id']


def read_attachment(identifier, text):
    pw('eval', """async()=>{
      const response=await fetch('/api/sdk-chat-attachments/'+ID);
      if(!response.ok||await response.text()!==TEXT)throw new Error('attachment changed');
      return true;
    }""".replace('ID', json.dumps(identifier)).replace('TEXT', json.dumps(text)))


def install(binary):
    # The same safe operator restart boundary used by install.sh on macOS.
    had_plist = False
    for plist in (old_plist, new_plist):
        if plist.exists():
            had_plist = True
            run('launchctl', 'unload', plist, ok=False)
    if had_plist:
        deadline = time.monotonic()+45
        while True:
            try:
                urlopen('http://127.0.0.1:8360/api/health',timeout=2).close()
            except Exception:
                break
            if time.monotonic()>deadline:
                raise RuntimeError('old launchd web service did not stop')
            time.sleep(1)
    run(binary, 'install', '--addr', '127.0.0.1:8360')
    healthy()


try:
    for path in (old_plist, new_plist, old_bin, new_bin):
        if path.exists() or path.is_symlink():
            raise RuntimeError('BLOCKED-Mac-launchd-not-fresh: '+str(path))
    for base, canonical, legacy in roots:
        for name in (canonical, legacy):
            path = base/name
            if path.exists() or path.is_symlink():
                raise RuntimeError('BLOCKED-Mac-launchd-not-fresh: '+str(path))
    owned = True
    for key in ('CHISO_DISABLE_UPDATE_CHECK','MUXTERM_DISABLE_UPDATE_CHECK'):
        code,value=run('launchctl','getenv',key,ok=False)
        update_environment[key]=value.strip() if code==0 else None
        run('launchctl','setenv',key,'1')
    local_bin.mkdir(parents=True, exist_ok=True)
    shutil.copy2(published, old_bin)
    shutil.copy2(candidate, new_bin)
    install(old_bin)
    if not old_plist.exists() or new_plist.exists():
        raise RuntimeError('published baseline did not install the legacy launch agent')
    open_browser('legacy-launchd', 'MAC_LEGACY_LAUNCHD_OK')
    original_daemon = daemon(old_bin)
    old_attachment = attachment('MAC_LEGACY_ATTACHMENT')
    passed('PASS-Mac-legacy-launchd', {'label': plistlib.loads(old_plist.read_bytes())['Label'], 'realBrowserAndSessiond': True})
    existing_aliases = {
        base/name: os.readlink(base/name)
        for base, canonical, legacy in roots for name in (canonical, legacy)
        if (base/name).is_symlink()
    }
    install(new_bin)
    open_browser('upgraded-launchd', 'MAC_CHISO_LAUNCHD_OK')
    label = plistlib.loads(old_plist.read_bytes())['Label']
    if label != 'com.muxterm' or new_plist.exists() or daemon(new_bin) != original_daemon:
        raise RuntimeError('upgrade duplicated or renamed the existing supervisor/daemon')
    for base, canonical, legacy in roots:
        for name in (canonical, legacy):
            path = base/name
            if path.is_symlink() and os.readlink(path) != existing_aliases.get(path):
                raise RuntimeError('Mac upgrade created a state alias: '+str(path))
    read_attachment(old_attachment, 'MAC_LEGACY_ATTACHMENT')
    later_attachment = attachment('MAC_AFTER_UPGRADE')
    passed('PASS-Mac-launchd-upgrade', {'label': label, 'sameDaemon': True, 'sharedRoots': True, 'legacyAttachment': True})
    install(old_bin)
    open_browser('rolled-back-launchd', 'MAC_ROLLBACK_LAUNCHD_OK')
    read_attachment(later_attachment, 'MAC_AFTER_UPGRADE')
    install(new_bin)
    open_browser('retried-launchd', 'MAC_RETRY_LAUNCHD_OK')
    read_attachment(later_attachment, 'MAC_AFTER_UPGRADE')
    passed('PASS-Mac-launchd-rollback-retry', {'upgradeWritesPreserved': True, 'realBrowserAndSessiond': True})
    pw('close'); browser = False
    run('launchctl', 'unload', old_plist)
    old_plist.unlink()
    stop_daemons()
    retained = temp/'chiso-launchd-retained-state'
    retained.mkdir()
    for index, (base, canonical, legacy) in enumerate(roots):
        for name in (canonical, legacy):
            path = base/name
            if path.is_symlink():
                path.unlink()
        for name in (canonical, legacy):
            path = base/name
            if path.exists():
                shutil.move(path, retained/(str(index)+'-'+name))
    install(new_bin)
    if not new_plist.exists() or old_plist.exists() or plistlib.loads(new_plist.read_bytes())['Label'] != 'com.chiso':
        raise RuntimeError('clean install did not select canonical launchd identity')
    open_browser('clean-launchd', 'MAC_CLEAN_CHISO_LAUNCHD_OK')
    daemon(new_bin)
    for index, (base, canonical, legacy) in enumerate(roots):
        expected, absent = (canonical, legacy) if index < 3 else (legacy, canonical)
        if not (base/expected).is_dir() or (base/expected).is_symlink() or (base/absent).exists() or (base/absent).is_symlink():
            raise RuntimeError('Mac clean install did not create one real state directory in '+str(base))
    passed('PASS-Mac-clean-launchd', {'label': 'com.chiso', 'realBrowserAndSessiond': True})
    before = new_plist.read_bytes()
    old_plist.write_bytes(before.replace(b'com.chiso', b'com.muxterm'))
    code, output = run(new_bin, 'install', '--addr', '127.0.0.1:8360', ok=False)
    if code == 0 or 'independent com.chiso/com.muxterm launch agents' not in output or new_plist.read_bytes() != before:
        raise RuntimeError('independent launch agents were not refused: '+output)
    old_plist.unlink()
    passed('PASS-Mac-independent-launchd-refusal', {'canonicalPlistUnchanged': True, 'refusal': output.strip()})
    result['status'] = 'PASS-Mac-launchd-migration'
except Exception as error:
    result.update(status='FAIL-Mac-launchd-migration', error=str(error))
    if browser:
        try:
            (work/'FAIL-browser-snapshot.txt').write_text(pw('snapshot'))
            pw('screenshot', '--filename='+str(work/'FAIL-browser.png'))
        except Exception:
            pass
finally:
    if browser:
        try: pw('close')
        except Exception: pass
    if owned:
        for plist in (old_plist, new_plist):
            if plist.exists():
                run('launchctl', 'unload', plist, ok=False)
        try: stop_daemons()
        except Exception as error: result['cleanupError'] = str(error)
        for name in ('chiso','muxterm'):
            log=Path('/tmp')/(name+'.log')
            if log.exists(): shutil.copy2(log,work/(name+'-launchd-server.log'))
        for key,value in update_environment.items():
            if value is None: run('launchctl','unsetenv',key,ok=False)
            else: run('launchctl','setenv',key,value,ok=False)
    (work/'launchd-result.json').write_text(json.dumps(result, indent=2)+'\n')
    print(json.dumps(result, indent=2), flush=True)
if result.get('status') != 'PASS-Mac-launchd-migration' or result.get('cleanupError'):
    raise SystemExit(1)
