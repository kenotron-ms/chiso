import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { instanceXdg } from './instance-xdg.mjs';

const reserved = new Set(['chiso', 'github', 'remote', 'microsoft_personal', 'muxterm_session']);
export const internalMcpEnv = name => /^(CHISO|MUXTERM)_/i.test(name);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = value => object(value) && Object.entries(value).every(([key, item]) =>
  key.length > 0 && !key.includes('\0') && typeof item === 'string' && !item.includes('\0'));

export function userMcpConfigPath() {
  return join(instanceXdg('CONFIG_HOME') || join(homedir(), '.config'), 'chiso', 'mcp.json');
}

// Read at chat construction, rather than sidecar startup. Invalid entries are
// independent; diagnostics never print commands, URLs, headers or credentials.
export function readUserMcp(file = userMcpConfigPath()) {
  let config;
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('file');
    config = JSON.parse(readFileSync(file, 'utf8'));
    if (!object(config) || !object(config.mcpServers)) throw new Error('shape');
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Chiso: common MCP configuration is invalid; user servers skipped');
    return [];
  }
  return Object.entries(config.mcpServers).flatMap(([name, value]) => {
    const validName = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name) && !reserved.has(name.toLowerCase());
    const validCommon = object(value) && (value.enabled === undefined || typeof value.enabled === 'boolean');
    let valid = validName && validCommon;
    if (valid && value.type === 'stdio') {
      valid = typeof value.command === 'string' && !!value.command.trim() && !value.command.includes('\0') &&
        (value.args === undefined || Array.isArray(value.args) && value.args.every(arg => typeof arg === 'string' && !arg.includes('\0'))) &&
        (value.env === undefined || strings(value.env) && Object.keys(value.env).every(key => !internalMcpEnv(key) && !key.includes('='))) &&
        value.url === undefined && value.headers === undefined;
    } else if (valid && value.type === 'http') {
      try {
        const url = new URL(value.url);
        valid = typeof value.url === 'string' && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash &&
          (value.headers === undefined || strings(value.headers) && Object.entries(value.headers).every(([key, item]) =>
            /^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(key) && !/[\r\n]/.test(item))) &&
          value.command === undefined && value.args === undefined && value.env === undefined;
      } catch { valid = false; }
    } else valid = false;
    if (!valid) {
      console.error('Chiso: invalid or reserved common MCP entry skipped');
      return [];
    }
    return value.enabled === false ? [] : [{ ...value, name }];
  });
}

// A stdio facade is understood by every supported harness. The bridge loads
// credentials from the private config file, never from process arguments.
export function userMcpServers(cwd = '') {
  const file = userMcpConfigPath();
  return readUserMcp(file).map(({ name }) => ({ name, command: process.execPath,
    args: [fileURLToPath(new URL('./user-mcp-bridge.mjs', import.meta.url)), file, name, ...(cwd ? [cwd] : [])], env: [] }));
}

export function userMcpServerMap(cwd = '') {
  return Object.fromEntries(userMcpServers(cwd).map(({ name, command, args }) => [name, { command, args }]));
}
