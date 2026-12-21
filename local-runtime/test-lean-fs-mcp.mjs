import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const serverScript = fileURLToPath(new URL('./lean-fs-mcp.mjs', import.meta.url));

function createClient(tmpDir, extraEnv = {}) {
  const proc = spawn(process.execPath, [serverScript, tmpDir], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...extraEnv } });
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
  assert.deepEqual(listRes.tools.map((x) => x.name), ['read_lines', 'edit_file', 'write_file']);
  for (const tool of listRes.tools) {
    const exp = tool.name === 'read_lines' ? { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } : { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
    assert.deepEqual(tool.annotations, exp);
  }

  // 2) write_file creates 5-line file, <120 B, no structuredContent
  const w1 = await client.request('tools/call', { name: 'write_file', arguments: { path: 'sub/hello.txt', content: 'a\nb\nc\nd\ne' } });
  assert.equal(w1.isError, undefined);
  assert.equal(w1.structuredContent, undefined);
  assert.ok(Buffer.byteLength(w1.content[0].text, 'utf8') < 120);
  assert.match(w1.content[0].text, /^OK: wrote /);

  // 3) write_file refuses overwriting existing 160-line file
  const bigContent = Array.from({ length: 160 }, (_, i) => 'line ' + (i + 1)).join('\n');
  fs.writeFileSync(path.join(tmpDir, 'big.js'), bigContent, 'utf8');
  const w2 = await client.request('tools/call', { name: 'write_file', arguments: { path: 'big.js', content: 'overwrite' } });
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

test('A-03: lean-fs-mcp v0.3 doc 64KB + append + sha256, non-doc 200L overwrite reject, read_lines, WIN_RESERVED_RE', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-fs-a03-'));
  const client = createClient(tmpDir);
  t.after(() => { client.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

  await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  client.notify('notifications/initialized');

  const body35 = ('a'.repeat(99) + '\n').repeat(350);
  const w1 = await client.request('tools/call', { name: 'write_file', arguments: { path: 'notes.md', content: body35 } });
  assert.equal(Boolean(w1.isError), false);
  assert.match(w1.content[0].text, /sha256=[0-9a-f]{8}/);
  const body5 = ('b'.repeat(99) + '\n').repeat(50);
  const w2 = await client.request('tools/call', { name: 'write_file', arguments: { path: 'notes.md', content: body5, append: true } });
  assert.equal(Boolean(w2.isError), false);
  assert.match(w2.content[0].text, /sha256=[0-9a-f]{8}/);

  fs.writeFileSync(path.join(tmpDir, 'big.py'), Array.from({ length: 200 }, (_, i) => `x_${i} = ${i}`).join('\n'), 'utf8');
  const w3 = await client.request('tools/call', { name: 'write_file', arguments: { path: 'big.py', content: 'x = 1\n' } });
  assert.equal(w3.isError, true);

  const r1 = await client.request('tools/call', { name: 'read_lines', arguments: { path: 'big.py', startLine: 10, endLine: 25 } });
  assert.equal(Boolean(r1.isError), false);
  const rtxt = r1.content[0].text;
  assert.ok(rtxt.includes('10: x_9 = 9'));
  assert.ok(rtxt.includes('25: x_24 = 24'));
  assert.ok(!rtxt.includes('26: x_25 = 25'));

  const w4 = await client.request('tools/call', { name: 'write_file', arguments: { path: 'sub/nul.txt', content: 'nope' } });
  assert.equal(w4.isError, true);
  assert.match(w4.content[0].text, /reserved/i);
});

test('Issue #8 Layer-1: lean-fs-mcp allows read-only read_lines on tool_spill_*.txt in HARNESS_SPILL_DIR while blocking writes', async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-fs-root-'));
  const spillDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-fs-spill-'));
  const spillFile = path.join(spillDir, 'tool_spill_1700000000_deadbeef.txt');
  fs.writeFileSync(spillFile, Array.from({ length: 100 }, (_, i) => `SPILL_ROW_${i + 1}`).join(String.fromCharCode(10)), 'utf8');
  const client = createClient(rootDir, { HARNESS_SPILL_DIR: spillDir });
  t.after(() => {
    client.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
    fs.rmSync(spillDir, { recursive: true, force: true });
  });
  await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  client.notify('notifications/initialized');

  const rd = await client.request('tools/call', { name: 'read_lines', arguments: { path: spillFile, startLine: 45, endLine: 50 } });
  assert.equal(Boolean(rd.isError), false);
  assert.ok(rd.content[0].text.includes('45: SPILL_ROW_45'));
  assert.ok(rd.content[0].text.includes('50: SPILL_ROW_50'));

  const wr = await client.request('tools/call', { name: 'write_file', arguments: { path: spillFile, content: 'pwned' } });
  assert.equal(wr.isError, true);
  assert.match(wr.content[0].text, /escapes allowed root/i);

  const secretFile = path.join(spillDir, 'other_secret.txt');
  fs.writeFileSync(secretFile, 'secret', 'utf8');
  const rdBad = await client.request('tools/call', { name: 'read_lines', arguments: { path: secretFile, startLine: 1, endLine: 5 } });
  assert.equal(rdBad.isError, true);
});

test('v0.5 P0: lean-fs-mcp caps read_lines to <=200 lines / <=10.5KB and emits symbol search hint on >32KB code files', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-fs-v05-'));
  const client = createClient(tmpDir);
  t.after(() => { client.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

  await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  client.notify('notifications/initialized');

  const hugePy = Array.from({ length: 1200 }, (_, i) => `def func_${i + 1}(): return "${'x'.repeat(28)}_${i + 1}"`).join('\n');
  assert.ok(Buffer.byteLength(hugePy, 'utf8') > 32768);
  fs.writeFileSync(path.join(tmpDir, 'huge_module.py'), hugePy, 'utf8');

  // Requesting 500 lines must clamp to <=200 lines and <=10.5KB, with total line count + symbol search hint
  const r = await client.request('tools/call', { name: 'read_lines', arguments: { path: 'huge_module.py', startLine: 1, endLine: 500 } });
  assert.equal(Boolean(r.isError), false);
  const txt = r.content[0].text;
  assert.ok(Buffer.byteLength(txt, 'utf8') <= 10752, `Expected <= 10752 B, got ${Buffer.byteLength(txt, 'utf8')}`);
  assert.match(txt, /\bof 1200\b/);
  assert.ok(!txt.includes('201: def func_201'), 'Must clamp at 200 lines');
  assert.match(txt, /ctx_search|locate_symbol/);
});

