import { execFile } from 'node:child_process';

function authEnvironment(environment) {
  const config = JSON.parse(environment.OPENCODE_CONFIG_CONTENT || '{}');
  // An authentication command must not start the native goal driver against
  // either the owning account database or the retained private database.
  return { ...environment, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config,
    plugins: [...(config.plugins || []), '-opencode.goal'] }) };
}

function auth(command, operation, environment, cwd, input = '') {
  return new Promise((resolve, reject) => {
    const child = execFile(command, ['auth', operation, '--standalone', '--log-level', 'none'], {
      env: authEnvironment(environment), cwd, timeout: 10000, maxBuffer: 4 << 20,
    }, (error, stdout) => {
      // Native export output contains credentials. Neither it nor a child
      // error containing captured output may reach logs, events or the UI.
      if (error) reject(new Error(`OpenCode native credential ${operation} failed; reconnect its owning account before retrying.`));
      else resolve(stdout);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export async function importOpenCodeCredentials(command, ownerEnvironment, scopedEnvironment, cwd) {
  const exported = await auth(command, 'export', ownerEnvironment, cwd);
  let credentials;
  try { credentials = JSON.parse(exported); }
  catch { throw new Error('OpenCode returned an unsupported native credential export.'); }
  if (!Array.isArray(credentials) || credentials.some(row => !row || typeof row.id !== 'string' ||
      typeof row.integrationID !== 'string' || !['key', 'oauth', 'external'].includes(row.value?.type)))
    throw new Error('OpenCode returned an unsupported native credential export.');
  if (credentials.length) {
    // Use the first-party import contract. It retains native credential IDs,
    // selections and any newer tokens already saved in this private profile.
    // Session/goal tables and unrelated account data are never copied.
    await auth(command, 'import', scopedEnvironment, cwd, JSON.stringify(credentials));
  }
}
