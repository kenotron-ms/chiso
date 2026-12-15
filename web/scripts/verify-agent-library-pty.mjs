// Real Chromium + sessiond verification; run only on a disposable CI runner.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('Requires a disposable CI runner');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = '/home/ken/artifacts/agent-library-ci';
const container = 'chiso-agent-library-pty';
const base = 'http://127.0.0.1:18318';
const handoffURL = 'https://example.invalid/official-sign-in';
const callback = 'http://localhost:51121/callback?code=verification-placeholder';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const docker = (args, options = {}) => execFileSync('docker', args, {
  encoding: 'utf8', maxBuffer: 2 ** 20, ...options,
});
async function until(description, inspect, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await inspect();
    if (result) return result;
    await pause(100);
  }
  throw new Error('Timed out waiting for ' + description);
}
async function agent() {
  const response = await fetch(base + '/api/ai/library', { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  const data = await response.json();
  return data.agents.find(row => row.id === 'antigravity');
}
const fixture = [
  '#!/bin/bash',
  'set -eu',
  'verification_artifacts=/home/ken/artifacts/agent-library-ci',
  'case "$*" in',
  '  --version) printf "0.1.1\\n";;',
  "  '--settings {\"modelProvider\":\"\"} acp --login')",
  '    test -t 0 || exit 97',
  '    if printenv GEMINI_API_KEY >/dev/null || printenv GOOGLE_API_KEY >/dev/null; then exit 91; fi',
  '    printf "started\\n" >> "$verification_artifacts/launches"',
  '    printf "api-key-overrides-absent\\n" > "$verification_artifacts/input-evidence"',
  '    printf "https://example.invalid/official-sign-in\\r\\n"',
  '    read -r response',
  '    printf "received-length=" >> "$verification_artifacts/input-evidence"',
  '    printf "%s" "$response" | wc -c >> "$verification_artifacts/input-evidence"',
  '    response=""',
  '    printf "tty-size=" >> "$verification_artifacts/input-evidence"',
  '    stty size >> "$verification_artifacts/input-evidence"',
  '    printf "Protected return received\\r\\n"',
  '    ;;',
  '  *) exit 1;;',
  'esac',
].join('\n') + '\n';
let created = false;
let browser;
let page;
let succeeded = false;
let inputStarted = false;
let receivedOutput = '';
try {
  await mkdir(artifacts, { recursive: true });
  docker(['run', '-d', '--name', container,
    '-e', 'PATH=/home/agentverify/.local/bin:/usr/local/bin:/usr/bin:/bin',
    '-e', 'GEMINI_API_KEY=verification-override',
    '-e', 'GOOGLE_API_KEY=verification-override',
    '-e', 'MUXTERM_SDK_CHAT_SIDECAR=/opt/chiso/sdk-chat/sidecar.mjs',
    '-p', '127.0.0.1:18318:8313', 'chiso-agent-library-pty:ci', 'sleep', 'infinity']);
  created = true;
  assert.deepEqual(JSON.parse(docker(['inspect', container, '--format', '{{json .Mounts}}'])), []);
  docker(['exec', '--user', 'root', container, 'mkdir', '-p',
    '/opt/chiso', '/opt/verification', '/home/agentverify/.local/bin', artifacts]);
  docker(['cp', join(root, 'Makefile'), container + ':/opt/chiso/Makefile']);
  docker(['cp', join(root, 'web'), container + ':/opt/chiso/web']);
  docker(['cp', join(root, 'sdk-chat'), container + ':/opt/chiso/sdk-chat']);
  docker(['cp', join(artifacts, 'chiso'), container + ':/opt/verification/chiso']);
  docker(['exec', '-i', '--user', 'root', container, 'bash', '-c',
    'cat > /home/agentverify/.local/bin/agy'], { input: fixture });
  docker(['exec', '-i', '--user', 'root', container, 'bash', '-c',
    'cat > /opt/verification/air'], { input:
      '#!/bin/bash\nexec /opt/verification/chiso serve --addr 0.0.0.0:8313 --no-auth\n' });
  docker(['exec', '--user', 'root', container, 'bash', '-c', [
    'chmod 755 /opt/verification/chiso /opt/verification/air /home/agentverify/.local/bin/agy',
    'chown -R agentverify:agentverify /opt/chiso /opt/verification /home/agentverify/.local /home/ken/artifacts',
  ].join('\n')]);
  assert.equal(docker(['exec', container, 'id', '-u']).trim(), '1001');
  docker(['exec', '-d', container, 'bash', '-c',
    'cd /opt/chiso\nmake -o web-public -o sdk-chat-deps dev-local AIR=/opt/verification/air > ' +
    artifacts + '/server.log 2>&1']);
  await until('isolated server', async () => {
    try { return (await fetch(base + '/api/ai/library', { signal: AbortSignal.timeout(5000) })).ok; } catch { return false; }
  });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.route('https://example.invalid/**', route => route.fulfill({
    contentType: 'text/plain', body: 'Official browser handoff fixture',
  }));
  page = await context.newPage();
  page.setDefaultTimeout(60000);
  page.on('websocket', socket => {
    if (socket.url().includes('/api/ai/library/antigravity/terminal')) {
      socket.on('framereceived', event => {
        receivedOutput = (receivedOutput + event.payload.toString()).slice(-16384);
      });
    }
  });
  await page.goto(base);
  await page.getByRole('button', { name: 'Skip for now', exact: true }).click();
  await page.getByRole('region', { name: 'AI setup', exact: true }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  await page.getByRole('button', { name: /^Antigravity\./ }).click();
  // Shared dialogs project their controls through a slot; scope to the light-DOM details.
  const dialog = page.locator('chiso-agent-library .details');
  const toggle = dialog.getByRole('switch');
  if (await toggle.getAttribute('aria-checked') === 'true') {
    await toggle.click();
    await until('disabled intent', async () => !(await agent()).enabled);
  }
  await toggle.click();
  const terminal = page.locator('chiso-agent-terminal');
  await until('real PTY prompt', async () => terminal.evaluate(element => {
    const buffer = element.terminal?.buffer.active;
    if (!buffer) return false;
    return Array.from({ length: buffer.length }, (_, i) =>
      buffer.getLine(i)?.translateToString(true) || '').join('\n').includes('example.invalid');
  }));
  const operation = (await agent()).operation.id;
  console.log('Real PTY prompt ready for operation ' + operation);
  await page.evaluate(() => document.fonts.ready);
  const position = await terminal.evaluate(element => {
    const term = element.terminal;
    const buffer = term.buffer.active;
    let row = -1;
    for (let i = 0; i < buffer.length; i++) {
      if (buffer.getLine(i)?.translateToString(true).includes('example.invalid')) { row = i; break; }
    }
    const cell = term._core._renderService.dimensions.css.cell;
    return { row: row - buffer.viewportY, width: cell.width, height: cell.height, cols: term.cols };
  });
  assert(position.row >= 0 && position.width > 0 && position.height > 0);
  const screen = await terminal.locator('.xterm-screen').boundingBox();
  assert(screen);
  const x = screen.x + position.width * 12;
  const y = screen.y + position.height * (position.row + 0.5);
  await page.mouse.move(x, y);
  await page.waitForTimeout(150);
  await dialog.screenshot({ path: join(artifacts, 'auth-link-fixture.png') });
  const opened = context.waitForEvent('page');
  await page.mouse.click(x, y);
  const popup = await opened;
  await popup.waitForURL(handoffURL);
  await popup.waitForLoadState('domcontentloaded');
  assert.equal(await popup.locator('body').textContent(), 'Official browser handoff fixture');
  console.log('Public URL handoff verified through the terminal link');
  await popup.close();
  await page.bringToFront();

  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: /^Antigravity\./ }).click();
  assert.equal((await agent()).operation.id, operation);
  await terminal.locator('textarea').waitFor();
  await terminal.locator('[aria-label="Official agent setup terminal"][aria-busy="false"]').waitFor();
  await page.setViewportSize({ width: 840, height: 1000 });
  const cols = await until('PTY resize', async () => {
    const current = await terminal.evaluate(element => element.terminal.cols);
    return current < position.cols ? current : false;
  });
  console.log('Retained PTY resized from ' + position.cols + ' to ' + cols + ' columns');
  const input = terminal.locator('textarea');
  await input.focus();
  inputStarted = true;
  await input.pressSequentially(callback);
  await page.waitForTimeout(300);
  assert(!receivedOutput.includes(callback), 'Protected input appeared in PTY output');
  await input.press('Enter');
  const completed = await until('actual command receipt', async () => {
    const current = await agent();
    assert.equal(current.operation.id, operation, 'Operation was replayed');
    if (current.operation.state === 'failed') throw new Error(current.operation.error);
    return current.operation.state === 'complete' ? current : false;
  });
  assert.equal(completed.operation.exitCode, 0);
  assert.equal(completed.installation, 'present');
  assert.equal(completed.enabled, true);
  assert(!receivedOutput.includes(callback), 'Protected input appeared in PTY output');
  assert(!JSON.stringify(completed).includes(callback), 'Protected input appeared in public state');
  const evidence = docker(['exec', container, 'cat', artifacts + '/input-evidence']);
  assert(evidence.includes('api-key-overrides-absent'));
  assert.equal(Number(evidence.match(/received-length=\s*(\d+)/)?.[1]), callback.length);
  const size = evidence.match(/tty-size=(\d+)\s+(\d+)/);
  assert(size);
  assert.equal(Number(size[2]), cols);
  const launches = docker(['exec', container, 'cat', artifacts + '/launches']).trim().split('\n').length;
  assert.equal(launches, 1);
  await terminal.waitFor({ state: 'hidden' });
  await dialog.getByRole('switch', { name: 'Enabled', exact: true }).waitFor();
  await dialog.screenshot({ path: join(artifacts, 'auth-return-fixture.png') });
  const result = { passed: true, fixture: 'Antigravity protected-input CLI fixture',
    browserHandoff: true, inheritedAPIKeysCleared: true, protectedReturnReceived: true,
    protectedReturnEchoed: false, operation, launches, exitCode: 0, enabled: true,
    installation: 'present', ttyRows: Number(size[1]), ttyCols: Number(size[2]),
    initialCols: position.cols, authenticationClaimed: false };
  await writeFile(join(artifacts, 'verification.json'), JSON.stringify(result, null, 2) + '\n');
  succeeded = true;
  console.log(JSON.stringify(result));
} finally {
  if (!succeeded) {
    try {
      const current = await agent();
      const observed = { installation: current.installation, enabled: current.enabled,
        auth: current.auth, ready: current.ready, runtime: current.runtime,
        checking: current.checking, errorPresent: Boolean(current.error),
        uncertaintyPresent: Boolean(current.uncertainty), operation: current.operation ? {
          id: current.operation.id, kind: current.operation.kind, state: current.operation.state,
          pane: current.operation.pane, exitCode: current.operation.exitCode } : null };
      await writeFile(join(artifacts, 'verification.json'), JSON.stringify({ passed: false, observed }, null, 2) + '\n');
      console.log('Observed selected-agent state: ' + JSON.stringify(observed));
      if (page && !inputStarted) await page.screenshot({ path: join(artifacts, 'failure-before-input.png') });
    } catch (error) { console.log('Could not collect fixture diagnostics: ' + error.message); }
  }
  await browser?.close();
  if (created) {
    for (const file of ['server.log', 'input-evidence', 'launches']) {
      try { docker(['cp', container + ':' + artifacts + '/' + file, join(artifacts, file)]); }
      catch { /* An earlier setup failure may not have created the file. */ }
    }
    try { docker(['stop', '--timeout', '2', container]); } catch {}
    try { docker(['rm', container]); } catch {}
  }
}
