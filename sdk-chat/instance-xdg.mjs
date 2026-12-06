import { lstatSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Chiso's own chat state (origin capabilities, connection markers, managed
// agent binaries, the server handoff) lives in THIS instance's XDG dirs. The
// sidecar's process.env carries the USER's XDG dirs so every agent harness
// child it spawns inherits them; the server records the instance's values as
// MUXTERM_INSTANCE_XDG_* (sdkSidecarXDGEnv in internal/server/sdk_chat.go).
// With an older server that does not set them, the instance and the user are
// the same, so falling back to the sidecar's own values is exactly right.
export function instanceXdg(name) {
  return chisoEnv(`MUXTERM_INSTANCE_XDG_${name}`) || process.env[`XDG_${name}`] || '';
}
export function instanceStateDir() {
  const base = instanceXdg('DATA_HOME') || join(homedir(), '.local', 'share');
  const canonical = join(base, 'chiso');
  const legacy = join(base, 'muxterm');
  if (lstatSync(canonical, { throwIfNoEntry: false })?.isDirectory()) return canonical;
  return statSync(legacy, { throwIfNoEntry: false }) ? legacy : canonical;
}
export function instanceRuntimeDir() {
  return instanceXdg('RUNTIME_DIR') || `/tmp/chiso-${process.getuid()}`;
}
// The XDG routing entries every `chiso mcp` / `connection-mcp` subprocess
// needs to reach this instance.
export function instanceMcpEnv() {
  const env = {};
  const runtime = instanceXdg('RUNTIME_DIR');
  const data = instanceXdg('DATA_HOME');
  if (runtime) env.XDG_RUNTIME_DIR = runtime;
  if (data) env.XDG_DATA_HOME = data;
  return env;
}

// An explicitly set canonical value (even empty) wins over the legacy alias.
export function chisoEnv(name) {
  const canonical = name.replace(/^(MUXTERM|CHISO)_/, 'CHISO_');
  const legacy = canonical.replace(/^CHISO_/, 'MUXTERM_');
  return Object.hasOwn(process.env, canonical) ? process.env[canonical] : process.env[legacy];
}
