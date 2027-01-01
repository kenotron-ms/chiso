#!/usr/bin/env python3
"""Pair the disposable Wolf through the normal Moonlight and local Wolf APIs."""
import argparse
import http.cookiejar
import json
import pathlib
import subprocess
import time
import urllib.request

p = argparse.ArgumentParser()
p.add_argument('--base', required=True)
p.add_argument('--container', required=True)
p.add_argument('--password-file', required=True)
a = p.parse_args()
password = pathlib.Path(a.password_file).read_text().strip()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))


def post(path, data):
    return opener.open(urllib.request.Request(a.base + '/api/' + path,
        data=json.dumps(data).encode(), headers={'Content-Type': 'application/json'}), timeout=30)


with post('login', {'name': 'viewer', 'password': password}):
    pass
with opener.open(a.base + '/api/hosts', timeout=15) as response:
    hosts = json.loads(response.readline())['hosts']
if hosts:
    raise RuntimeError('Expected a fresh Moonlight store; inspect existing pairing before continuing')
with post('host', {'address': '127.0.0.1', 'http_port': 47989}) as response:
    host = json.load(response)['host']
with post('pair', {'host_id': host['host_id']}) as response:
    pin = json.loads(response.readline())['Pin']
    requests = []
    for _ in range(50):
        pending = subprocess.check_output(['docker', 'exec', a.container, 'curl', '-fsS',
            '--unix-socket', '/run/user/wolf/wolf.sock', 'http://localhost/api/v1/pair/pending'])
        requests = json.loads(pending)['requests']
        if requests:
            break
        time.sleep(.1)
    if len(requests) != 1:
        raise RuntimeError('Ambiguous pairing; inspect the isolated room')
    payload = json.dumps({'pair_secret': requests[0]['pair_secret'], 'pin': pin})
    result = subprocess.check_output(['docker', 'exec', a.container, 'curl', '-fsS',
        '--unix-socket', '/run/user/wolf/wolf.sock', '-H', 'Content-Type: application/json',
        '-d', payload, 'http://localhost/api/v1/pair/client'])
    assert json.loads(result)['success']
    paired = json.loads(response.readline())
    assert paired['Paired']['host_id'] == host['host_id']
print('Paired Chromium; viewer account ready.')
