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
const MONOREPO_ROOT = path.resolve(__dirname, '..');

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
    for (let idx = buf.indexOf('\n'); idx !== -1; idx = buf.indexOf('\n')) {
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

test('repo-intel-mcp live monorepo stdio handshake, tools/list, codebase_map, file_skeleton, and parseSentinel AST + callers', async (t) => {
  const client = createMcpClient(localServerScript, {
    REPO_INTEL_ROOTS: MONOREPO_ROOT,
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
  assert.deepEqual(toolNames, ['codebase_map', 'locate_symbol', 'inspect_symbol_and_callers', 'file_skeleton', 'ast_search']);
  for (const tool of listRes.tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
  }

  const mapRes = await client.request('tools/call', { name: 'codebase_map', arguments: {} });
  const mapText = mapRes.content[0].text;
  assert.ok(Buffer.byteLength(mapText, 'utf8') < 4096, 'codebase_map must be strictly < 4096 bytes');
  assert.match(mapText, /gemigravity-mcp-harness/);
  assert.match(mapText, /parseSentinel/);

  const locRes = await client.request('tools/call', {
    name: 'locate_symbol',
    arguments: { query: 'parseSentinel' },
  });
  const locText = locRes.content[0].text;
  assert.ok(Buffer.byteLength(locText, 'utf8') < 4096);
  assert.match(locText, /\[FRESH @ /);
  assert.match(locText, /supervisor\/extension\/runtime\/supervisor_content\.js:L\d+-L\d+/);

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
  const client = createMcpClient(localServerScript, {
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

test('repo-intel-mcp REPO_INTEL_SCAN_DIRS dynamically discovers child repos without restart', async (t) => {
  const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-intel-scan-'));
  t.after(() => fs.rmSync(parentDir, { recursive: true, force: true }));

  const baseRepo = path.join(parentDir, 'base-repo');
  const scanParent = path.join(parentDir, 'workspace-parent');
  const childA = path.join(scanParent, 'child-alpha');
  const docsOnly = path.join(scanParent, 'docs-archive');
  fs.mkdirSync(baseRepo, { recursive: true });
  fs.mkdirSync(path.join(childA, 'src'), { recursive: true });
  fs.mkdirSync(docsOnly, { recursive: true });

  fs.writeFileSync(path.join(baseRepo, 'index.mjs'), 'export function baseHelper() { return 1; }\n', 'utf8');
  const alphaFile = path.join(childA, 'src', 'engine.py');
  fs.writeFileSync(
    alphaFile,
    'class AlphaSchema:\n    pass\n\ndef extract_alpha_fields(doc):\n    return AlphaSchema()\n',
    'utf8',
  );
  fs.writeFileSync(path.join(docsOnly, 'README.md'), '# Docs only\n', 'utf8');

  const client = createMcpClient(localServerScript, {
    REPO_INTEL_ROOTS: baseRepo,
    REPO_INTEL_SCAN_DIRS: scanParent,
  });
  t.after(() => client.close());

  await client.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'scan-dir-test', version: '1.0.0' },
  });

  const skelRes = await client.request('tools/call', {
    name: 'file_skeleton',
    arguments: { path: alphaFile },
  });
  const skelText = skelRes.content[0].text;
  assert.match(skelText, /AlphaSchema/);
  assert.match(skelText, /extract_alpha_fields/);

  // Create a brand-new sibling project AFTER the server started — must work without restart
  const childB = path.join(scanParent, 'child-beta');
  fs.mkdirSync(childB, { recursive: true });
  const betaFile = path.join(childB, 'parser.py');
  fs.writeFileSync(betaFile, 'def parse_beta_record(x):\n    return x\n', 'utf8');

  const locRes = await client.request('tools/call', {
    name: 'locate_symbol',
    arguments: { query: 'parse_beta_record', repo: 'child-beta' },
  });
  const locText = locRes.content[0].text;
  assert.match(locText, /\[child-beta\]/);
  assert.match(locText, /parse_beta_record/);

  // Structural AST pattern search via ast-grep across dynamically discovered child repos (spaces + $ + newline safe)
  const astRes = await client.request('tools/call', {
    name: 'ast_search',
    arguments: { pattern: 'return $X', lang: 'python', repo: 'child-alpha' },
  });
  const astText = astRes.content[0].text;
  assert.match(astText, /\[AST-SEARCH/);
  assert.match(astText, /\[child-alpha\]/);
  assert.match(astText, /AlphaSchema\(\)/);

  const astFnRes = await client.request('tools/call', {
    name: 'ast_search',
    arguments: { pattern: 'def $FN($ARG):\n    $$$', lang: 'python', repo: 'child-alpha' },
  });
  assert.match(astFnRes.content[0].text, /extract_alpha_fields/);

  // Without `lang`, ast_search MUST skip .md prose files (no tree-sitter-markdown wildcard false positives)
  fs.writeFileSync(path.join(childA, 'NOTES.md'), '# Notes\n\nRelative `$id` paragraph with prose.\n', 'utf8');
  const astNoLangRes = await client.request('tools/call', {
    name: 'ast_search',
    arguments: { pattern: 'AlphaSchema($$$)' },
  });
  const astNoLangText = astNoLangRes.content[0].text;
  assert.match(astNoLangText, /AlphaSchema\(\)/);
  assert.ok(!astNoLangText.includes('.md:'), `Unexpected Markdown false positive in lang-less ast_search: ${astNoLangText}`);

  // Non-harness repos must NOT query/emit harness-specific curated Key Anchors
  fs.writeFileSync(path.join(childB, 'sentinel_collision.py'), 'def parseSentinel(x):\n    return x\n', 'utf8');
  const mapNonHarness = await client.request('tools/call', {
    name: 'codebase_map',
    arguments: { focus_repo: 'child-beta' },
  });
  assert.ok(!mapNonHarness.content[0].text.includes('Key Anchors'), 'Business repo must skip harness-only Key Anchors');
});
