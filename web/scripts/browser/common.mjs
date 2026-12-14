import http from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFile, statfs } from 'node:fs/promises';
import { createRequire } from 'node:module';
export const runtimeDir = process.env.CHISO_BROWSER_DIR || join(homedir(), '.cache/chiso-verification/browser');
export const descriptorPath = join(runtimeDir, 'service.json');
export const require = createRequire(import.meta.url);
export const version = require('playwright/package.json').version;
export async function descriptor() {
  const value = JSON.parse(await readFile(descriptorPath, 'utf8'));
  if (value.version.split('.').slice(0, 2).join('.') !== version.split('.').slice(0, 2).join('.'))
    throw new Error(`Shared browser uses Playwright ${value.version}; client uses ${version}. Use the service worktree's CLI/helper.`);
  const url = new URL(value.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('Shared browser descriptor must use private loopback');
  return value;
}
// Core HTTP avoids loading an extra fetch implementation in every verification client.
export function requestJSON(info, path, { method = 'POST', signal = AbortSignal.timeout(10000), allowMissing = false } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(`${info.url}/${path}`, { method, signal, headers: { Authorization: `Bearer ${info.token}` } }, response => {
      const chunks = []; let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 65536) { response.destroy(new Error('Shared browser control response exceeds limit')); return; }
        chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        const body = Buffer.concat(chunks).toString();
        if (allowMissing && response.statusCode === 404) { resolve({ released: true }); return; }
        if (response.statusCode !== 200) { reject(new Error(`Shared browser ${response.statusCode}: ${body}`)); return; }
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    });
    request.on('error', reject); request.end();
  });
}
export async function control(action) {
  return requestJSON(await descriptor(), action, { method: action === 'status' ? 'GET' : 'POST' });
}
export async function assertDiskDirectory(path) {
  const fs = await statfs(path);
  if (fs.type === 0x01021994 || fs.type === 0x858458f6)
    throw new Error(`Verification profiles/artifacts require disk storage: ${path}`);
}
