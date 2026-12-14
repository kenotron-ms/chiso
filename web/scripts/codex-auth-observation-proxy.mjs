// Integration fixture: hold one completed native credential observation.
// Payloads stay in memory and pass through unchanged; only receipts are saved.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [command, ...args] = process.argv.slice(2);
const protocol = args.includes('app-server');
const child = spawn(command, args, { stdio: protocol ? ['pipe', 'pipe', 'pipe'] : 'inherit' });
let inspector = false, version = '', held;
let clientKnown = false;
const pendingErrors = [];
const methods = new Map();
const control = process.env.CHISO_RUNTIME_VERIFY_AUTH_CONTROL;
const phases = new Set(['metadata-churn','authority-race-changed','authority-race-unavailable','ordinary']);
const diagnostic = data => {
  if (!control || !inspector) return;
  let phase='other';
  try {const value=readFileSync(join(control,'phase'),'utf8');if(phases.has(value))phase=value;}catch{}
  appendFileSync(join(control,'diagnostics.ndjson'),JSON.stringify({at:Date.now(),pid:process.pid,phase,version:/^1(?:-admission(?:-(?:start|resume|send))?)?$/.test(version)?version:'other',...data})+'\n');
};
const nativeError = line => {
  if (!clientKnown) {pendingErrors.push(line);return;}
  if (!inspector) {process.stderr.write(line+'\n');return;}
  // Never save native text, payloads, paths, keys or token material.
  for(const [kind,pattern] of [['refresh',/refresh/i],['invalid-grant',/invalid.grant/i],['token-reused',/token.reus/i],['credential-changed',/credential.*chang/i],['token-get',/failed to get token/i],['workload-identity',/workload.identity/i],['agent-identity',/agent.identity/i],['keyring',/keyring/i],['expired',/expir/i],['revoked',/revok/i],['http-unauthorized',/401|unauthorized/i],['http-forbidden',/403|forbidden/i],['http-bad-request',/400|bad.request/i],['proactive',/proactive/i],['scheduled',/scheduled/i],['network',/network|connect|transport/i],['deadline',/timeout|timed.out/i]]) {
    if(pattern.test(line))diagnostic({event:'native-warning',kind});
  }
};
if (protocol) {
  createInterface({input:child.stderr}).on('line',nativeError);
  createInterface({ input: process.stdin }).on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message.method === 'initialize') {
        inspector = message.params?.clientInfo?.name === 'chiso-auth-inspection';
        version = message.params?.clientInfo?.version || '';
        clientKnown=true;
        diagnostic({event:'inspection-start'});
        for(const line of pendingErrors.splice(0))nativeError(line);
      }
      if (message.id !== undefined) methods.set(message.id, message.method);
    } catch { /* Native owns protocol validation. */ }
    child.stdin.write(line + '\n');
  }).on('close', () => child.stdin.end());
  createInterface({ input: child.stdout }).on('line', line => {
    try {
      const message = JSON.parse(line), method = methods.get(message.id);
      methods.delete(message.id);
      if(inspector && method==='getAuthStatus') {
        const modes=new Set(['apikey','chatgpt','chatgptAuthTokens','headers','agentIdentity','personalAccessToken']);
        const mode=modes.has(message.result?.authMethod)?message.result.authMethod:'none-or-other';
        const tokenPresent=typeof message.result?.authToken==='string'&&message.result.authToken.length>0;
        const facts={event:'native-status',mode,tokenPresent,requiresAuth:message.result?.requiresOpenaiAuth===true};
        if(!tokenPresent)try {
          const file=JSON.parse(readFileSync(join(process.env.CODEX_HOME,'auth.json'),'utf8'));
          const token=file.tokens?.access_token,parts=typeof token==='string'?token.split('.'):[];
          const claims=parts.length===3?JSON.parse(Buffer.from(parts[1],'base64url')):{};
          Object.assign(facts,{fileReadable:true,fileTokenPresent:!!token,fileTokenHasThreeParts:parts.length===3,fileExpirationFuture:typeof claims.exp==='number'&&claims.exp>Date.now()/1000,fileIssuedInFuture:typeof claims.iat==='number'&&claims.iat>Date.now()/1000,lastRefreshRecent:typeof file.last_refresh==='string'&&Math.abs(Date.now()-Date.parse(file.last_refresh))<3600000});
        } catch {facts.fileReadable=false;}
        diagnostic(facts);
      }
      const active = message.result?.sessions?.some(session => session.isActive && session.sessionId === message.result.activeSessionId && session.userId && session.selectedWorkspaceAccountId);
      const final = method === 'accountSession/list' && active || method === 'getAuthStatus' && message.result?.authMethod === 'apikey' && message.result.authToken;
      let stage='send';try {const selected=readFileSync(join(control,'hold-stage'),'utf8');if(['send','start','resume'].includes(selected))stage=selected;}catch{}
      if (inspector && version === '1-admission-'+stage && final && message.result && control && existsSync(join(control, 'hold'))) {
        try {
          renameSync(join(control, 'hold'), join(control, 'claimed'));
          held = line;
          writeFileSync(join(control, 'held.json'), JSON.stringify({ actualNativeResult: true, method, version, pid: process.pid }));
          return;
        } catch { /* Another inspector claimed the fixture. */ }
      }
    } catch { /* Preserve the exact native line. */ }
    process.stdout.write(line + '\n');
  });
}
const timer = setInterval(() => {
  if (held && existsSync(join(control, 'release'))) { process.stdout.write(held + '\n'); held = undefined; }
}, 20);
child.on('error', () => { clearInterval(timer); process.exit(1); });
child.on('exit', (code, signal) => {
  clearInterval(timer);
  if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); }
  else process.exit(code ?? 1);
});
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
