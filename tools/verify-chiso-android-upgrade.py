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


def run(*args, binary=False):
    return subprocess.check_output(args, text=not binary, stderr=subprocess.STDOUT)


def device(*args, binary=False):
    return run(adb, '-s', serial, *args, binary=binary)


def capture(name):
    (work / (name + '.png')).write_bytes(device('exec-out', 'screencap', '-p', binary=True))


def tree():
    device('shell', 'uiautomator', 'dump', '/sdcard/chiso-migration.xml')
    return device('exec-out', 'cat /sdcard/chiso-migration.xml')


def tap_label(labels, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        xml = tree()
        for node in ET.fromstring(xml).iter('node'):
            if any(node.get(key, '').strip() in labels for key in ('text', 'content-desc')):
                bounds = list(map(int, re.findall(r'\d+', node.get('bounds', ''))))
                if len(bounds) == 4:
                    device('shell', 'input', 'tap', str((bounds[0]+bounds[2])//2), str((bounds[1]+bounds[3])//2))
                    return
        time.sleep(1)
    raise RuntimeError('FAIL-Android-native-control: missing ' + repr(labels))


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


result = {'head': os.environ.get('GITHUB_SHA'), 'baseline': os.environ['CHISO_ANDROID_BASELINE_TAG']}
try:
    old_signer, new_signer = signer(source), signer(candidate)
    result['signerSha256'] = new_signer
    if old_signer != new_signer:
        raise RuntimeError('FAIL-Android-signing-identity: published and candidate certificates differ')
    badge = run(str(build / 'aapt'), 'dump', 'badging', str(candidate))
    if "package: name='io.ampbox.muxterm'" not in badge or "application-label:'Chiso'" not in badge:
        raise RuntimeError('FAIL-Android-package-identity: unexpected package or label')
    device('install', str(source))
    for permission in ('android.permission.RECORD_AUDIO', 'android.permission.POST_NOTIFICATIONS'):
        device('shell', 'pm', 'grant', package, permission)
    device('shell', 'am', 'start', '-n', activity, '--es', 'url', url)
    # Open the actual web terminal. The mobile sidebar may initially be hidden.
    time.sleep(5)
    try:
        tap_label({'Terminal'}, timeout=3)
    except RuntimeError:
        tap_label({'Show sidebar', 'Open sidebar'})
        tap_label({'Terminal'})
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
    # No URL extra: this launch must use the preference written by the old app.
    device('shell', 'am', 'start', '-n', activity)
    time.sleep(5)
    capture('chiso-terminal-after-upgrade')
    for _ in range(5):
        device('shell', 'input', 'keyevent', '4')
        time.sleep(1)
        if 'Change URL' in tree():
            break
    xml = tree()
    if 'Chiso' not in xml or 'Change URL' not in xml:
        raise RuntimeError('FAIL-Android-native-label: Chiso menu did not appear')
    capture('chiso-native-menu')
    tap_label({'Change URL'})
    xml = tree()
    if url not in xml:
        raise RuntimeError('FAIL-Android-saved-host: new native dialog did not read the old host')
    capture('chiso-saved-host')
    result.update(status='PASS-Android-signed-upgrade', package=package, savedHost=url,
                  browserFilesPreserved=len(before), permissionsPreserved=True)
except Exception as exc:
    result.update(status='FAIL-Android-signed-upgrade', error=str(exc))
    try:
        capture('FAIL-Android-upgrade')
        (work / 'FAIL-Android-ui.xml').write_text(tree())
    except Exception:
        pass
    raise
finally:
    (work / 'android-result.json').write_text(json.dumps(result, indent=2)+'\n')
    print(json.dumps(result, indent=2), flush=True)
