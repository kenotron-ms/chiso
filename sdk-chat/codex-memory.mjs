// Separate native utility process: no foreground thread, MCP connection or
// native-memory synchronization. The catalogue override is startup-only.
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { agentCommand } from './agent-command.mjs';

function metadata(text) {
  try { return JSON.parse(text); }
  catch { throw new Error('Codex returned invalid capability metadata'); }
}

function run(command, args, { input = '', signal, cwd, limit = 2 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], signal, cwd });
    let stdout = '', stderr = '', failure, killTimer;
    const stop = error => {
      failure ||= error;
      child.kill('SIGTERM');
      killTimer ||= setTimeout(() => child.kill('SIGKILL'), 1000);
      killTimer.unref();
    };
    const collect = key => chunk => {
      if (failure) return;
      if (key === 'stdout') stdout += chunk; else stderr += chunk;
      if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > limit)
        stop(new Error('Memory processor output exceeded its bound'));
    };
    child.stdout.setEncoding('utf8').on('data', collect('stdout'));
    child.stderr.setEncoding('utf8').on('data', collect('stderr'));
    // Never surface native stderr: it contains the supplied reference packet.
    child.on('error', () => stop(new Error('Codex memory processor could not run')));
    child.on('close', code => {
      clearTimeout(killTimer);
      failure ? reject(failure) : code !== 0
        ? reject(new Error('Codex memory processor failed; inspect the default Codex connection'))
        : resolve({ stdout, stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export async function processCodexMemory(cmd, instruction, deadline = Date.now() + 85000) {
  const command = agentCommand('codex', 'MUXTERM_CODEX_COMMAND');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
  const options = { signal: controller.signal, cwd: cmd.cwd };
  let directory;
  try {
    await mkdir(cmd.cwd, { recursive: true, mode: 0o700 });
    // Confirm the native capabilities and isolation controls before supplying
    // project evidence. The CLI release number does not determine support.
    const [{ stdout: rawCatalog }, { stdout: rawFeatures }, { stdout: rawMcp }, { stdout: help }] = await Promise.all([
      run(command, ['debug', 'models'], options),
      run(command, ['features', 'list'], options),
      run(command, ['mcp', 'list', '--json'], options),
      run(command, ['exec', '--help'], options),
    ]);
    const catalog = metadata(rawCatalog);
    if (!Array.isArray(catalog.models) || !catalog.models.length || catalog.models.length > 128)
      throw new Error('Codex model catalogue is unavailable');
    if (cmd.model && !catalog.models.some(model => model.slug === cmd.model))
      throw new Error('The saved default Codex model is unavailable');
    const features = rawFeatures.trim().split('\n').map(line => {
      const match = /^([\w.]+)\s+(stable|experimental|under development|deprecated|removed)\s+(true|false)$/.exec(line.trim());
      if (!match) throw new Error('Codex feature metadata changed');
      return { name: match[1], state: match[2] };
    });
    for (const required of ['shell_tool', 'hooks', 'plugins', 'apps', 'memories', 'multi_agent_v2', 'skip_host_skill_discovery'])
      if (!features.some(feature => feature.name === required)) throw new Error('Codex capability metadata changed');
    for (const model of catalog.models) {
      model.shell_type = 'disabled';
      model.apply_patch_tool_type = null;
      model.experimental_supported_tools = [];
      model.supports_search_tool = false;
      model.tool_mode = 'direct';
    }
    directory = await mkdtemp(join(cmd.cwd, 'codex-'));
    const catalogPath = join(directory, 'models.json');
    const answerPath = join(directory, 'answer.json');
    const schemaPath = join(directory, 'answer-schema.json');
    await writeFile(catalogPath, JSON.stringify(catalog), { mode: 0o600 });
    const fields = {
      path: { type: 'string', ...(cmd.purpose === 'learn' ? { pattern: '^learning/[a-z0-9][a-z0-9/-]{0,160}\\.md$' } : {}) },
      summary: { type: 'string', maxLength: 500 },
      body: { type: 'string', maxLength: 12000 },
      sources: { type: 'array', items: { type: 'object', additionalProperties: false,
        required: ['EventID', 'Quote'], properties: { EventID: { type: 'string' }, Quote: { type: 'string' } } } },
      ...(cmd.purpose === 'learn' ? { title: { type: 'string' }, remove: { type: 'boolean' } } : {}),
    };
    // Constrain the one native turn rather than paying to retry malformed paths.
    // The server still validates quotes, provenance and checked writes.
    await writeFile(schemaPath, JSON.stringify({ type: 'object', additionalProperties: false, required: ['pages'],
      properties: { pages: { type: 'array', maxItems: 12, items: { type: 'object', additionalProperties: false,
        required: Object.keys(fields), properties: fields } } } }), { mode: 0o600 });
    const config = {
      model_catalog_json: catalogPath, web_search: 'disabled', approval_policy: 'never',
      'tools.update_plan.enabled': false,
      'tools.experimental_request_user_input.enabled': false, project_doc_max_bytes: 0,
      'memories.generate_memories': false, 'memories.use_memories': false,
      include_environment_context: false, suppress_unstable_features_warning: true,
      developer_instructions: instruction,
      ...(cmd.effort ? { model_reasoning_effort: cmd.effort } : {}),
    };
    const servers = metadata(rawMcp);
    if (!Array.isArray(servers) || servers.length > 128) throw new Error('Codex MCP metadata changed');
    for (const server of servers) {
      if (typeof server.name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(server.name))
        throw new Error('Codex MCP configuration cannot be isolated');
      config[`mcp_servers.${server.name}.enabled`] = false;
    }
    // Dotted rows describe options under a parent gate already disabled here;
    // applying them afterward would replace that false value with a table.
    for (const feature of features) if (feature.name.includes('.') &&
        !features.some(parent => parent.name === feature.name.split('.')[0]))
      throw new Error('Codex nested capability metadata changed');
    // Newer CLIs warn before the model header for agents.enabled and reject
    // some advertised features as legacy -c keys. Keep strict validation.
    const noSubagents = /^\s*--no-subagents\b/m.test(help);
    if (!noSubagents) config['agents.enabled'] = false;
    const overrides = Object.entries(config).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]);
    if (noSubagents) overrides.push('--no-subagents');
    for (const feature of features) if (!feature.name.includes('.') && !['removed', 'deprecated'].includes(feature.state))
      overrides.push(feature.name === 'skip_host_skill_discovery' ? '--enable' : '--disable', feature.name);
    // Verify that this native binary accepts the restrictions before delivering
    // evidence. Unknown catalogue values are otherwise silently ignored.
    const checked = metadata((await run(command,
      ['-c', `model_catalog_json=${JSON.stringify(catalogPath)}`, 'debug', 'models'], options)).stdout);
    if (!Array.isArray(checked.models) || checked.models.length !== catalog.models.length ||
        checked.models.some(model => model.shell_type !== 'disabled' || model.apply_patch_tool_type !== null ||
          model.experimental_supported_tools?.length !== 0 || model.supports_search_tool !== false || model.tool_mode !== 'direct'))
      throw new Error('Codex did not accept the tools-disabled memory catalogue');
    const result = await run(command, ['exec', '--strict-config', '--ignore-user-config', '--ignore-rules', '--ephemeral',
      '--skip-git-repo-check', '--sandbox', 'read-only', '--cd', directory,
      ...(cmd.model ? ['--model', cmd.model] : []), ...overrides, '--output-schema', schemaPath, '--output-last-message', answerPath, '-'],
    { ...options, cwd: directory, input: cmd.content, limit: 512 * 1024 });
    // This header precedes all untrusted prompt/model text and is emitted by
    // the native CLI. Do not attribute a configured alias as an observed model.
    const header = /^OpenAI Codex v[^\r\n]+\r?\n--------\r?\nworkdir: [^\r\n]+\r?\nmodel: ([^\r\n]+)\r?\nprovider: openai\r?\n/.exec(result.stderr);
    if (!header || !catalog.models.some(model => model.slug === header[1]) || cmd.model && cmd.model !== header[1])
      throw new Error('Codex did not report the selected memory model');
    const answer = await readFile(answerPath, 'utf8');
    if (Buffer.byteLength(answer) > 64 * 1024) throw new Error('Learning output exceeded bound');
    let output;
    try { output = JSON.parse(answer.replace(/^```(?:json)?\s*|\s*```$/g, '')); }
    catch { throw new Error('Codex returned an invalid learning result'); }
    if (!Array.isArray(output.pages) || output.pages.length > 12) throw new Error('Invalid learning result');
    return { output, model: header[1] };
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
