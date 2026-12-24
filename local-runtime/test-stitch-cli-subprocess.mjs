import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'stitch-cli.mjs');

test('Subprocess invocation from external cwd handles SSE responses, screens auto-V1, and isError redaction', async () => {
  const routes = [];
  const secret = 'subproc-secret-token-778899';
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    routes.push({ url: req.url, tool: body?.params?.name, args: body?.params?.arguments });

    if (body?.params?.name === 'project_get') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frame = JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ name: body.params.arguments.name, title: 'SSE Project' }) }] } });
      res.end(`event: message\ndata: ${frame}\n\n`);
      return;
    }
    if (body?.params?.name === 'list_screens') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ screens: [{ name: 'projects/55/screens/s1' }] }) }] } }));
      return;
    }
    if (body?.params?.name === 'broken_tool') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: `Upstream failed with key=${secret}` }] } }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const childEnv = { ...process.env, STITCH_API_KEY: secret, STITCH_BASE_URL: baseUrl };

  try {
    const help = await execFileAsync(process.execPath, [CLI_PATH, '--help'], { cwd: os.tmpdir(), env: childEnv });
    assert.match(help.stdout, /Zero-MCP-Schema Google Stitch/);

    const pg = await execFileAsync(process.execPath, [CLI_PATH, 'project-get', '55', '--json'], { cwd: os.tmpdir(), env: childEnv });
    assert.equal(JSON.parse(pg.stdout).project.name, 'projects/55');
    assert.equal(routes.at(-1).url, '/mcp/v2');

    const sc = await execFileAsync(process.execPath, [CLI_PATH, 'screens', '--project', 'projects/55', '--json'], { cwd: os.tmpdir(), env: childEnv });
    assert.equal(JSON.parse(sc.stdout).api, 'v1');
    assert.equal(routes.at(-1).url, '/mcp');
    assert.equal(routes.at(-1).args.projectId, '55');

    await assert.rejects(
      () => execFileAsync(process.execPath, [CLI_PATH, 'call', 'broken_tool', '--json'], { cwd: os.tmpdir(), env: childEnv }),
      (err) => {
        assert.equal(err.code, 1);
        assert.ok(!String(err.stderr).includes(secret), 'isError output must redact secret');
        assert.match(String(err.stderr), /\[REDACTED\]/);
        return true;
      }
    );
  } finally {
    await new Promise((r) => server.close(r));
  }
});
