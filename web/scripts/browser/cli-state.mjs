import { readFileSync, writeFileSync, renameSync, statSync } from 'node:fs';
export function readCompletion(path, id, generation) {
  try {
    if (statSync(path).size > 4096) return;
    const value = JSON.parse(readFileSync(path, 'utf8'));
    return value.id === id && value.generation === generation && ['closing', 'complete'].includes(value.state) ? value : undefined;
  } catch { return; } // An unreadable/invalid receipt never authorizes success.
}
export function writeCompletion(path, value) {
  writeFileSync(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}
