import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const serverScript = fileURLToPath(new URL('./lean-fs-mcp.mjs', import.meta.url));

function createClient(tmpDir) {
  const proc = spawn(process.execPath, [serverScript, tmpDir], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', nextId = 1;
  const pending = new Map();
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    }
  });
  return {
    request: (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    }),
    notify: (method, params = {}) => { proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); },
    close: () => { proc.kill(); },
  };
}

test('lean-fs-mcp full stdio JSON-RPC suite', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-fs-mcp-'));
  const client = createClient(tmpDir);
  t.after(() => { client.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

  await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } });
  client.notify('notifications/initialized');

  // 1) tools/list
  const listRes = await client.request('tools/list');
  assert.deepEqual(listRes.tools.map((x) => x.name), ['edit_file', 'write_file']);
  for (const tool of listRes.tools) {
    assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
  }

  // 2) write_file creates 5-line file, <120 B, no structuredContent
  const w1 = await client.request('tools/call', { name: 'write_file', arguments: { path: 'sub/hello.txt', content: 'a\nb\nc\nd\ne' } });
  assert.equal(w1.isError, undefined);
  assert.equal(w1.structuredContent, undefined);
  assert.ok(Buffer.byteLength(w1.content[0].text, 'utf8') < 120);
  assert.match(w1.content[0].text, /^OK: wrote /);

  // 3) write_file refuses overwriting existing 160-line file
  const bigContent = Array.from({ length: 160 }, (_, i) => 'line ' + (i + 1)).join('\n');
  fs.writeFileSync(path.join(tmpDir, 'big.txt'), bigContent, 'utf8');
  const w2 = await client.request('tools/call', { name: 'write_file', arguments: { path: 'big.txt', content: 'overwrite' } });
  assert.equal(w2.isError, true);
  assert.match(w2.content[0].text, /Use edit_file/);

  // 4) edit_file preserves CRLF, <120 B, no structuredContent
  fs.writeFileSync(path.join(tmpDir, 'crlf.txt'), 'one\r\ntwo\r\nthree\r\n', 'utf8');
  const e1 = await client.request('tools/call', { name: 'edit_file', arguments: { path: 'crlf.txt', edits: [{ oldText: 'two', newText: 'TWO' }] } });
  assert.equal(e1.isError, undefined);
  assert.equal(e1.structuredContent, undefined);
  assert.ok(Buffer.byteLength(e1.content[0].text, 'utf8') < 120);
  assert.equal(fs.readFileSync(path.join(tmpDir, 'crlf.txt'), 'utf8'), 'one\r\nTWO\r\nthree\r\n');

  // 5) edit_file top-level old_string / new_string normalization
  const e2 = await client.request('tools/call', { name: 'edit_file', arguments: { path: 'crlf.txt', old_string: 'three', new_string: 'THREE' } });
  assert.equal(e2.isError, undefined);
  assert.equal(fs.readFileSync(path.join(tmpDir, 'crlf.txt'), 'utf8'), 'one\r\nTWO\r\nTHREE\r\n');

  // 6) edit_file empty edits -> 89B self-heal message
  const e3 = await client.request('tools/call', { name: 'edit_file', arguments: { path: 'crlf.txt', edits: [] } });
  assert.equal(e3.isError, true);
  assert.match(e3.content[0].text, /'edits' array missing or truncated/);
  assert.match(e3.content[0].text, /Keep each edit_file under 80 lines/);

  // 7) path traversal blocked
  const p1 = await client.request('tools/call', { name: 'write_file', arguments: { path: '..\\escape.txt', content: 'nope' } });
  assert.equal(p1.isError, true);
  assert.match(p1.content[0].text, /Path escapes allowed root/);
});
