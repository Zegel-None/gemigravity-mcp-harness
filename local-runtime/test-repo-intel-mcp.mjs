import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localServerScript = path.join(__dirname, 'repo-intel-mcp.mjs');
const hubServerScript = path.resolve('D:/Agent-Studio/_harness/repo-intel-mcp.mjs');

function createMcpClient(scriptPath, extraEnv = {}, cliArgs = []) {
  const proc = spawn(process.execPath, [scriptPath, ...cliArgs], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...extraEnv },
    windowsHide: true,
  });
  let buf = '';
  let nextId = 1;
  const pending = new Map();
  let stderrBuf = '';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (c) => { stderrBuf += c; });
  proc.on('exit', (code) => {
    for (const [id, p] of pending.entries()) {
      pending.delete(id);
      p.reject(new Error(`MCP exited code=${code}: ${stderrBuf.slice(-300)}`));
    }
  });
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    }
  });
  return {
    request: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`RPC timeout for ${method}`));
        }, 25000);
        pending.set(id, {
          resolve: (v) => { clearTimeout(timer); resolve(v); },
          reject: (e) => { clearTimeout(timer); reject(e); },
        });
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      }),
    notify: (method, params = {}) => {
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    },
    close: () => {
      try { proc.kill(); } catch {}
    },
  };
}

test('repo-intel-mcp SHA-256 parity between local-runtime and _harness', () => {
  assert.ok(fs.existsSync(localServerScript), 'local-runtime/repo-intel-mcp.mjs must exist');
  assert.ok(fs.existsSync(hubServerScript), '_harness/repo-intel-mcp.mjs must exist');
  const h1 = crypto.createHash('sha256').update(fs.readFileSync(localServerScript)).digest('hex');
  const h2 = crypto.createHash('sha256').update(fs.readFileSync(hubServerScript)).digest('hex');
  assert.equal(h1, h2, 'local-runtime and _harness copies must be byte-identical');
});

test('repo-intel-mcp live dual-repo stdio handshake, tools/list, codebase_map, and parseSentinel AST + callers', async (t) => {
  const client = createMcpClient(localServerScript, {
    REPO_INTEL_ROOTS: 'D:/Agent-Studio/antigravity-web-supervisor,D:/Agent-Studio/gemigravity-mcp-harness',
  });
  t.after(() => client.close());

  const init = await client.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'repo-intel-test', version: '1.0.0' },
  });
  assert.equal(init.serverInfo.name, 'repo-intel-mcp');
  client.notify('notifications/initialized', {});

  const listRes = await client.request('tools/list', {});
  const toolNames = listRes.tools.map((x) => x.name);
  assert.deepEqual(toolNames, ['codebase_map', 'locate_symbol', 'inspect_symbol_and_callers']);
  for (const tool of listRes.tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
  }

  const mapRes = await client.request('tools/call', { name: 'codebase_map', arguments: {} });
  const mapText = mapRes.content[0].text;
  assert.ok(Buffer.byteLength(mapText, 'utf8') < 4096, 'codebase_map must be strictly < 4096 bytes');
  assert.match(mapText, /antigravity-web-supervisor/);
  assert.match(mapText, /gemigravity-mcp-harness/);
  assert.match(mapText, /parseSentinel/);

  const locRes = await client.request('tools/call', {
    name: 'locate_symbol',
    arguments: { query: 'parseSentinel' },
  });
  const locText = locRes.content[0].text;
  assert.ok(Buffer.byteLength(locText, 'utf8') < 4096);
  assert.match(locText, /\[FRESH @ /);
  assert.match(locText, /extension\/runtime\/supervisor_content\.js:L\d+-L\d+/);

  const inspRes = await client.request('tools/call', {
    name: 'inspect_symbol_and_callers',
    arguments: { symbol: 'parseSentinel' },
  });
  const inspText = inspRes.content[0].text;
  assert.ok(Buffer.byteLength(inspText, 'utf8') < 4096);
  assert.match(
    inspText,
    /^\[FRESH @ [0-9a-f]+(?:\+dirty)? \| Symbol: parseSentinel \(\d+L, closed\) \| All Workspace Callers: \d+ of \d+ shown \| Callees: \d+\]/,
  );
  assert.match(inspText, /inspectNow\(\)/);
  assert.match(inspText, /SUPERVISOR_DONE/);
});

test('repo-intel-mcp dirty-file Lazy Sync-on-Read and <4KB giant symbol structural outline guardrail', async (t) => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-intel-lazy-'));
  t.after(() => fs.rmSync(tmpRepo, { recursive: true, force: true }));

  execFileSync('git', ['init'], { cwd: tmpRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@harness.local'], { cwd: tmpRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Harness Test'], { cwd: tmpRepo, stdio: 'ignore' });

  const modPath = path.join(tmpRepo, 'worker.mjs');
  fs.writeFileSync(
    modPath,
    [
      'export function computeAlpha(x) {',
      '  return x + 1;',
      '}',
      '',
      'export function runPipeline(v) {',
      '  return computeAlpha(v);',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  execFileSync('git', ['add', '.'], { cwd: tmpRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpRepo, stdio: 'ignore' });

  const tmpMap = path.join(tmpRepo, 'LIVE_MAP.md');
  const client = createMcpClient(hubServerScript, {
    REPO_INTEL_ROOTS: tmpRepo,
    REPO_INTEL_MAP_PATH: tmpMap,
  });
  t.after(() => client.close());

  await client.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'lazy-sync-test', version: '1.0.0' },
  });

  const cleanRes = await client.request('tools/call', {
    name: 'inspect_symbol_and_callers',
    arguments: { symbol: 'computeAlpha' },
  });
  const cleanText = cleanRes.content[0].text;
  assert.match(cleanText, /^\[FRESH @ [0-9a-f]{7,8} \| Symbol: computeAlpha \(3L, closed\)/);
  assert.match(cleanText, /runPipeline\(\)/);

  const giantLines = ['export function giantMonolith(action) {'];
  for (let i = 1; i <= 160; i++) {
    if (i % 20 === 0) giantLines.push(`  if (action === "step_${i}") { return computeAlpha(${i}); }`);
    else giantLines.push(`  const paddingVar_${i} = "segment_${i}_" + "x".repeat(36);`);
  }
  giantLines.push('  return 0;', '}');

  fs.writeFileSync(
    modPath,
    [
      'export function computeAlpha(x) {',
      '  const doubled = x * 2;',
      '  return doubled + 42;',
      '}',
      '',
      'export function runPipeline(v) {',
      '  return computeAlpha(v);',
      '}',
      '',
      'export function dirtyUncommittedCaller(z) {',
      '  return computeAlpha(z + 5);',
      '}',
      '',
      ...giantLines,
      '',
    ].join('\n'),
    'utf8',
  );

  const dirtyRes = await client.request('tools/call', {
    name: 'inspect_symbol_and_callers',
    arguments: { symbol: 'computeAlpha' },
  });
  const dirtyText = dirtyRes.content[0].text;
  assert.match(dirtyText, /^\[FRESH @ [0-9a-f]{7,8}\+dirty \| Symbol: computeAlpha \(4L, closed\)/);
  assert.match(dirtyText, /doubled \+ 42/);
  assert.match(dirtyText, /dirtyUncommittedCaller\(\)/);
  assert.ok(Buffer.byteLength(dirtyText, 'utf8') < 4096);

  const giantRes = await client.request('tools/call', {
    name: 'inspect_symbol_and_callers',
    arguments: { symbol: 'giantMonolith' },
  });
  const giantText = giantRes.content[0].text;
  const giantBytes = Buffer.byteLength(giantText, 'utf8');
  assert.ok(giantBytes < 4096, `Expected giant symbol response < 4096B, got ${giantBytes}B`);
  assert.match(giantText, /Symbol: giantMonolith \(\d+L, closed\)/);
  assert.match(giantText, /structural outline & exact line pointers/);
});
