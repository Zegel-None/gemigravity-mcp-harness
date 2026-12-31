import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  DEFAULT_SESSION_IDLE_TTL_MS,
  DEFAULT_SESSIONS_FILE,
  computeBridgeCallTimeoutMs,
  redactSecrets,
  startStreamableMcpHub,
} from './streamable-mcp-hub.mjs';

async function pickPortPrefer3008() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(0));
    probe.listen(3008, '127.0.0.1', () => {
      probe.close(() => resolve(3008));
    });
  });
}

function writeMockStdioMcpServer(scriptPath, serverLabel, toolDefs) {
  const code = `
import readline from 'node:readline';

const SERVER_LABEL = ${JSON.stringify(serverLabel)};
const TOOLS = ${JSON.stringify(toolDefs)};

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  if (msg.id === undefined || msg.id === null) return;

  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_LABEL, version: '0.5.0' }
      }
    }) + '\\n');
    return;
  }

  if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { tools: TOOLS }
    }) + '\\n');
    return;
  }

  if (msg.method === 'tools/call') {
    const { name, arguments: args = {} } = msg.params || {};
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{
          type: 'text',
          text: '[' + SERVER_LABEL + ':' + name + '] ' + JSON.stringify(args)
        }]
      }
    }) + '\\n');
    return;
  }

  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
});
`;
  fs.writeFileSync(scriptPath, code, 'utf8');
}

test('v0.5 Gate 3a: Official SDK Streamable HTTP /mcp offline loopback E2E (healthz, 401 auth, path+Bearer+?key secret, SWR tools/list cache, read_lines callTool)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamable-hub-e2e-'));
  const superDir = path.join(tmpDir, 'super');
  const secretFile = path.join(superDir, 'streamable-mcp-secret.json');
  fs.mkdirSync(superDir, { recursive: true });

  const samplePath = path.join(tmpDir, 'sample.py');
  fs.writeFileSync(
    samplePath,
    ['def greet(name: str) -> str:', '    return f"hello {name}"', '', ' ANSWER = 42', ''].join('\n'),
    'utf8'
  );

  const preferredPort = await pickPortPrefer3008();
  const hub = await startStreamableMcpHub({
    port: preferredPort,
    host: '127.0.0.1',
    workspaceRoot: tmpDir,
    superDir,
    secretFile,
  });

  let pathClient = null;
  let bearerClient = null;
  let queryClient = null;
  t.after(async () => {
    if (queryClient) await queryClient.close().catch(() => {});
    if (bearerClient) await bearerClient.close().catch(() => {});
    if (pathClient) await pathClient.close().catch(() => {});
    await hub.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
  });

  const baseUrl = `http://127.0.0.1:${hub.port}`;

  // 1) Unauthenticated GET /healthz returns 200 ok
  const healthRes = await fetch(`${baseUrl}/healthz`);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.transport, 'streamable-http');

  // 2) Persisted 48-char secret key exists in streamable-mcp-secret.json
  assert.ok(fs.existsSync(secretFile));
  const persisted = JSON.parse(fs.readFileSync(secretFile, 'utf8'));
  assert.equal(persisted.secretKey, hub.secretKey);
  assert.equal(hub.secretKey.length, 48);

  // 3) Unauthenticated POST /mcp and wrong secret POST /mcp/bad_key both return 401
  const unauthRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(unauthRes.status, 401);

  const badKeyRes = await fetch(`${baseUrl}/mcp/${'0'.repeat(48)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(badKeyRes.status, 401);

  // 4) Connect official @modelcontextprotocol/sdk StreamableHTTPClientTransport via /mcp/<secretKey> path auth
  const pathTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp/${hub.secretKey}`));
  pathClient = new Client({ name: 'gate3-path-client', version: '0.5.0' }, { capabilities: {} });
  await pathClient.connect(pathTransport);

  const tools1 = await pathClient.listTools();
  const toolNames = tools1.tools.map((x) => x.name);
  assert.ok(toolNames.includes('read_lines'), `Expected read_lines in tools: ${toolNames.join(', ')}`);
  assert.ok(toolNames.includes('edit_file'), `Expected edit_file in tools: ${toolNames.join(', ')}`);
  assert.ok(toolNames.includes('write_file'), `Expected write_file in tools: ${toolNames.join(', ')}`);

  // Second listTools() hits the 300s SWR in-memory cache
  const tools2 = await pathClient.listTools();
  assert.equal(tools2.tools.length, tools1.tools.length);
  const healthAfterCache = await (await fetch(`${baseUrl}/healthz`)).json();
  assert.ok(healthAfterCache.toolsCacheHits >= 1, `Expected SWR toolsCacheHits >= 1, got ${JSON.stringify(healthAfterCache)}`);

  // 5) Call read_lines end-to-end through Streamable HTTP -> Shim -> lean-fs-mcp
  const callRes = await pathClient.callTool({
    name: 'read_lines',
    arguments: { path: 'sample.py', startLine: 1, endLine: 4 },
  });
  assert.equal(Boolean(callRes.isError), false);
  const outText = callRes.content[0].text;
  assert.ok(outText.includes('1: def greet(name: str) -> str:'), outText);
  assert.ok(outText.includes('4:  ANSWER = 42'), outText);

  // 6) Connect a second official SDK client using Authorization: Bearer <secretKey> on /mcp
  const bearerTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${hub.secretKey}`,
      },
    },
  });
  bearerClient = new Client({ name: 'gate3-bearer-client', version: '0.5.0' }, { capabilities: {} });
  await bearerClient.connect(bearerTransport);

  const bearerTools = await bearerClient.listTools();
  assert.equal(bearerTools.tools.length, tools1.tools.length);

  // 7) Connect a third client using ?key=<secretKey> query auth
  const queryTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp?key=${hub.secretKey}`));
  queryClient = new Client({ name: 'gate3-query-client', version: '0.5.0' }, { capabilities: {} });
  await queryClient.connect(queryTransport);
  const queryTools = await queryClient.listTools();
  assert.equal(queryTools.tools.length, tools1.tools.length);
});

test('v0.5 Fix1 Gate 3b: Config-driven streamable-servers.json bridges ctx + repo-intel core tools alongside lean-fs with tool filtering & fault isolation', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamable-hub-cfg-'));
  const superDir = path.join(tmpDir, 'super');
  const secretFile = path.join(superDir, 'streamable-mcp-secret.json');
  fs.mkdirSync(superDir, { recursive: true });

  const mockCtxScript = path.join(tmpDir, 'mock-ctx-mcp.mjs');
  writeMockStdioMcpServer(mockCtxScript, 'ctx', [
    { name: 'ctx_execute', description: 'Execute sandboxed code', inputSchema: { type: 'object', properties: { code: { type: 'string' } } } },
    { name: 'ctx_search', description: 'Search indexed context', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
    { name: 'ctx_unlisted_debug', description: 'Should be filtered out by tools whitelist', inputSchema: { type: 'object', properties: {} } },
  ]);

  const mockRepoScript = path.join(tmpDir, 'mock-repo-intel-mcp.mjs');
  writeMockStdioMcpServer(mockRepoScript, 'repo-intel', [
    { name: 'codebase_map', description: 'Repository architecture map', inputSchema: { type: 'object', properties: {} } },
    { name: 'locate_symbol', description: 'Locate symbol definitions', inputSchema: { type: 'object', properties: { symbol: { type: 'string' } } } },
    { name: 'inspect_symbol_and_callers', description: 'Inspect symbol body & callers', inputSchema: { type: 'object', properties: { symbol: { type: 'string' } } } },
  ]);

  const serversConfigFile = path.join(tmpDir, 'streamable-servers.json');
  fs.writeFileSync(
    serversConfigFile,
    JSON.stringify(
      {
        servers: [
          {
            name: 'ctx',
            command: 'node',
            args: [mockCtxScript],
            cwd: '${WORKSPACE_ROOT}',
            tools: ['ctx_execute', 'ctx_search'],
          },
          {
            name: 'repo-intel',
            command: 'node',
            args: [mockRepoScript],
            cwd: '${WORKSPACE_ROOT}',
            tools: ['codebase_map', 'locate_symbol', 'inspect_symbol_and_callers'],
          },
          {
            name: 'optional-missing',
            command: 'node',
            args: [path.join(tmpDir, 'does-not-exist-mcp.mjs')],
          },
        ],
      },
      null,
      2
    ),
    'utf8'
  );

  const hub = await startStreamableMcpHub({
    port: 0,
    host: '127.0.0.1',
    workspaceRoot: tmpDir,
    superDir,
    secretFile,
    serversConfigFile,
  });

  let client = null;
  t.after(async () => {
    if (client) await client.close().catch(() => {});
    await hub.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
  });

  const baseUrl = `http://127.0.0.1:${hub.port}`;
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp/${hub.secretKey}`));
  client = new Client({ name: 'gate3b-multi-server-client', version: '0.5.0' }, { capabilities: {} });
  await client.connect(transport);

  const listed = await client.listTools();
  const names = listed.tools.map((x) => x.name).sort();
  assert.deepEqual(names, [
    'codebase_map',
    'ctx_execute',
    'ctx_search',
    'edit_file',
    'inspect_symbol_and_callers',
    'locate_symbol',
    'peer_send',
    'read_lines',
    'write_file',
  ]);
  assert.ok(!names.includes('ctx_unlisted_debug'), 'Tools allowlist filter must exclude unlisted tools');

  // Verify routing to ctx and repo-intel backends through Shim
  const searchRes = await client.callTool({ name: 'ctx_search', arguments: { query: 'SupervisorBridge' } });
  assert.equal(Boolean(searchRes.isError), false);
  assert.match(searchRes.content[0].text, /\[ctx:ctx_search\]/);

  const symRes = await client.callTool({ name: 'locate_symbol', arguments: { symbol: 'TokenLedger' } });
  assert.equal(Boolean(symRes.isError), false);
  assert.match(symRes.content[0].text, /\[repo-intel:locate_symbol\]/);

  // Verify /healthz reports 3 active servers, toolsCount=8, and 1 skipped missing optional server without crashing
  const health = await (await fetch(`${baseUrl}/healthz`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.serviceName, 'streamable-3008');
  assert.deepEqual(
    health.servers.filter((s) => s.ok).map((s) => s.name).sort(),
    ['ctx', 'lean-fs', 'repo-intel']
  );
  assert.equal(health.toolsCount, 9);
  assert.equal(health.skippedServers.length, 1);
  assert.equal(health.skippedServers[0].name, 'optional-missing');
});

test('Wave 2 Gate 3c (I-03 + Issue #24): Dynamic tools/call timeoutMs ceiling (60s..550s) and native peer_send (:3008 -> :17755 zero-relay envelope)', async (t) => {
  assert.equal(computeBridgeCallTimeoutMs({}), 85_000);
  assert.equal(computeBridgeCallTimeoutMs({ timeoutMs: 15_000 }), 85_000);
  assert.equal(computeBridgeCallTimeoutMs({ timeoutMs: 120_000 }), 130_000);
  assert.equal(computeBridgeCallTimeoutMs({ timeoutMs: 600_000 }), 550_000);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamable-hub-peer-'));
  const superDir = path.join(tmpDir, 'super');
  fs.mkdirSync(superDir, { recursive: true });
  const tokenFile = path.join(superDir, 'bridge.token');
  fs.writeFileSync(tokenFile, 'test-bridge-token-17755', 'utf8');

  const artifactFile = path.join(tmpDir, 'wave2-blackboard.md');
  fs.writeFileSync(artifactFile, '# Wave 2 Blackboard\nStatus: READY\n', 'utf8');
  const groupFile = path.join(tmpDir, 'mission-group.json');
  fs.writeFileSync(
    groupFile,
    JSON.stringify({
      missionId: 'w2-direct-peer',
      hopCount: 0,
      maxHops: 6,
      blackboard: artifactFile,
      peers: {
        gemini: { tabId: 101, role: 'auditor' },
        build: { tabId: 202, role: 'builder' },
      },
    }, null, 2),
    'utf8'
  );

  const rpcLog = [];
  let mockPeerState = 'idle';
  const mockBridge = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      rpcLog.push({ url: req.url, token: req.headers['x-supervisor-token'], ...parsed });
      res.setHeader('Content-Type', 'application/json');
      if (parsed.action === 'inspect') {
        res.end(JSON.stringify({ ok: true, state: mockPeerState, busy: mockPeerState !== 'idle', turnCount: 2, toolResultCount: 1 }));
      } else if (parsed.action === 'focus_worker') {
        res.end(JSON.stringify({ ok: true }));
      } else if (parsed.action === 'dispatch') {
        res.end(JSON.stringify({ ok: true, inserted: true, submitted: true }));
      } else {
        res.end(JSON.stringify({ ok: false, error: 'unexpected_action' }));
      }
    });
  });
  await new Promise((r) => mockBridge.listen(0, '127.0.0.1', r));
  const bridgePort = mockBridge.address().port;

  const hub = await startStreamableMcpHub({
    port: 0,
    host: '127.0.0.1',
    workspaceRoot: tmpDir,
    superDir,
    secretFile: path.join(superDir, 'secret.json'),
    serversConfigFile: false,
    bridgeUrl: `http://127.0.0.1:${bridgePort}`,
    bridgeTokenPath: tokenFile,
    peerGroupPath: groupFile,
  });

  let client = null;
  t.after(async () => {
    if (client) await client.close().catch(() => {});
    await hub.close();
    await new Promise((r) => mockBridge.close(r));
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
  });

  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${hub.port}/mcp/${hub.secretKey}`));
  client = new Client({ name: 'gate3c-peer-client', version: '0.5.3' }, { capabilities: {} });
  await client.connect(transport);

  const res = await client.callTool({
    name: 'peer_send',
    arguments: { to: 'build', summary: 'Wave 2 review complete; check blackboard pointer.', artifactPath: artifactFile },
  });
  assert.equal(Boolean(res.isError), false, res.content?.[0]?.text);
  const payload = JSON.parse(res.content[0].text);
  assert.equal(payload.ok, true);
  assert.equal(payload.delivered, true);
  assert.equal(payload.hop, 1);
  assert.equal(payload.tabId, 202);

  const dispCall = rpcLog.find((c) => c.action === 'dispatch');
  assert.ok(dispCall, 'Expected :17755 dispatch RPC');
  assert.equal(dispCall.token, 'test-bridge-token-17755');
  assert.equal(dispCall.tabId, 202);
  assert.match(dispCall.payload.prompt, /\[PEER_MSG mission=w2-direct-peer runtime=local-mcp hop=1\/6 from=gemini -> to=build\]/);
  assert.match(dispCall.payload.prompt, /sha256=[0-9a-f]{8}/);

  const updatedGroup = JSON.parse(fs.readFileSync(groupFile, 'utf8'));
  assert.equal(updatedGroup.hopCount, 1);
  assert.equal(updatedGroup.lastSender, 'gemini');
  assert.equal(updatedGroup.lastRecipient, 'build');

  // Busy peer guard refuses interrupting active generation
  mockPeerState = 'generating';
  const busyRes = await client.callTool({
    name: 'peer_send',
    arguments: { to: 'build', summary: 'Should wait when busy' },
  });
  assert.equal(Boolean(busyRes.isError), true);
  assert.match(busyRes.content[0].text, /is busy \(generating\)/);
});

test('ISS-021 Gate 3d: Stateful Mcp-Session-Id pool, JSON-only Accept normalization (zero 406), CORS headers, 4-bool annotations, RFC 9728 OAuth metadata, and redacted access logs', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamable-hub-iss021-'));
  const superDir = path.join(tmpDir, 'super');
  const secretFile = path.join(superDir, 'streamable-mcp-secret.json');
  fs.mkdirSync(superDir, { recursive: true });

  const mockCtxScript = path.join(tmpDir, 'mock-ctx-iss021.mjs');
  writeMockStdioMcpServer(mockCtxScript, 'ctx', [
    { name: 'ctx_execute', description: 'Exec', inputSchema: { type: 'object', properties: { code: { type: 'string' } }, additionalProperties: false } },
    { name: 'ctx_search', description: 'Search', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false } },
  ]);
  const mockRepoScript = path.join(tmpDir, 'mock-repo-iss021.mjs');
  writeMockStdioMcpServer(mockRepoScript, 'repo-intel', [
    { name: 'codebase_map', description: 'Map', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'locate_symbol', description: 'Locate', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false } },
    { name: 'inspect_symbol_and_callers', description: 'Inspect', inputSchema: { type: 'object', properties: { symbol: { type: 'string' } }, additionalProperties: false } },
    { name: 'file_skeleton', description: 'Skeleton', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false } },
    { name: 'ast_search', description: 'AST', inputSchema: { type: 'object', properties: { pattern: { type: 'string' } }, additionalProperties: false } },
  ]);
  const serversConfigFile = path.join(tmpDir, 'streamable-servers.json');
  fs.writeFileSync(
    serversConfigFile,
    JSON.stringify({
      servers: [
        { name: 'ctx', command: 'node', args: [mockCtxScript], cwd: '${WORKSPACE_ROOT}', tools: ['ctx_execute', 'ctx_search'] },
        { name: 'repo-intel', command: 'node', args: [mockRepoScript], cwd: '${WORKSPACE_ROOT}', tools: ['codebase_map', 'locate_symbol', 'inspect_symbol_and_callers', 'file_skeleton', 'ast_search'] },
      ],
    }),
    'utf8'
  );

  const accessLogs = [];
  const hub = await startStreamableMcpHub({
    port: 0,
    host: '127.0.0.1',
    workspaceRoot: tmpDir,
    superDir,
    secretFile,
    serversConfigFile,
    enableOAuthDiscovery: true,
    sseKeepaliveMs: 120,
    maxSessions: 4,
    onAccessLog: (entry) => accessLogs.push(entry),
  });

  t.after(async () => {
    await hub.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
  });

  const baseUrl = `http://127.0.0.1:${hub.port}`;
  const mcpUrl = `${baseUrl}/mcp/${hub.secretKey}`;

  // 1) POST initialize with JSON-only Accept: application/json -> 200 OK + Mcp-Session-Id + CORS
  const initRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'gemini-cloud-probe', version: '1.0.0' },
      },
    }),
  });
  assert.equal(initRes.status, 200, `Expected 200 (never 406) on JSON-only Accept, got ${initRes.status}`);
  assert.equal(initRes.headers.get('access-control-allow-origin'), '*');
  assert.match(String(initRes.headers.get('access-control-expose-headers') || ''), /Mcp-Session-Id/i);
  const sessionId = initRes.headers.get('mcp-session-id');
  assert.ok(sessionId && sessionId.length >= 16, `Expected Mcp-Session-Id header, got: ${sessionId}`);
  const initJson = await initRes.json();
  assert.equal(initJson.result.protocolVersion, '2025-06-18');

  const healthMid = await (await fetch(`${baseUrl}/healthz`)).json();
  assert.equal(healthMid.activeSessions, 1);

  // 2) Stateful notifications/initialized + tools/list with Mcp-Session-Id -> all 11 tools carry 4 explicit boolean annotations
  const notifyRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Mcp-Session-Id': sessionId,
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
  });
  assert.ok([200, 202, 204].includes(notifyRes.status), `Unexpected notify status: ${notifyRes.status}`);

  const listRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Mcp-Session-Id': sessionId,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.headers.get('access-control-allow-origin'), '*');
  const listJson = await listRes.json();
  const tools = listJson.result.tools;
  assert.equal(tools.length, 11, `Expected 11 tools, got ${tools.map((x) => x.name).join(', ')}`);
  for (const tool of tools) {
    assert.ok(tool.annotations && typeof tool.annotations === 'object', `Missing annotations on ${tool.name}`);
    for (const hintKey of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
      assert.equal(
        typeof tool.annotations[hintKey],
        'boolean',
        `Tool ${tool.name} annotation ${hintKey} must be boolean, got ${tool.annotations[hintKey]}`
      );
    }
    assert.equal(
      tool.inputSchema?.additionalProperties,
      false,
      `Tool ${tool.name} inputSchema.additionalProperties must be false`
    );
  }

  // 2b) Stateful GET SSE stream emits ': keepalive' comment frames and cleans up cleanly on disconnect (allowing immediate reconnect without 409)
  for (let pass = 0; pass < 2; pass++) {
    const sseAc = new AbortController();
    const sseRes = await fetch(mcpUrl, {
      method: 'GET',
      headers: { Accept: 'text/event-stream', 'Mcp-Session-Id': sessionId },
      signal: sseAc.signal,
    });
    assert.equal(sseRes.status, 200, `Expected 200 on GET SSE pass=${pass}, got ${sseRes.status}`);
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const frameText = new TextDecoder().decode(firstChunk.value || new Uint8Array());
    assert.match(frameText, /:\s*keepalive/, `Expected SSE keepalive frame, got: ${JSON.stringify(frameText)}`);
    sseAc.abort();
    try { await reader.cancel(); } catch {}
    await new Promise((r) => setTimeout(r, 40));
  }

  // 3) DELETE /mcp/<secret> with Mcp-Session-Id tears down stateful session
  const delRes = await fetch(mcpUrl, {
    method: 'DELETE',
    headers: { 'Mcp-Session-Id': sessionId },
  });
  assert.ok([200, 204].includes(delRes.status), `Unexpected DELETE status: ${delRes.status}`);
  const healthAfterDel = await (await fetch(`${baseUrl}/healthz`)).json();
  assert.equal(healthAfterDel.activeSessions, 0);

  // 4) MCP Streamable HTTP spec: unknown/deleted Mcp-Session-Id returns HTTP 404 on POST/GET/DELETE, while no-header POST falls back statelessly (200) and POST initialize recovers with a new session
  const stalePostRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Mcp-Session-Id': sessionId },
    body: JSON.stringify({ jsonrpc: '2.0', id: 31, method: 'tools/list', params: {} }),
  });
  assert.equal(stalePostRes.status, 404);
  const stalePostJson = await stalePostRes.json();
  assert.equal(stalePostJson.error?.code, -32001);
  assert.equal(stalePostJson.id, 31);

  const staleGetRes = await fetch(mcpUrl, {
    method: 'GET',
    headers: { Accept: 'text/event-stream', 'Mcp-Session-Id': sessionId },
  });
  assert.equal(staleGetRes.status, 404);

  const staleDelRes = await fetch(mcpUrl, {
    method: 'DELETE',
    headers: { 'Mcp-Session-Id': sessionId },
  });
  assert.equal(staleDelRes.status, 404);

  const slRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }),
  });
  assert.equal(slRes.status, 200);
  const slJson = await slRes.json();
  assert.equal(slJson.result.tools.length, 11);

  // Failed batch initialize (400) must never leak a dead session into activeSessions
  const badInitRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify([
      { jsonrpc: '2.0', id: 91, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bad-batch', version: '1.0' } } },
      { jsonrpc: '2.0', id: 92, method: 'tools/list', params: {} },
    ]),
  });
  assert.equal(badInitRes.status, 400);
  assert.equal((await (await fetch(`${baseUrl}/healthz`)).json()).activeSessions, 0);

  // Re-initialize even while carrying stale Mcp-Session-Id mints a fresh session cleanly, then DELETE cleans it up
  const reInitRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Mcp-Session-Id': sessionId },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 93,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'reinit-probe', version: '1.0.0' } },
    }),
  });
  assert.equal(reInitRes.status, 200);
  const newSid = reInitRes.headers.get('mcp-session-id');
  assert.ok(newSid && newSid !== sessionId);
  // Duplicate 409 GET or malformed 406 GET on an active session MUST NOT kill the primary open standalone SSE stream
  const sseAbort = new AbortController();
  const primarySseRes = await fetch(mcpUrl, {
    method: 'GET',
    headers: { 'Mcp-Session-Id': newSid, Accept: 'text/event-stream' },
    signal: sseAbort.signal,
  });
  assert.equal(primarySseRes.status, 200);
  const sessEntry = hub.sessions.get(newSid);
  const wsTransport = sessEntry?.transport?._webStandardTransport;
  const initialSseEntry = wsTransport?._streamMapping?.get(wsTransport._standaloneSseStreamId);
  assert.ok(initialSseEntry, 'Primary standalone GET SSE stream should be registered');

  const dupSseRes = await fetch(mcpUrl, {
    method: 'GET',
    headers: { 'Mcp-Session-Id': newSid, Accept: 'text/event-stream' },
  });
  assert.equal(dupSseRes.status, 409);
  await dupSseRes.text();
  const badAcceptGetRes = await fetch(mcpUrl, {
    method: 'GET',
    headers: { 'Mcp-Session-Id': newSid, Accept: 'application/json' },
  });
  assert.equal(badAcceptGetRes.status, 406);
  await badAcceptGetRes.text();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(
    wsTransport?._streamMapping?.get(wsTransport._standaloneSseStreamId),
    initialSseEntry,
    'Rejected 409/406 GET requests must not tear down the active standalone SSE stream'
  );
  sseAbort.abort();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(
    wsTransport?._streamMapping?.get(wsTransport._standaloneSseStreamId),
    undefined,
    'Aborting the primary SSE client must clean up the standalone SSE slot for reconnection'
  );

  const nonHexSecret = 'NonHexSecretToken_AbCdEf1234567890!';
  const doubleEncoded = '%254e' + nonHexSecret.slice(1);
  assert.ok(
    !redactSecrets(`redirect_uri=https%3A%2F%2Fexample.test%2Fcb%3Ftok%3D${doubleEncoded}`, nonHexSecret).includes(
      nonHexSecret.slice(4)
    ),
    'Double-percent-encoded secret must be redacted'
  );
  const charEncHex = [...hub.secretKey].map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  assert.equal(
    redactSecrets(`/mcp%2F${hub.secretKey}`),
    '/mcp/<secret>',
    'Keyless /mcp%2F<secret> must decode and redact cleanly without stray %'
  );
  assert.equal(
    redactSecrets(`url=${charEncHex}`),
    'url=<secret>',
    'Keyless full-char-percent-encoded 48-char hex secret must be redacted'
  );
  assert.equal(
    redactSecrets(`/progress/100%/${charEncHex}`, hub.secretKey),
    '/progress/100%/<secret>',
    'Malformed stray % in same URL token must not abort percent-encoded secret redaction'
  );
  let fiveLayerEnc = charEncHex;
  for (let i = 0; i < 4; i++) fiveLayerEnc = encodeURIComponent(fiveLayerEnc);
  assert.ok(
    !redactSecrets(fiveLayerEnc, hub.secretKey).toLowerCase().includes(hub.secretKey.slice(0, 8).toLowerCase()),
    '5-layer nested percent-encoded secret must be redacted'
  );
  const secondHexSecret = 'f'.repeat(16) + 'a1b2c3d4e5f60718' + '9'.repeat(16);
  let tripleSecond = [...secondHexSecret].map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  tripleSecond = encodeURIComponent(encodeURIComponent(tripleSecond));
  const dualDepthToken = `https://host.test/mcp/${hub.secretKey}?cb=https%3A%2F%2Fcb.test%2Fhook%3Fkey%3D${tripleSecond}`;
  for (const candidateOut of [redactSecrets(dualDepthToken, hub.secretKey), redactSecrets(dualDepthToken)]) {
    assert.ok(
      !candidateOut.includes(hub.secretKey.slice(0, 8)) && !candidateOut.toLowerCase().includes('a1b2c3d4'),
      `Dual-depth multi-secret token must redact both depth-0 and depth-3 secrets, got: ${candidateOut}`
    );
  }

  await fetch(mcpUrl, { method: 'DELETE', headers: { 'Mcp-Session-Id': newSid } });
  assert.equal((await (await fetch(`${baseUrl}/healthz`)).json()).activeSessions, 0);

  // Percent-encoded secret in path/query must authenticate (200) AND be 100% redacted in logs; malformed % must return 401 (never 500)
  const firstChHex = '%' + hub.secretKey.charCodeAt(0).toString(16).padStart(2, '0');
  const encodedSecret = firstChHex + hub.secretKey.slice(1);
  const encRes = await fetch(`${baseUrl}/mcp/${encodedSecret}?key=${encodedSecret}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 94, method: 'tools/list', params: {} }),
  });
  assert.equal(encRes.status, 200);
  const malformedRes = await fetch(`${baseUrl}/mcp/%E0%A4%A`, { method: 'POST' });
  assert.equal(malformedRes.status, 401);

  // 5) RFC 9728 OAuth protected resource vs authorization server metadata with X-Forwarded-Proto: https
  const prmRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`, {
    headers: {
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'omniroute-0de92e02.tailebbb35.ts.net',
      Host: 'omniroute-0de92e02.tailebbb35.ts.net',
    },
  });
  assert.equal(prmRes.status, 200);
  const prmJson = await prmRes.json();
  assert.equal(prmJson.resource, 'https://omniroute-0de92e02.tailebbb35.ts.net/mcp');
  assert.deepEqual(prmJson.authorization_servers, ['https://omniroute-0de92e02.tailebbb35.ts.net']);

  const asmRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`, {
    headers: {
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'omniroute-0de92e02.tailebbb35.ts.net',
    },
  });
  assert.equal(asmRes.status, 200);
  const asmJson = await asmRes.json();
  assert.equal(asmJson.issuer, 'https://omniroute-0de92e02.tailebbb35.ts.net');

  const unauthOauthRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'omniroute-0de92e02.tailebbb35.ts.net',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
  });
  assert.equal(unauthOauthRes.status, 401);
  assert.match(
    String(unauthOauthRes.headers.get('www-authenticate') || ''),
    /resource_metadata="https:\/\/omniroute-0de92e02\.tailebbb35\.ts\.net\/\.well-known\/oauth-protected-resource\/mcp"/
  );

  // 6) Redacted access logs never leak the 48-char secret key
  assert.ok(accessLogs.some((e) => e.rpcMethod === 'initialize' && e.protocolVersion === '2025-06-18'));
  assert.ok(accessLogs.some((e) => e.rpcMethod === 'tools/list' && e.sessionId === sessionId));
  const secretTail = hub.secretKey.slice(8);
  for (const row of accessLogs) {
    const serialized = JSON.stringify(row);
    assert.ok(!serialized.includes(hub.secretKey), `Access log leaked raw secretKey: ${serialized}`);
    assert.ok(!serialized.includes(secretTail), `Access log leaked partial/encoded secretKey: ${serialized}`);
  }
});

test('ISS-024 Gate 3e: 24h default session TTL, metadata-only .runtime/streamable-3008-sessions.json persistence, transparent restart re-hydration, and strict 404 on DELETE/expired/forged sessions', async (t) => {
  assert.equal(DEFAULT_SESSION_IDLE_TTL_MS, 24 * 60 * 60 * 1000, 'Default session idle TTL must be 24 hours');
  assert.match(
    DEFAULT_SESSIONS_FILE.replace(/\\/g, '/'),
    /\/\.runtime\/streamable-3008-sessions\.json$/,
    `Expected default sessions file in .runtime/streamable-3008-sessions.json, got ${DEFAULT_SESSIONS_FILE}`
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamable-hub-iss024-'));
  const superDir = path.join(tmpDir, 'super');
  const secretFile = path.join(superDir, 'streamable-mcp-secret.json');
  const sessionsFile = path.join(tmpDir, '.runtime', 'streamable-3008-sessions.json');
  fs.mkdirSync(superDir, { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'line-1-persisted-session\nline-2-ok\n', 'utf8');

  let hub1 = null;
  let hub2 = null;
  let hub3 = null;
  t.after(async () => {
    if (hub3) await hub3.close().catch(() => {});
    if (hub2) await hub2.close().catch(() => {});
    if (hub1) await hub1.close().catch(() => {});
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    } catch {}
  });

  hub1 = await startStreamableMcpHub({
    port: 0,
    host: '127.0.0.1',
    workspaceRoot: tmpDir,
    superDir,
    secretFile,
    sessionsFile,
    serversConfigFile: false,
    sseKeepaliveMs: 120,
  });
  assert.equal(hub1.sessionsFile, sessionsFile);

  const mcpUrl1 = `http://127.0.0.1:${hub1.port}/mcp/${hub1.secretKey}`;
  const initSession = async (url, clientName, protocolVersion = '2025-11-25') => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: clientName, version: '1.0.0' },
        },
      }),
    });
    assert.equal(res.status, 200);
    const sid = res.headers.get('mcp-session-id');
    assert.ok(sid && sid.length >= 16);
    await res.json();
    const notify = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Mcp-Session-Id': sid },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
    });
    assert.ok([200, 202, 204].includes(notify.status));
    return sid;
  };

  // 1) Initialize two pooled sessions on hub1, then explicitly DELETE the second one before restart
  const pooledSid = await initSession(mcpUrl1, 'google-gemini-pooled-a', '2025-11-25');
  const deletedBeforeRestartSid = await initSession(mcpUrl1, 'google-gemini-pooled-b', '2025-11-25');

  const delBeforeRes = await fetch(mcpUrl1, {
    method: 'DELETE',
    headers: { 'Mcp-Session-Id': deletedBeforeRestartSid },
  });
  assert.ok([200, 204].includes(delBeforeRes.status));

  // Explicit DELETE must immediately return 404 before restart AND scrub deletedBeforeRestartSid from disk
  const postDelCheck1 = await fetch(mcpUrl1, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Mcp-Session-Id': deletedBeforeRestartSid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} }),
  });
  assert.equal(postDelCheck1.status, 404);

  assert.ok(fs.existsSync(sessionsFile), 'Expected .runtime/streamable-3008-sessions.json to exist');
  const rawDisk1 = fs.readFileSync(sessionsFile, 'utf8');
  assert.ok(!rawDisk1.includes(hub1.secretKey), 'Persisted sessions JSON must contain ZERO secrets');
  const parsedDisk1 = JSON.parse(rawDisk1);
  assert.equal(parsedDisk1.schemaVersion, 1);
  assert.equal(parsedDisk1.sessions.length, 1);
  assert.deepEqual(Object.keys(parsedDisk1.sessions[0]).sort(), [
    'createdAt',
    'lastActivityAt',
    'protocolVersion',
    'sid',
  ]);
  assert.equal(parsedDisk1.sessions[0].sid, pooledSid);
  assert.equal(parsedDisk1.sessions[0].protocolVersion, '2025-11-25');
  const originalCreatedAt = parsedDisk1.sessions[0].createdAt;

  // Backdate lastActivityAt by 96 minutes on disk (well past old 30m TTL, well within new 24h default TTL)
  // AND inject an already-expired 26-hour-old session to prove startup prunes expired entries
  const ninetySixMinAgo = Date.now() - 96 * 60 * 1000;
  const twentySixHoursAgo = Date.now() - 26 * 60 * 60 * 1000;
  const expiredDiskSid = '11111111-2222-4333-8444-555555555555';
  await hub1.close();
  hub1 = null;

  const afterCloseDisk = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  assert.equal(afterCloseDisk.sessions.length, 1, 'Graceful hub.close() must preserve active sessions on disk');
  afterCloseDisk.sessions[0].lastActivityAt = ninetySixMinAgo;
  afterCloseDisk.sessions.push({
    sid: expiredDiskSid,
    createdAt: twentySixHoursAgo,
    lastActivityAt: twentySixHoursAgo,
    protocolVersion: '2025-11-25',
  });
  fs.writeFileSync(sessionsFile, `${JSON.stringify(afterCloseDisk, null, 2)}\n`, 'utf8');

  // 2) Start fresh hub2 sharing secretFile & sessionsFile (simulating streamable-3008 restart + 96m pooled idle)
  hub2 = await startStreamableMcpHub({
    port: 0,
    host: '127.0.0.1',
    workspaceRoot: tmpDir,
    superDir,
    secretFile,
    sessionsFile,
    serversConfigFile: false,
    sseKeepaliveMs: 120,
  });
  const baseUrl2 = `http://127.0.0.1:${hub2.port}`;
  const mcpUrl2 = `${baseUrl2}/mcp/${hub2.secretKey}`;

  const health2 = await (await fetch(`${baseUrl2}/healthz`)).json();
  assert.equal(health2.activeSessions, 1, 'hub2 must re-hydrate the 96m-idle session and prune the 26h-expired one');

  // Expired session pruned from disk on startup must return 404
  const expiredRes = await fetch(mcpUrl2, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Mcp-Session-Id': expiredDiskSid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 20, method: 'tools/list', params: {} }),
  });
  assert.equal(expiredRes.status, 404);

  // Forged/unknown and pre-restart DELETEd sessions must strictly return 404
  for (const badSid of ['forged-unknown-session-99999999', deletedBeforeRestartSid]) {
    const badRes = await fetch(mcpUrl2, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Mcp-Session-Id': badSid,
        'MCP-Protocol-Version': '2025-11-25',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'tools/list', params: {} }),
    });
    assert.equal(badRes.status, 404, `Expected 404 for ${badSid}, got ${badRes.status}`);
  }

  // Re-hydrated pooledSid succeeds on POST tools/list + POST tools/call WITHOUT re-sending initialize!
  const listRes2 = await fetch(mcpUrl2, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Mcp-Session-Id': pooledSid,
      'MCP-Protocol-Version': '2025-11-25',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 22, method: 'tools/list', params: {} }),
  });
  assert.equal(listRes2.status, 200, `Expected 200 on re-hydrated tools/list, got ${listRes2.status}`);
  const listJson2 = await listRes2.json();
  assert.ok(
    listJson2.result.tools.some((tool) => tool.name === 'read_lines'),
    'Re-hydrated session must return full tools/list'
  );
  assert.equal(hub2.sessions.get(pooledSid)?.createdAt, originalCreatedAt);

  const callRes2 = await fetch(mcpUrl2, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Mcp-Session-Id': pooledSid,
      'MCP-Protocol-Version': '2025-11-25',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 23,
      method: 'tools/call',
      params: { name: 'read_lines', arguments: { path: 'hello.txt', startLine: 1, endLine: 2 } },
    }),
  });
  assert.equal(callRes2.status, 200);
  const callJson2 = await callRes2.json();
  assert.match(callJson2.result.content[0].text, /line-1-persisted-session/);

  // Re-hydrated session also supports standalone GET SSE keepalive stream
  const sseAc2 = new AbortController();
  const sseRes2 = await fetch(mcpUrl2, {
    method: 'GET',
    headers: { Accept: 'text/event-stream', 'Mcp-Session-Id': pooledSid },
    signal: sseAc2.signal,
  });
  assert.equal(sseRes2.status, 200);
  const sseReader2 = sseRes2.body.getReader();
  const sseChunk2 = await sseReader2.read();
  assert.match(new TextDecoder().decode(sseChunk2.value || new Uint8Array()), /:\s*keepalive/);
  sseAc2.abort();
  try {
    await sseReader2.cancel();
  } catch {}
  await new Promise((r) => setTimeout(r, 40));

  // 3) Lazy first-request re-hydration: valid non-expired record added on disk is hydrated transparently on first request
  const lazySid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const curDisk2 = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  curDisk2.sessions.push({
    sid: lazySid,
    createdAt: Date.now() - 5_000,
    lastActivityAt: Date.now() - 1_000,
    protocolVersion: '2025-11-25',
  });
  fs.writeFileSync(sessionsFile, `${JSON.stringify(curDisk2, null, 2)}\n`, 'utf8');
  const lazyListRes = await fetch(mcpUrl2, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Mcp-Session-Id': lazySid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 24, method: 'tools/list', params: {} }),
  });
  assert.equal(lazyListRes.status, 200);

  // 4) Explicit DELETE on re-hydrated session removes it from memory AND disk and returns 404 thereafter
  for (const sidToDel of [pooledSid, lazySid]) {
    const del2 = await fetch(mcpUrl2, { method: 'DELETE', headers: { 'Mcp-Session-Id': sidToDel } });
    assert.ok([200, 204].includes(del2.status));
    const afterDel = await fetch(mcpUrl2, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Mcp-Session-Id': sidToDel },
      body: JSON.stringify({ jsonrpc: '2.0', id: 25, method: 'tools/list', params: {} }),
    });
    assert.equal(afterDel.status, 404);
  }
  const diskAfterAllDel = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  assert.deepEqual(diskAfterAllDel.sessions, []);

  // 5) Runtime TTL expiry cleans persisted sessions from disk and returns 404
  hub3 = await startStreamableMcpHub({
    port: 0,
    host: '127.0.0.1',
    workspaceRoot: tmpDir,
    superDir,
    secretFile,
    sessionsFile,
    serversConfigFile: false,
    sessionIdleTtlMs: 90,
  });
  const mcpUrl3 = `http://127.0.0.1:${hub3.port}/mcp/${hub3.secretKey}`;
  const shortTtlSid = await initSession(mcpUrl3, 'short-ttl-probe');
  assert.equal(JSON.parse(fs.readFileSync(sessionsFile, 'utf8')).sessions.length, 1);
  await new Promise((r) => setTimeout(r, 180));
  const afterTtlRes = await fetch(mcpUrl3, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Mcp-Session-Id': shortTtlSid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 26, method: 'tools/list', params: {} }),
  });
  assert.equal(afterTtlRes.status, 404);
  assert.deepEqual(JSON.parse(fs.readFileSync(sessionsFile, 'utf8')).sessions, []);
});

