import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startStreamableMcpHub, computeBridgeCallTimeoutMs } from './streamable-mcp-hub.mjs';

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
  assert.equal(computeBridgeCallTimeoutMs({}), 60_000);
  assert.equal(computeBridgeCallTimeoutMs({ timeoutMs: 15_000 }), 60_000);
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
  client = new Client({ name: 'gate3c-peer-client', version: '0.5.1' }, { capabilities: {} });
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
