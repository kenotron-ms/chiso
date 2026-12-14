// An owned Responses endpoint for real native Codex integration verification.
// It controls inference timing, never replaces the app-server or its receipts.
import http from 'node:http';

export async function startRuntimeProvider() {
  const observations = [];
  const held = new Set();
  let released = false;
  let rejectAuth = false;
  let next = 0;
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const id = ++next;
    const path = new URL(request.url, 'http://owned.invalid').pathname;
    if (!path.endsWith('/responses')) {
      // Synthetic credentials cannot authenticate to vendor services. Keep
      // background metadata/refresh I/O inside this owned transport instead.
      // A deliberate denied refresh still exercises Native's permanent fence.
      const refresh = path === '/oauth/token', denied = refresh && rejectAuth;
      const routing = path.endsWith('/accounts/check');
      // Match the native fixture's workspace-routing response; absent optional
      // plugin/MCP metadata is non-retryable, not an artificial 503 storm.
      const status = routing ? 200 : refresh ? denied ? 401 : 503 : 404;
      const account = String(request.headers['chatgpt-account-id'] || 'fixture-workspace');
      const payload = routing ? {accounts:[{id:account,workspace_backend_origin:`http://127.0.0.1:${server.address().port}`,account_routing_override:'NO_CONSTRAINT'}]}
        : {error:denied ? 'invalid_grant' : refresh ? 'temporarily_unavailable' : 'owned_metadata_not_found'};
      observations.push({ id, path, kind:refresh ? 'auth-refresh' : 'background-metadata', status });
      response.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store' });
      response.end(JSON.stringify(payload));
      return;
    }
    const hold = body.includes('PRIMARY_HOLD_264') && !released;
    const steered = body.includes('CHURN_STEER_CONFIRMED');
    observations.push({ id, path: request.url, hold, steered, fixtureApiKey: request.headers.authorization === 'Bearer fixture-native-api-key-fixture-workspace', fixtureOAuth: /^Bearer eyJ/.test(request.headers.authorization || '') });
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    let sequence = 0;
    const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`);
    const envelope = { id: `resp_fixture_${id}`, object: 'response', created_at: Math.floor(Date.now() / 1000), model: 'gpt-6.2-sol', status: 'in_progress', output: [] };
    send('response.created', { response: envelope });
    const finish = () => {
      held.delete(finish);
      if (response.destroyed) return;
      const text = steered ? 'CHURN_STEER_CONFIRMED' : 'NATIVE_PROVIDER_CONFIRMED';
      const item = { id: `msg_fixture_${id}`, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] };
      send('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
      send('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
      send('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text });
      send('response.output_text.done', { item_id: item.id, output_index: 0, content_index: 0, text });
      send('response.output_item.done', { output_index: 0, item });
      send('response.completed', { response: { ...envelope, status: 'completed', output: [item], usage: { input_tokens: 20, output_tokens: 1, total_tokens: 21 } } });
      response.end();
    };
    if (hold) {
      held.add(finish);
      const heartbeat = setInterval(() => { if (!response.destroyed) response.write(': waiting\n\n'); }, 1000);
      response.on('close', () => { clearInterval(heartbeat); held.delete(finish); });
    } else finish();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`, backendURL:`http://127.0.0.1:${server.address().port}/backend-api`, authURL:`http://127.0.0.1:${server.address().port}/oauth/token`, observations,
    setAuthRejected(value) { rejectAuth = value === true; },
    release() { released = true; for (const finish of [...held]) finish(); },
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
  };
}
