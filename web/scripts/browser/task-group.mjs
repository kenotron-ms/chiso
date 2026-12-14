import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const pause = () => new Promise(resolve => setTimeout(resolve, 50));

// The task is spawned with detached:true; its PGID is its own PID, never the
// caller's or the independent shared browser service's process group.
export function ownedTaskGroup(child) {
  let stopping;
  const members = async () => {
    if (!child?.pid) return [];
    const { stdout } = await exec('ps', ['-axo', 'pid=,pgid=,stat='], { timeout: 5000 });
    return stdout.trim().split('\n').map(line => line.trim().split(/\s+/))
      .filter(([, group, state]) => Number(group) === child.pid && !state.startsWith('Z'))
      .map(([pid]) => Number(pid));
  };
  const signal = name => {
    if (!child?.pid || child.pid <= 1 || child.pid === process.pid) throw new Error('Invalid owned task group');
    try { process.kill(-child.pid, name); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  const wait = async ms => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (!(await members()).length) return true; await pause(); }
    return !(await members()).length;
  };
  const stop = () => stopping ||= (async () => {
    if (!(await members()).length) return;
    signal('SIGTERM');
    if (await wait(2000)) return;
    signal('SIGKILL'); // Scoped only to the task's new process group.
    if (!await wait(3000)) throw new Error(`Owned task group ${child.pid} did not stop`);
  })();
  return { members, stop };
}
