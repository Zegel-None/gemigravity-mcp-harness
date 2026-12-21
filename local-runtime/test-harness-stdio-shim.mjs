import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __DIR = path.dirname(fileURLToPath(import.meta.url));
const SHIM = path.join(__DIR, 'harness-stdio-shim.mjs');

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

  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

test('A-04: harness-stdio-shim rewrites 2>nul to 2>/dev/null and enforces python soft timeout exit 124 preserving stdout', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-a04-'));
  const fakeServer = path.join(tmpDir, 'fake-ctx.mjs');
  fs.writeFileSync(fakeServer, `
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
const rl = readline.createInterface({ input: process.stdin });
rl.on('close', () => process.exit(0));
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'tools/call') {
    const { language, code } = msg.params.arguments;
    if (language === 'shell') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'REWRITTEN:' + code }] } }) + '\\n');
    } else if (language === 'python') {
      const r = spawnSync('python', ['-c', code], { encoding: 'utf8', env: { ...process.env, HARNESS_PYTHON_SOFT_TIMEOUT_SEC: '1.5' } });
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ status: r.status, stdout: r.stdout, stderr: r.stderr }) }] } }) + '\\n');
    }
  }
});
`, 'utf8');
  const child = spawn(process.execPath, [
    path.join(import.meta.dirname, 'harness-stdio-shim.mjs'),
    '--server-name', 'ctx-test',
    '--telemetry', path.join(tmpDir, 'tel.jsonl'),
    '--dedup-ms', '0',
    '--',
    process.execPath, fakeServer,
  ], { stdio: ['pipe', 'pipe', 'pipe'], cwd: tmpDir });
  const pending = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const m = JSON.parse(line);
      if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    }
  });
  t.after(() => {
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });
  let seq = 1;
  const call = (params) => new Promise((res) => {
    const id = seq++;
    pending.set(id, res);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params }) + '\n');
  });

  const r1 = await call({ name: 'ctx_execute', arguments: { language: 'shell', code: 'ls missing 2>nul' } });
  assert.equal(r1.result.content[0].text, 'REWRITTEN:ls missing 2>/dev/null');
  assert.equal(fs.existsSync(path.join(tmpDir, 'nul')), false);

  const r2 = await call({ name: 'ctx_execute', arguments: { language: 'python', code: 'import time; print("PARTIAL_OK", flush=True); time.sleep(5)' } });
  const pyRes = JSON.parse(r2.result.content[0].text);
  assert.equal(pyRes.status, 124);
  assert.ok(pyRes.stdout.includes('PARTIAL_OK'));
  assert.ok(pyRes.stderr.includes('[HARNESS_SOFT_TIMEOUT]'));
});

test('Issue #8 Layer-1: harness-stdio-shim spills >28KB tool output to HARNESS_SPILL_DIR with head+tail + read_lines pointer', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-spill-'));
  const spillDir = path.join(tmpDir, 'spills');
  const telPath = path.join(tmpDir, 'tel.jsonl');
  const fakeServer = path.join(tmpDir, 'fake-big-server.mjs');
  const fakeCode = [
    "import readline from 'node:readline';",
    "const NL = String.fromCharCode(10);",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });",
    "rl.on('line', (l) => {",
    "  if (!l.trim()) return;",
    "  const m = JSON.parse(l);",
    "  if (m.method === 'tools/call') {",
    "    const big = Array.from({ length: 1200 }, (_, i) => 'LINE_' + (i + 1) + '_' + 'X'.repeat(30)).join(NL);",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: big }] } }) + NL);",
    "  }",
    "});",
  ].join(String.fromCharCode(10));
  fs.writeFileSync(fakeServer, fakeCode, 'utf8');
  const child = spawn(process.execPath, [
    path.join(import.meta.dirname, 'harness-stdio-shim.mjs'),
    '--server-name', 'spill-test',
    '--telemetry', telPath,
    '--dedup-ms', '0',
    '--max-output-bytes', '28672',
    '--', process.execPath, fakeServer,
  ], {
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: tmpDir,
    env: { ...process.env, HARNESS_SPILL_DIR: spillDir },
  });
  const NL = String.fromCharCode(10);
  const pending = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf(NL)) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const m = JSON.parse(line);
      if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    }
  });
  t.after(() => {
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });
  const resp = await Promise.race([
    new Promise((res) => {
      pending.set(1, res);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'big_dump', arguments: {} } }) + NL);
    }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('spill test rpc timeout')), 8000)),
  ]);
  const outText = resp.result.content[0].text;
  assert.ok(Buffer.byteLength(outText, 'utf8') <= 28672, 'Spilled payload returned to browser must be <= 28KB');
  assert.match(outText, /HARNESS_OUTPUT_SPILLED/);
  assert.match(outText, /read_lines/);
  assert.ok(outText.includes('LINE_1_'));
  assert.ok(outText.includes('LINE_1200_'));
  const spillFiles = fs.readdirSync(spillDir).filter((f) => /^tool_spill_.*\.txt$/.test(f));
  assert.equal(spillFiles.length, 1, 'Exact one tool_spill_*.txt file must be written');
  const fullSaved = fs.readFileSync(path.join(spillDir, spillFiles[0]), 'utf8');
  assert.ok(fullSaved.includes('LINE_600_'), 'Middle lines must be preserved on disk');
  const tel = JSON.parse(fs.readFileSync(telPath, 'utf8').trim().split(/\r?\n/).at(-1));
  assert.equal(tel.spilled, true);
  assert.ok(tel.origResultBytes > 28672);
});
