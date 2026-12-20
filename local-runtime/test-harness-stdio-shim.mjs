import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SHIM = fileURLToPath(new URL('./harness-stdio-shim.mjs', import.meta.url));

test('harness-stdio-shim deduplicates rapid identical calls (ISS-019) and writes telemetry with errorPreview', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-test-'));
  const telemFile = path.join(tmpDir, 'tool-telemetry.jsonl');
  const mockServer = path.join(tmpDir, 'mock-mcp.mjs');
  const countFile = path.join(tmpDir, 'exec-count.txt');

  fs.writeFileSync(
    mockServer,
    `import fs from 'node:fs';
import readline from 'node:readline';
let count = 0;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'tools/call') {
    count++;
    fs.writeFileSync(${JSON.stringify(countFile)}, String(count), 'utf8');
    if (msg.params.name === 'fail_tool') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'DETAILED_FAILURE_REASON: missing target block at line 42' }] } }) + '\\n');
      return;
    }
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'OK_RUN_' + count }] } }) + '\\n');
    }, 60);
  }
});
`,
    'utf8',
  );

  const proc = spawn(
    process.execPath,
    [SHIM, '--server-name', 'test-ctx', '--telemetry', telemFile, '--dedup-ms', '5000', '--', process.execPath, mockServer],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );

  const responses = new Map();
  const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
  const waiters = new Map();
  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    responses.set(msg.id, msg);
    if (waiters.has(msg.id)) {
      waiters.get(msg.id)(msg);
      waiters.delete(msg.id);
    }
  });
  const waitFor = (id) =>
    responses.has(id)
      ? Promise.resolve(responses.get(id))
      : new Promise((resolve) => waiters.set(id, resolve));

  // 1. Fire two identical calls simultaneously (in-flight coalescing)
  const callA = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ctx_search', arguments: { queries: ['a', 'b'] } } };
  const callB = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ctx_search', arguments: { queries: ['a', 'b'] } } };
  proc.stdin.write(JSON.stringify(callA) + '\n');
  proc.stdin.write(JSON.stringify(callB) + '\n');
  const [r1, r2] = await Promise.all([waitFor(1), waitFor(2)]);
  assert.equal(r1.result.content[0].text, 'OK_RUN_1');
  assert.equal(r2.result.content[0].text, 'OK_RUN_1');

  // 2. Fire a 3rd identical call right after completion (TTL cache hit)
  const callC = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ctx_search', arguments: { queries: ['a', 'b'] } } };
  proc.stdin.write(JSON.stringify(callC) + '\n');
  const r3 = await waitFor(3);
  assert.equal(r3.result.content[0].text, 'OK_RUN_1');

  // 3. Fire an error call — errors must NOT be cached & MUST write errorPreview
  const errCall = { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'fail_tool', arguments: { x: 1 } } };
  proc.stdin.write(JSON.stringify(errCall) + '\n');
  const r4 = await waitFor(4);
  assert.equal(r4.result.isError, true);

  // Underlying mock server should have executed only TWICE (1 for ctx_search + 1 for fail_tool), NOT 4 times!
  assert.equal(fs.readFileSync(countFile, 'utf8'), '2');

  proc.stdin.end();
  await new Promise((resolve) => proc.on('exit', resolve));

  const rows = fs
    .readFileSync(telemFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(rows.length, 4);
  assert.equal(rows[0].deduplicated, false);
  assert.equal(rows[1].deduplicated, true);
  assert.equal(rows[2].deduplicated, true);
  assert.equal(rows[3].status, 'error');
  assert.match(rows[3].errorPreview, /DETAILED_FAILURE_REASON/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
