#!/usr/bin/env python3
"""Inspect a signed upgrade using a real Android WebView and sessiond host."""
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import time
import xml.etree.ElementTree as ET

if os.environ.get('GITHUB_ACTIONS') != 'true' or not os.environ.get('RUNNER_TEMP'):
    raise SystemExit('BLOCKED-Android-DTU-boundary: disposable runner required')
work = Path(os.environ['CHISO_ANDROID_DTU_WORK'])
serial = os.environ['CHISO_ANDROID_DTU_SERIAL']
if serial != 'emulator-5580':
    raise SystemExit('BLOCKED-Android-DTU-boundary: unexpected emulator identity')
sdk = Path(os.environ['ANDROID_HOME'])
adb = str(sdk / 'platform-tools/adb')
build = sdk / 'build-tools/34.0.0'
package = 'io.ampbox.muxterm'
activity = package + '/.MainActivity'
url = 'http://127.0.0.1:8340/'
source = Path(os.environ['RUNNER_TEMP']) / 'chiso-android-baseline' / ('Muxterm-' + os.environ['CHISO_ANDROID_BASELINE_TAG'].removeprefix('v') + '-android.apk')
candidate = Path(os.environ['CHISO_ANDROID_CANDIDATE_APK'])
ui_observation = 0


def run(*args, binary=False):
    return subprocess.check_output(args, text=not binary, stderr=subprocess.STDOUT)


def device(*args, binary=False):
    return run(adb, '-s', serial, *args, binary=binary)


def capture(name):
    (work / (name + '.png')).write_bytes(device('exec-out', 'screencap', '-p', binary=True))


def observe_webview(name):
    observation = work / 'failed-webview-dom.json'
    observation.unlink(missing_ok=True)
    observer = Path(os.environ['RUNNER_TEMP']) / 'chiso-frida-python/bin/python'
    check = subprocess.run([str(observer), 'tools/observe-chiso-android-webview.py'],
                           text=True, capture_output=True, timeout=70)
    (work / (name + '-observer.log')).write_text(check.stdout + check.stderr)
    if check.returncode or not observation.exists():
        raise RuntimeError('FAIL-Android-draft-observer: ' + name)
    state = json.loads(observation.read_text())
    (work / (name + '-webview.json')).write_text(json.dumps(state, indent=2) + '\n')
    return state.get('draftRecovery', {})


def tree():
    global ui_observation
    ui_observation += 1
    remote = '/sdcard/chiso-190-ui-' + str(ui_observation) + '.xml'
    # During the first WebView launch, UIAutomator can return an empty-root
    # diagnostic before an accessibility hierarchy exists. Keep observing the
    # same fresh emulator instead of treating that transient as XML.
    try:
        dump = device('shell', 'uiautomator', 'dump', remote)
        raw = device('exec-out', 'cat', remote)
        with (work/'ui-observations.log').open('a') as log:
            log.write(str(ui_observation)+' '+dump.strip()+'\n')
    except subprocess.CalledProcessError as error:
        (work / 'last-ui-observation.txt').write_text(str(error.output))
        return None
    start, end = raw.find('<?xml'), raw.rfind('</hierarchy>')
    if start < 0 or end < 0:
        (work / 'last-ui-observation.txt').write_text(raw)
        return None
    xml = raw[start:end+len('</hierarchy>')]
    try:
        ET.fromstring(xml)
    except ET.ParseError:
        (work / 'last-ui-observation.txt').write_text(raw)
        return None
    return xml


def control_bounds(xml, labels):
    if not xml:
        return []
    expected = {label.casefold() for label in labels}
    result = []
    for node in ET.fromstring(xml).iter('node'):
        if node.get('package') != package or node.get('enabled') != 'true':
            continue
        if not any(node.get(key, '').strip().casefold() in expected for key in ('text', 'content-desc')):
            continue
        bounds = list(map(int, re.findall(r'\d+', node.get('bounds', ''))))
        if len(bounds) == 4 and bounds[2] > bounds[0] >= 0 and bounds[3] > bounds[1] >= 0:
            result.append(bounds)
    return result


def tap_label(labels, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        matches = control_bounds(tree(), labels)
        if matches:
            left, top, right, bottom = matches[0]
            device('shell', 'input', 'tap', str((left+right)//2), str((top+bottom)//2))
            return
        time.sleep(1)
    raise RuntimeError('FAIL-Android-native-control: missing ' + repr(labels))


def tap_message_input():
    # The pinned old WebView exposes this textarea as an unnamed EditText.
    # Select the unique live editor from a fresh hierarchy, not stale bounds.
    xml = wait_visible_text('Android recovery content comes from the live server.')
    fields = [node for node in ET.fromstring(xml).iter('node')
              if node.get('package') == package and node.get('class') == 'android.widget.EditText'
              and node.get('enabled') == 'true']
    if len(fields) != 1:
        raise RuntimeError('FAIL-Android-message-editor: expected one live editor')
    left, top, right, bottom = map(int, re.findall(r'\d+', fields[0].get('bounds', '')))
    if right <= left or bottom <= top:
        raise RuntimeError('FAIL-Android-message-editor: empty bounds')
    device('shell', 'input', 'tap', str((left+right)//2), str((top+bottom)//2))


def tap_terminal_input(timeout=30):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        xml=tree()
        if control_bounds(xml, {'Terminal input'}):
            tap_label({'Terminal input'})
            return
        # This WebView exposes xterm's textarea as an unlabeled EditText.
        # Scope it to the confirmed terminal page, not a native URL dialog.
        if xml and control_bounds(xml, {'Choose pane'}):
            fields=[node for node in ET.fromstring(xml).iter('node')
                    if node.get('package')==package and node.get('class')=='android.widget.EditText'
                    and node.get('enabled')=='true']
            if len(fields)==1:
                bounds=list(map(int,re.findall(r'\d+',fields[0].get('bounds',''))))
                if len(bounds)==4 and bounds[2]>bounds[0]>=0 and bounds[3]>bounds[1]>=0:
                    device('shell','input','tap',str((bounds[0]+bounds[2])//2),str((bounds[1]+bounds[3])//2))
                    return
        time.sleep(1)
    raise RuntimeError('FAIL-Android-terminal-input: no unique editable field in the real terminal page')


def wait_visible_text(fragment, timeout=30):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        xml=tree()
        if xml:
            for node in ET.fromstring(xml).iter('node'):
                if node.get('package')!=package:
                    continue
                if not any(fragment in node.get(key,'') for key in ('text','content-desc')):
                    continue
                bounds=list(map(int,re.findall(r'\d+',node.get('bounds',''))))
                if len(bounds)==4 and bounds[2]>bounds[0]>=0 and bounds[3]>bounds[1]>=0:
                    return xml
        time.sleep(1)
    raise RuntimeError('FAIL-Android-visible-content: missing '+fragment)


def signer(apk):
    text = run(str(build / 'apksigner'), 'verify', '--print-certs', str(apk))
    return re.search(r'certificate SHA-256 digest: (\w+)', text).group(1)


def private_bytes(path):
    return device('exec-out', 'cat ' + shlex.quote(path), binary=True)


def browser_snapshot():
    prefix = '/data/user/0/' + package + '/'
    paths = device('shell', 'find', prefix + 'app_webview', '-type', 'f').splitlines()
    hashes = {}
    for path in paths:
        path = path.strip()
        if '/Local Storage/leveldb/' in path and not path.endswith('/LOCK'):
            hashes[path.removeprefix(prefix)] = hashlib.sha256(private_bytes(path)).hexdigest()
    if not hashes:
        raise RuntimeError('FAIL-Android-WebView-state: no local storage persisted by the real app')
    return hashes


logcat = None
result = {'head': os.environ.get('GITHUB_SHA'), 'baseline': os.environ['CHISO_ANDROID_BASELINE_TAG']}
try:
    (work / 'webview-provider.txt').write_text(device('shell','dumpsys','webviewupdate'))
    device('shell','setprop','log.tag.muxterm','VERBOSE')
    logcat = subprocess.Popen([adb,'-s',serial,'logcat','-b','all','-v','threadtime'], stdout=(work/'app-lifecycle.log').open('w'), stderr=subprocess.STDOUT)
    old_signer, new_signer = signer(source), signer(candidate)
    result['signerSha256'] = new_signer
    if old_signer != new_signer:
        raise RuntimeError('FAIL-Android-signing-identity: published and candidate certificates differ')
    badge = run(str(build / 'aapt'), 'dump', 'badging', str(candidate))
    if "package: name='io.ampbox.muxterm'" not in badge or not any(label in badge for label in ["application-label:'Chiso'", "application-label:'Chiso Data Transfer'"]):
        raise RuntimeError('FAIL-Android-package-identity: unexpected package or label')
    device('install', str(source))
    # Model an already configured legacy installation before its first launch
    # in this fresh emulator, so an older APK can never fall back to its public
    # default host while the URL intent is being checked.
    package_state = device('shell', 'dumpsys', 'package', package)
    package_list = device('shell', 'cmd', 'package', 'list', 'packages', '-U', '--user', '0', package)
    (work / 'package-metadata.txt').write_text(package_state+'\n'+package_list)
    uid_match = re.search(r'(?:userId|appId)=(\d+)', package_state) or re.search(r'uid:(\d+)', package_list)
    if not uid_match:
        raise RuntimeError('FAIL-Android-package-uid: installed package UID unavailable')
    uid = uid_match.group(1)
    prefs_dir = '/data/user/0/' + package + '/shared_prefs'
    fixture = work / 'legacy-host-preference.xml'
    fixture.write_text('<?xml version="1.0" encoding="utf-8"?><map><string name="url">' + url + '</string></map>')
    device('shell', 'mkdir', '-p', prefs_dir)
    device('push', str(fixture), prefs_dir + '/muxterm_wrapper.xml')
    device('shell', 'chown', '-R', uid + ':' + uid, prefs_dir)
    device('shell', 'restorecon', '-RF', prefs_dir)
    for permission in ('android.permission.RECORD_AUDIO', 'android.permission.POST_NOTIFICATIONS'):
        device('shell', 'pm', 'grant', package, permission)
    device('shell', 'am', 'start', '-n', activity, '--es', 'url', url)
    # A fresh emulator may still be warming its first WebView after boot.
    # Wait for either the terminal action or its sidebar opener, then interact
    # through the actual accessibility controls.
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        xml = tree()
        if control_bounds(xml, {'Terminal'}):
            tap_label({'Terminal'})
            break
        if control_bounds(xml, {'Open navigation', 'Show sidebar', 'Open sidebar'}):
            tap_label({'Open navigation', 'Show sidebar', 'Open sidebar'})
        time.sleep(1)
    else:
        raise RuntimeError('FAIL-Android-WebView-readiness: real app did not expose its terminal')
    time.sleep(3)
    capture('legacy-terminal')
    device('shell', 'am', 'force-stop', package)
    prefs_path = '/data/user/0/' + package + '/shared_prefs/muxterm_wrapper.xml'
    prefs = private_bytes(prefs_path)
    if url.encode() not in prefs:
        raise RuntimeError('FAIL-Android-saved-host: baseline did not save the requested host')
    before = browser_snapshot()
    device('install', '-r', str(candidate))
    if private_bytes(prefs_path) != prefs or browser_snapshot() != before:
        raise RuntimeError('FAIL-Android-in-place-data: installation changed preferences or browser data')
    permissions = device('shell', 'dumpsys', 'package', package)
    for permission in ('android.permission.RECORD_AUDIO', 'android.permission.POST_NOTIFICATIONS'):
        if not re.search(re.escape(permission) + r': granted=true', permissions):
            raise RuntimeError('FAIL-Android-permission-continuity: ' + permission)
    result.update(package=package, savedHost=url, browserFilesPreserved=len(before), permissionsPreserved=True)
    # No URL extra: this launch must use the preference written by the old app.
    device('shell', 'am', 'start', '-n', activity)
    # Require the actual upgraded WebView to load and accept keyboard input.
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        xml = tree() or ''
        if control_bounds(xml, {'Terminal'}):
            tap_label({'Terminal'})
            break
        if control_bounds(xml, {'Open navigation', 'Show sidebar', 'Open sidebar'}):
            tap_label({'Open navigation', 'Show sidebar', 'Open sidebar'})
        time.sleep(1)
    else:
        raise RuntimeError('FAIL-Android-post-upgrade-WebView: terminal never appeared')
    capture('chiso-before-terminal-input')
    (work/'before-terminal-input.xml').write_text(tree() or '')
    tap_terminal_input()
    marker = 'androidpostupgradeok'
    # Let the real IME finish opening, then pace ordinary lowercase key events.
    # A single all-caps input-text batch produced an extra token on Gboard.
    time.sleep(1)
    for character in 'echo ' + marker:
        if character == ' ':
            device('shell', 'input', 'keyevent', '62')
        else:
            device('shell', 'input', 'text', character)
        time.sleep(0.1)
    device('shell', 'input', 'keyevent', '66')
    host = os.environ['CHISO_DTU_BINARY']
    deadline = time.monotonic() + 45
    observed = None
    while time.monotonic() < deadline and observed is None:
        for workspace in json.loads(run(host, 'workspace', 'list', '--json')):
            attached = json.loads(run(host, 'session', 'attach', workspace['workspaceId'], '--json'))
            for pane in attached['panes']:
                screen = json.loads(run(host, 'read-screen', str(pane['paneId']), '--workspace', workspace['workspaceId'], '--json'))
                if marker in [line.strip() for line in screen.get('text', '').splitlines()]:
                    observed = screen
                    break
        time.sleep(1)
    if observed is None:
        raise RuntimeError('FAIL-Android-post-upgrade-terminal: native keyboard input produced no sessiond output')
    (work / 'post-upgrade-sessiond-screen.json').write_text(json.dumps(observed, indent=2)+'\n')
    result['postUpgradeTerminal'] = {'keyboardInput': True, 'sessiondOutput': marker, 'workspaceId': observed['workspaceId'], 'paneId': observed['paneId']}
    capture('chiso-terminal-after-upgrade')
    ime = device('shell', 'dumpsys', 'input_method')
    (work/'ime-before-web-controls.txt').write_text(ime)
    if re.search(r'(?:mInputShown|mIsInputViewShown|isInputViewShown)=true', ime):
        device('shell', 'input', 'keyevent', '4')
        time.sleep(1)
    # Complete web interactions before entering native dialogs; every dump
    # has its own file so an old native-window XML cannot be reused.
    # Exercise a web popover on the same old WebView that previously threw
    # on the notification library's unguarded showPopover call.
    if not control_bounds(tree(), {'Close navigation'}):
        tap_label({'Open navigation', 'Show sidebar', 'Open sidebar'})
    capture('chiso-web-navigation')
    if not control_bounds(tree(), {'Android draft recovery'}):
        tap_label({'Chat'})
    tap_label({'Android draft recovery'})
    wait_visible_text('Android recovery content comes from the live server.')
    tap_label({'Activity'})
    activity_xml = wait_visible_text('Completed')
    (work/'chiso-web-popover.xml').write_text(activity_xml)
    capture('chiso-web-popover')
    tap_label({'Android recovery content comes from the live server.'})
    tap_message_input()
    device('shell', 'input', 'text', 'ANDROID_RECOVERY_DRAFT')
    time.sleep(1)
    warm = observe_webview('draft-warm')
    if not warm.get('controlled') or warm.get('draft') != 'ANDROID_RECOVERY_DRAFT' or not warm.get('serverNote'):
        raise RuntimeError('FAIL-Android-draft-warm: ' + json.dumps(warm))
    closed_pid = device('shell', 'pidof', package)
    device('shell', 'am', 'force-stop', package)
    remaining = subprocess.run([adb, '-s', serial, 'shell', 'pidof', package], capture_output=True, text=True)
    if remaining.stdout.strip():
        raise RuntimeError('FAIL-Android-draft-process-still-running')
    # This disposable runner proves that a cold client cannot restore a
    # protected view without its backend, then restores ordinary drafts online.
    try:
        run('systemctl', '--user', 'stop', 'chiso.service')
        health = subprocess.run(['curl', '--max-time', '3', '--fail', '--silent', url + 'api/health'], capture_output=True)
        if health.returncode == 0:
            raise RuntimeError('FAIL-Android-host-still-reachable')
        run('systemctl', '--user', 'is-active', '--quiet', 'chiso-sessiond.service')
        device('shell', 'am', 'start', '-n', activity)
        unavailable_until = time.monotonic() + 5
        while time.monotonic() < unavailable_until:
            if 'ANDROID_RECOVERY_DRAFT' in (tree() or ''):
                raise RuntimeError('FAIL-Android-protected-draft-restored-without-backend')
            time.sleep(0.5)
        capture('chiso-cold-unavailable')
    finally:
        run('systemctl', '--user', 'start', 'chiso.service')
    for _ in range(30):
        if subprocess.run(['curl', '--max-time', '2', '--fail', '--silent', url + 'api/health'], capture_output=True).returncode == 0:
            break
        time.sleep(1)
    else:
        raise RuntimeError('FAIL-Android-host-recovery')
    device('shell', 'am', 'force-stop', package)
    started = time.monotonic()
    device('shell', 'am', 'start', '-n', activity)
    wait_visible_text('ANDROID_RECOVERY_DRAFT', timeout=45)
    cold = observe_webview('cold-online')
    if not cold.get('controlled') or cold.get('chatId') != '22000000000000000000000000000013' or cold.get('draft') != 'ANDROID_RECOVERY_DRAFT' or not cold.get('serverNote'):
        raise RuntimeError('FAIL-Android-cold-online-draft: ' + json.dumps(cold))
    capture('chiso-cold-online')
    result['draftRecovery'] = {'fullProcessClose': True, 'closedPid': closed_pid,
        'coldUnreachableDraftRestored': False, 'onlineBackendAvailable': True,
        'sessiondAlive': True, 'controlled': True, 'chat': cold['chatId'],
        'onlineDraftRestored': True, 'serverNote': True,
        'restoreSeconds': round(time.monotonic() - started, 3)}
    for _ in range(5):
        device('shell', 'input', 'keyevent', '4')
        time.sleep(1)
        if 'Change URL' in (tree() or ''):
            break
    xml = tree() or ''
    if 'Chiso' not in xml or 'Change URL' not in xml:
        raise RuntimeError('FAIL-Android-native-label: Chiso menu did not appear')
    capture('chiso-native-menu')
    tap_label({'Change URL'})
    xml = tree() or ''
    if url not in xml:
        raise RuntimeError('FAIL-Android-saved-host: new native dialog did not read the old host')
    capture('chiso-saved-host')
    # Observe the installed icon through the real Android launcher after the
    # in-place upgrade; APK resource names alone do not prove its appearance.
    device('shell', 'input', 'keyevent', '3')
    display = device('shell', 'wm', 'size')
    width, height = map(int, re.findall(r'(\d+)x(\d+)', display)[-1])
    time.sleep(1)
    device('shell', 'input', 'swipe', str(width//2), str(height*9//10),
           str(width//2), str(height//5), '500')
    deadline = time.monotonic() + 30
    launcher_icon = None
    while time.monotonic() < deadline:
        xml = tree()
        if xml:
            for node in ET.fromstring(xml).iter('node'):
                owner = node.get('package', '')
                if 'launcher' not in owner.lower() or node.get('enabled') != 'true':
                    continue
                if not any(node.get(key, '').strip() == 'Chiso' for key in ('text', 'content-desc')):
                    continue
                bounds = list(map(int, re.findall(r'\d+', node.get('bounds', ''))))
                if len(bounds) == 4 and bounds[2] > bounds[0] >= 0 and bounds[3] > bounds[1] >= 0:
                    launcher_icon = (owner, bounds)
                    break
        if launcher_icon:
            break
        time.sleep(1)
    if launcher_icon is None:
        raise RuntimeError('FAIL-Android-launcher-icon: upgraded Chiso absent from real app drawer')
    (work/'chiso-launcher.xml').write_text(xml)
    capture('chiso-launcher')
    owner, (left, top, right, bottom) = launcher_icon
    device('shell', 'input', 'tap', str((left+right)//2), str((top+bottom)//2))
    wait_visible_text('Server URL')
    result['launcher'] = {'package': owner, 'label': 'Chiso',
                          'openedInstalledApp': True, 'screenshot': 'chiso-launcher.png'}
    result.update(status='PASS-Android-signed-upgrade', package=package, savedHost=url,
                  browserFilesPreserved=len(before), permissionsPreserved=True)
except Exception as exc:
    result.update(status='FAIL-Android-signed-upgrade', error=str(exc))
    try:
        capture('FAIL-Android-upgrade')
        (work / 'FAIL-Android-ui.xml').write_text(tree() or 'No hierarchy available')
    except Exception:
        pass
    # Observe the unchanged release APK only after the real assertion failed.
    # This never changes the verdict or enables debugging in a release build.
    try:
        observer = Path(os.environ['RUNNER_TEMP'])/'chiso-frida-python/bin/python'
        diagnostic = subprocess.run([str(observer), 'tools/observe-chiso-android-webview.py'],
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=120)
        (work/'failed-webview-observer.log').write_text(diagnostic.stdout)
        result['failureObserverExit'] = diagnostic.returncode
    except Exception as diagnostic_error:
        (work/'failed-webview-observer.log').write_text(str(diagnostic_error))
    raise
finally:
    if logcat is not None:
        logcat.terminate()
        logcat.wait(timeout=10)
    try:
        (work / 'app-logcat.txt').write_text(device('logcat', '-d', '-t', '1200'))
        (work / 'app-exit-info.txt').write_text(device('shell','dumpsys','activity','exit-info',package))
        (work / 'app-crash-buffer.txt').write_text(device('logcat','-b','crash','-d'))
    except Exception:
        pass
    (work / 'android-result.json').write_text(json.dumps(result, indent=2)+'\n')
    print(json.dumps(result, indent=2), flush=True)
