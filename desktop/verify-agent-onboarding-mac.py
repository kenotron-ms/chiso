#!/usr/bin/env python3
"""Observe fresh onboarding in the real Mac app and its private sessiond."""
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile
import time
import tomllib

if os.environ.get('GITHUB_ACTIONS') != 'true' or platform.system() != 'Darwin':
    raise SystemExit('Requires a disposable GitHub Actions Mac runner')

bundle = Path.cwd() / 'desktop/bin/Muxterm.app'
fixture_home = Path(tempfile.mkdtemp(prefix='ma-', dir='/tmp'))
support = fixture_home / 'Library/Application Support/muxterm-desktop'
captures = Path(os.environ['RUNNER_TEMP']) / 'agent-onboarding-captures'
captures.mkdir(exist_ok=True)
support.mkdir(parents=True)
(support / 'settings.json').write_text(json.dumps({'keepSessionsOnQuit': False}))
helper = captures / 'native-controls'
window = captures / 'native-window'

def wait_for(label, check, timeout=60):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(.2)
    raise AssertionError('Timed out: ' + label)

def has(label):
    return subprocess.run([helper, 'has-control', label], capture_output=True).returncode == 0

def regular_new_chat():
    return has('Session location') or has('Open agent settings')

def press(label):
    wait_for(label, lambda: has(label))
    subprocess.run([helper, 'press', label], check=True)

def capture(label):
    info = json.loads(subprocess.check_output([window, 'info'], text=True))
    subprocess.run(['screencapture', '-x', '-l', str(info['windowID']), str(captures / (label + '.png'))], check=True)

def launch():
    subprocess.run(['open', '-n', '--env', f'HOME={fixture_home}',
                    '--stdout', str(captures / 'app.log'), '--stderr', str(captures / 'app.log'),
                    '-a', str(bundle)], check=True)

def quit_app():
    subprocess.run(['osascript', '-e', 'with timeout of 15 seconds', '-e',
                    'tell application id "io.ampbox.muxterm.desktop" to quit', '-e', 'end timeout'], check=True)
    wait_for('Mac app exit', lambda: subprocess.check_output(
        ['osascript', '-e', 'tell application id "io.ampbox.muxterm.desktop" to get running'], text=True).strip() == 'false')

def saved_completion():
    for config in (support / 'local/config').rglob('config.toml'):
        if tomllib.loads(config.read_text()).get('ai', {}).get('onboarding_completed'):
            return True
    return False

try:
    subprocess.run(['xcrun', 'swiftc', 'desktop/verify-browser-focus-mac.swift', '-o', str(helper)], check=True)
    subprocess.run(['xcrun', 'swiftc', 'desktop/preview-window-mac.swift', '-o', str(window)], check=True)
    launch()
    wait_for('fresh shared grid', lambda: has('Skip for now'))
    capture('01-fresh-grid')
    agent = wait_for('native Claude tile', lambda: next((label for label in [
        'Claude Code. Not installed', 'Claude Code. Installed. Enabled',
        'Claude Code. Installed. Disabled'] if has(label)), None))
    press(agent)
    wait_for('native setup controls', lambda: has('Refresh Claude Code status'))
    capture('02-native-setup')
    press('Close')
    press('Skip for now')
    wait_for('acknowledged setup', saved_completion)
    wait_for('regular New Chat', regular_new_chat)
    if has('Skip for now'):
        raise AssertionError('Setup remained after acknowledged skip')
    capture('03-new-chat')
    press('Terminal')
    wait_for('real native sessiond', lambda: any(
        path.is_socket() for path in (support / 'local/runtime').rglob('sessiond.sock')))
    wait_for('real native pane', lambda: has('Close pane Pane 1'))
    capture('04-sessiond')
    quit_app()
    launch()
    wait_for('persisted ordinary app', lambda: has('Close pane Pane 1') or regular_new_chat())
    if has('Skip for now') or not saved_completion():
        raise AssertionError('Completion did not survive native app relaunch')
    capture('05-relaunch')
    print('Fresh Mac shared grid, native setup, skip, regular New Chat, real sessiond and relaunch persistence passed', flush=True)
except Exception:
    try:
        capture('failure')
    except Exception as error:
        print('Native failure capture unavailable:', error, flush=True)
    server_log = support / 'local/server.log'
    if server_log.exists():
        shutil.copy2(server_log, captures / 'failure-server.log')
    raise
finally:
    quit_app()
    shutil.rmtree(fixture_home)
