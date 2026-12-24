import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { runCli } from './stitch-cli.mjs';

function startMockStitchServer() {
  const hits = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const apiKey = req.headers['x-goog-api-key'] || '';
    hits.push({ url: req.url, apiKey, method: body.method, params: body.params });

    if (apiKey === 'TRIGGER_ECHO_ERROR_SECRET_9911' || apiKey.startsWith('AIzaSyBadKeyForRedactionTest')) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Invalid key ${apiKey} in X-Goog-Api-Key=${apiKey}` }));
      return;
    }
    if (body.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
      return;
    }
    if (body.method === 'tools/list') {
      const isV2 = req.url === '/mcp/v2';
      const tools = isV2
        ? [
            { name: 'project_list', description: 'Lists V2 projects', inputSchema: { type: 'object', properties: { pageSize: { type: 'integer' } } } },
            { name: 'conversation_send_message', description: 'Sends prompt to V2 agent', inputSchema: { type: 'object', required: ['projectId', 'text'], properties: { projectId: { type: 'string' }, text: { type: 'string' } } } },
          ]
        : [
            { name: 'list_projects', description: 'Lists V1 projects', inputSchema: { type: 'object', properties: { pageSize: { type: 'integer' } } } },
          ];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools } }));
      return;
    }
    if (body.method === 'tools/call') {
      const payload = { echoedTool: body.params.name, echoedArgs: body.params.arguments, route: req.url };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } }));
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ baseUrl: `http://127.0.0.1:${port}`, hits, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

async function execCli(argv, env) {
  let out = '';
  let err = '';
  const code = await runCli(argv, { env, stdout: (s) => { out += s; }, stderr: (s) => { err += s; } });
  return { code, out, err };
}

test('V2 default vs --api v1 routing, doctor, tools, schema hints, and call JSON forms', async () => {
  const srv = await startMockStitchServer();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stitch-core-'));
  try {
    const env = { STITCH_API_KEY: 'mock-test-key-alpha', STITCH_BASE_URL: srv.baseUrl };

    const doc = await execCli(['doctor', '--json'], env);
    assert.equal(doc.code, 0);
    assert.ok(!doc.out.includes('mock-test-key-alpha'));
    const docJson = JSON.parse(doc.out);
    assert.equal(docJson.ok, true);
    assert.equal(docJson.auth.source, 'env:STITCH_API_KEY');
    assert.deepEqual(docJson.endpoints.map((e) => [e.api, e.toolCount]), [['v2', 2], ['v1', 1]]);

    const v2Tools = await execCli(['tools', '--json'], env);
    assert.equal(JSON.parse(v2Tools.out).api, 'v2');
    const v1Tools = await execCli(['--api', 'v1', 'tools', '--json'], env);
    assert.equal(JSON.parse(v1Tools.out).tools[0].name, 'list_projects');

    const sch = await execCli(['schema', 'conversation_send_message', '--json'], env);
    assert.equal(sch.code, 0);
    assert.deepEqual(JSON.parse(sch.out).inputSchema.required, ['projectId', 'text']);

    const wrongVer = await execCli(['schema', 'list_projects'], env);
    assert.equal(wrongVer.code, 1);
    assert.match(wrongVer.err, /--api v1/);

    const callInline = await execCli(['call', 'project_list', '--json', '{"pageSize":7}', '--format', 'json'], env);
    assert.equal(callInline.code, 0);
    assert.deepEqual(JSON.parse(callInline.out).result, { echoedTool: 'project_list', echoedArgs: { pageSize: 7 }, route: '/mcp/v2' });

    const argsFile = path.join(tmp, 'args.json');
    fs.writeFileSync(argsFile, JSON.stringify({ pageSize: 3 }), 'utf8');
    const callFile = await execCli(['--api', 'v1', 'call', 'list_projects', '--json-file', argsFile, '--json'], env);
    assert.equal(callFile.code, 0);
    assert.deepEqual(JSON.parse(callFile.out).result, { echoedTool: 'list_projects', echoedArgs: { pageSize: 3 }, route: '/mcp' });
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Credential priority (--api-key-env > STITCH_API_KEY > read-only mcp_config.json) and secret redaction', async () => {
  const srv = await startMockStitchServer();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stitch-auth-'));
  try {
    const cfgFile = path.join(tmp, 'mcp_config.json');
    const cfgRaw = JSON.stringify({ mcpServers: { stitch: { url: 'https://stitch.googleapis.com/mcp', headers: { 'x-goog-api-key': 'cfg-fallback-secret-key' } } } }, null, 2);
    fs.writeFileSync(cfgFile, cfgRaw, 'utf8');

    await execCli(['tools'], { STITCH_BASE_URL: srv.baseUrl, STITCH_MCP_CONFIG: cfgFile });
    assert.equal(srv.hits.at(-1).apiKey, 'cfg-fallback-secret-key');
    assert.equal(fs.readFileSync(cfgFile, 'utf8'), cfgRaw);

    await execCli(['tools'], { STITCH_BASE_URL: srv.baseUrl, STITCH_MCP_CONFIG: cfgFile, STITCH_API_KEY: 'env-default-secret-key' });
    assert.equal(srv.hits.at(-1).apiKey, 'env-default-secret-key');

    await execCli(['--api-key-env', 'ALT_KEY', 'tools'], { STITCH_BASE_URL: srv.baseUrl, STITCH_MCP_CONFIG: cfgFile, STITCH_API_KEY: 'env-default-secret-key', ALT_KEY: 'alt-explicit-secret-key' });
    assert.equal(srv.hits.at(-1).apiKey, 'alt-explicit-secret-key');

    for (const secret of ['TRIGGER_ECHO_ERROR_SECRET_9911', 'AIzaSyBadKeyForRedactionTest123456']) {
      const fail = await execCli(['tools', '--json'], { STITCH_BASE_URL: srv.baseUrl, STITCH_API_KEY: secret });
      assert.equal(fail.code, 1);
      assert.ok(!fail.out.includes(secret) && !fail.err.includes(secret), 'Secret must never appear in stdout/stderr');
      assert.match(fail.err, /\[REDACTED\]/);
    }
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
