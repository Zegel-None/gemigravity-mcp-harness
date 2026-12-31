import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  resolveOutputCaps,
  V05_DEFAULT_GENERAL_CAP_BYTES,
  V05_DEFAULT_EXEC_CAP_BYTES,
  V05_STRUCTURED_EXEC_CAP_BYTES,
  classifyExecOutput,
  computePythonSoftTimeoutSec,
  resolveGatewayExecCeilingMs,
} from './harness-stdio-shim.mjs';

const __DIR = path.dirname(fileURLToPath(import.meta.url));
const shimScript = path.join(__DIR, 'harness-stdio-shim.mjs');

function spawnShimClient({ childScript, workspaceRoot, spillDir, telemetryPath, extraArgs = [], extraEnv = {} }) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.HARNESS_MAX_OUTPUT_BYTES;
  delete cleanEnv.HARNESS_EXEC_MAX_OUTPUT_BYTES;
  delete cleanEnv.HARNESS_MAX_TOOL_OUTPUT_BYTES;

  const proc = spawn(
    process.execPath,
    [
      shimScript,
      '--server-name',
      'v05-test',
      '--telemetry',
      telemetryPath,
      '--dedup-ms',
      '0',
      '--spill-dir',
      spillDir,
      ...extraArgs,
      '--',
      process.execPath,
      childScript,
      workspaceRoot,
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...cleanEnv,
        HARNESS_WORKSPACE_ROOT: workspaceRoot,
        HARNESS_SPILL_DIR: spillDir,
        ...extraEnv,
      },
    }
  );

  let nextId = 1;
  const pending = new Map();
  const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  proc.stderr.on('data', () => {});

  return {
    callTool: (name, args = {}) =>
      new Promise((resolve) => {
        const id = nextId++;
        pending.set(id, { resolve });
        proc.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            method: 'tools/call',
            params: { name, arguments: args },
          }) + '\n'
        );
      }),
    close: () => {
      rl.close();
      proc.kill();
    },
  };
}

function writeFakeDownstreamServer(filePath, counterFile) {
  const code = `
import fs from 'node:fs';
import readline from 'node:readline';

const counterFile = ${JSON.stringify(counterFile)};
function bump(tool) {
  let obj = {};
  try { obj = JSON.parse(fs.readFileSync(counterFile, 'utf8')); } catch {}
  obj[tool] = (obj[tool] || 0) + 1;
  fs.writeFileSync(counterFile, JSON.stringify(obj), 'utf8');
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method !== 'tools/call') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
    return;
  }
  const { name, arguments: args = {} } = msg.params || {};
  bump(name);

  if (name === 'ctx_execute' && args.code && args.code.includes('BIG_TRACEBACK')) {
    const lines = ['HEADER_FIRST_LINE_OK'];
    for (let i = 1; i <= 340; i++) {
      lines.push('MIDDLE_NOISE_ROW_' + i + '_' + 'X'.repeat(36));
    }
    lines.push('Traceback (most recent call last):');
    lines.push('  File "/workspace/worker_engine.py", line 142, in execute_batch');
    lines.push('    raise ValueError("critical dimension mismatch: 768 != 1024")');
    lines.push('ValueError: critical dimension mismatch: 768 != 1024');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: lines.join('\\n') }] }
    }) + '\\n');
    return;
  }

  if (name === 'codebase_map' && args.bigGeneral) {
    const lines = ['MAP_HEADER_OK'];
    for (let i = 1; i <= 340; i++) {
      lines.push('MODULE_ENTRY_' + i + '_' + 'Y'.repeat(40));
    }
    lines.push('MAP_FOOTER_DONE');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: lines.join('\\n') }] }
    }) + '\\n');
    return;
  }

  if (name === 'ctx_execute' && args.code && args.code.includes('ALWAYS_FAIL_CMD')) {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        isError: true,
        content: [{ type: 'text', text: 'ERROR: exit_code=2 File "src/broken.py", line 88\\nSyntaxError: invalid syntax' }]
      }
    }) + '\\n');
    return;
  }

  if (name === 'read_lines') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: '1: def ok(): pass' }] }
    }) + '\\n');
    return;
  }

  if (name === 'ctx_search') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: 'L42: def target_fn():' }] }
    }) + '\\n');
    return;
  }

  process.stdout.write(JSON.stringify({
    jsonrpc: '2.0',
    id: msg.id,
    result: { content: [{ type: 'text', text: 'OK' }] }
  }) + '\\n');
});
`;
  fs.writeFileSync(filePath, code, 'utf8');
}

test('v0.5 Gate 2a: Head+Tail 35/65 spill on >4KB ctx_execute preserves head, traceback tail, KEY_ERROR_ANCHORS, and full spill file', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-v05-spill-'));
  const spillDir = path.join(tmpDir, 'spills');
  const telPath = path.join(tmpDir, 'telemetry.jsonl');
  const counterFile = path.join(tmpDir, 'counts.json');
  const childScript = path.join(tmpDir, 'fake-child.mjs');
  writeFakeDownstreamServer(childScript, counterFile);

  const client = spawnShimClient({
    childScript,
    workspaceRoot: tmpDir,
    spillDir,
    telemetryPath: telPath,
  });
  t.after(() => {
    client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const resp = await client.callTool('ctx_execute', { language: 'shell', code: 'echo BIG_TRACEBACK' });
  const text = resp.result.content[0].text;
  const byteLen = Buffer.byteLength(text, 'utf8');

  assert.ok(byteLen <= V05_DEFAULT_EXEC_CAP_BYTES, `Expected spilled exec output strictly <= ${V05_DEFAULT_EXEC_CAP_BYTES} B, got ${byteLen} B`);
  assert.match(text, /\[HEAD lines 1\.\.\d+\]/);
  assert.ok(text.includes('HEADER_FIRST_LINE_OK'), 'Must preserve head lines');
  assert.match(text, /\[TAIL lines \d+\.\.\d+\]/);
  assert.ok(text.includes('ValueError: critical dimension mismatch: 768 != 1024'), 'Must preserve tail traceback');
  assert.ok(text.includes('[KEY_ERROR_ANCHORS]'), 'Must include extracted error anchors');
  assert.match(text, /worker_engine\.py:142/);

  const matchSpill = text.match(/spillPath=([^\s\n]+)/);
  assert.ok(matchSpill, `Expected spillPath=... pointer in:\n${text}`);
  const spillFile = matchSpill[1];
  assert.ok(fs.existsSync(spillFile), `Spill file must exist on disk: ${spillFile}`);
  const fullSpilled = fs.readFileSync(spillFile, 'utf8');
  assert.ok(Buffer.byteLength(fullSpilled, 'utf8') > 10000, 'Full >10KB output must be preserved in spill file');
  assert.ok(fullSpilled.includes('MIDDLE_NOISE_ROW_130_'), 'Middle lines must exist intact in spill file');
});

test('v0.5 Gate 2b: Blind-Read Guard blocks 4th consecutive unindexed read_lines on >200L code file, exempts docs/spills, and resets after ctx_search', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-v05-blind-'));
  const spillDir = path.join(tmpDir, 'spills');
  fs.mkdirSync(spillDir, { recursive: true });
  const telPath = path.join(tmpDir, 'telemetry.jsonl');
  const counterFile = path.join(tmpDir, 'counts.json');
  const childScript = path.join(tmpDir, 'fake-child.mjs');
  writeFakeDownstreamServer(childScript, counterFile);

  const bigCodePath = path.join(tmpDir, 'big_service.py');
  fs.writeFileSync(
    bigCodePath,
    Array.from({ length: 320 }, (_, i) => `def fn_${i + 1}(): return ${i + 1}`).join('\n'),
    'utf8'
  );
  const bigDocPath = path.join(tmpDir, 'SPEC.md');
  fs.writeFileSync(
    bigDocPath,
    Array.from({ length: 320 }, (_, i) => `# Heading ${i + 1}`).join('\n'),
    'utf8'
  );
  const spillSample = path.join(spillDir, 'tool_spill_1700000000_abcd1234.txt');
  fs.writeFileSync(
    spillSample,
    Array.from({ length: 350 }, (_, i) => `SPILL_${i + 1}`).join('\n'),
    'utf8'
  );

  const client = spawnShimClient({
    childScript,
    workspaceRoot: tmpDir,
    spillDir,
    telemetryPath: telPath,
  });
  t.after(() => {
    client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  for (let i = 1; i <= 3; i++) {
    const r = await client.callTool('read_lines', { path: 'big_service.py', startLine: i * 10, endLine: i * 10 + 15 });
    assert.equal(Boolean(r.result.isError), false, `Read #${i} should succeed`);
  }

  const r4 = await client.callTool('read_lines', { path: 'big_service.py', startLine: 100, endLine: 120 });
  assert.equal(r4.result.isError, true);
  assert.match(r4.result.content[0].text, /\[HARNESS_GUARD:BLIND_READ_BLOCKED\]/);
  const countsAfter4 = JSON.parse(fs.readFileSync(counterFile, 'utf8'));
  assert.equal(countsAfter4.read_lines, 3, '4th read_lines must be blocked locally without calling child server');

  for (let i = 0; i < 5; i++) {
    const rm = await client.callTool('read_lines', { path: 'SPEC.md', startLine: i + 1, endLine: i + 5 });
    assert.equal(Boolean(rm.result.isError), false);
    const rs = await client.callTool('read_lines', { path: spillSample, startLine: i + 1, endLine: i + 5 });
    assert.equal(Boolean(rs.result.isError), false);
  }

  await client.callTool('ctx_search', { queries: ['fn_200'] });
  const rAfterSearch = await client.callTool('read_lines', { path: 'big_service.py', startLine: 195, endLine: 210 });
  assert.equal(Boolean(rAfterSearch.result.isError), false);
});

test('v0.5 Gate 2c: Spin-Loop Guard blocks 3rd consecutive identical failing execution command locally', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-v05-spin-'));
  const spillDir = path.join(tmpDir, 'spills');
  const telPath = path.join(tmpDir, 'telemetry.jsonl');
  const counterFile = path.join(tmpDir, 'counts.json');
  const childScript = path.join(tmpDir, 'fake-child.mjs');
  writeFakeDownstreamServer(childScript, counterFile);

  const client = spawnShimClient({
    childScript,
    workspaceRoot: tmpDir,
    spillDir,
    telemetryPath: telPath,
  });
  t.after(() => {
    client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const f1 = await client.callTool('ctx_execute', { language: 'shell', code: 'pytest ALWAYS_FAIL_CMD -k broken' });
  assert.equal(f1.result.isError, true);
  assert.ok(!f1.result.content[0].text.includes('SPIN_LOOP_BLOCKED'));

  const f2 = await client.callTool('ctx_execute', { language: 'shell', code: 'pytest ALWAYS_FAIL_CMD -k broken' });
  assert.equal(f2.result.isError, true);
  assert.ok(!f2.result.content[0].text.includes('SPIN_LOOP_BLOCKED'));

  const f3 = await client.callTool('ctx_execute', { language: 'shell', code: 'pytest ALWAYS_FAIL_CMD -k broken' });
  assert.equal(f3.result.isError, true);
  assert.match(f3.result.content[0].text, /\[HARNESS_GUARD:SPIN_LOOP_BLOCKED\]/);
  const counts = JSON.parse(fs.readFileSync(counterFile, 'utf8'));
  assert.equal(counts.ctx_execute, 2, '3rd identical failing command must be short-circuited before child spawn/RPC');
});

test('v0.5 Fix1 Gate 2d: Legacy HARNESS_MAX_TOOL_OUTPUT_BYTES=28672 in gateway-edge3006.json never widens 12288B/10240B SSOT caps, while explicit v0.5 env vars still allow rollback', async (t) => {
  assert.deepEqual(resolveOutputCaps({}), { maxOutputBytes: 12288, execMaxOutputBytes: 10240 });
  assert.deepEqual(
    resolveOutputCaps({ HARNESS_MAX_TOOL_OUTPUT_BYTES: '28672' }),
    { maxOutputBytes: 12288, execMaxOutputBytes: 10240 },
    'Legacy 28672 must be clamped to SSOT 12288/10240 ceilings'
  );
  assert.deepEqual(
    resolveOutputCaps({ HARNESS_MAX_TOOL_OUTPUT_BYTES: '2048' }),
    { maxOutputBytes: 2048, execMaxOutputBytes: 2048 },
    'Stricter legacy value <4096 may still tighten caps'
  );
  assert.deepEqual(
    resolveOutputCaps({
      HARNESS_MAX_TOOL_OUTPUT_BYTES: '28672',
      HARNESS_MAX_OUTPUT_BYTES: '28672',
      HARNESS_EXEC_MAX_OUTPUT_BYTES: '16384',
    }),
    { maxOutputBytes: 28672, execMaxOutputBytes: 16384 },
    'Explicit v0.5 HARNESS_MAX_OUTPUT_BYTES / HARNESS_EXEC_MAX_OUTPUT_BYTES must still allow deliberate rollback'
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-v05-legacy28k-'));
  const spillDir = path.join(tmpDir, 'spills');
  const telPath = path.join(tmpDir, 'telemetry.jsonl');
  const counterFile = path.join(tmpDir, 'counts.json');
  const childScript = path.join(tmpDir, 'fake-child.mjs');
  writeFakeDownstreamServer(childScript, counterFile);

  const client = spawnShimClient({
    childScript,
    workspaceRoot: tmpDir,
    spillDir,
    telemetryPath: telPath,
    extraEnv: { HARNESS_MAX_TOOL_OUTPUT_BYTES: '28672' },
  });
  t.after(() => {
    client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const execResp = await client.callTool('ctx_execute', { language: 'shell', code: 'echo BIG_TRACEBACK' });
  const execText = execResp.result.content[0].text;
  assert.match(execText, /\[HARNESS_OUTPUT_SPILLED\] Tool=ctx_execute \| \d+B \(\d+L\) > cap 10240B/);
  assert.ok(Buffer.byteLength(execText, 'utf8') <= 10240);

  const genResp = await client.callTool('codebase_map', { bigGeneral: true });
  const genText = genResp.result.content[0].text;
  assert.match(genText, /\[HARNESS_OUTPUT_SPILLED\] Tool=codebase_map \| \d+B \(\d+L\) > cap 12288B/);
  assert.ok(Buffer.byteLength(genText, 'utf8') <= 12288);
});

test('v0.5 Fix1 Gate 2e: Scoped Gemini Native MCP Userscript v6.1 Zero-Trust Scope Lock & PS1 Template Integrity', async () => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  assert.ok(fs.existsSync(userscriptPath), 'gemini-mcp-auto-allow-v6.user.js must exist');
  const userscriptSrc = fs.readFileSync(userscriptPath, 'utf8');
  assert.ok(!userscriptSrc.includes('8731'), 'Legacy 127.0.0.1:8731/log endpoint must be completely removed');
  assert.match(userscriptSrc, /@grant\s+GM_addValueChangeListener/);
  assert.match(userscriptSrc, /@run-at\s+document-start/);

  const importedMod = await import(pathToFileURL(userscriptPath).href);
  const v6 =
    (importedMod && importedMod.default && importedMod.default.SCRIPT_VERSION ? importedMod.default : null) ||
    globalThis.__geminiMcpAutoAllowV6Core;
  assert.equal(v6.SCRIPT_VERSION, '6.4.4');
  assert.match(userscriptSrc, /workerTicker\.onerror\s*=/, 'Must handle async CSP Worker kill via onerror');
  assert.match(userscriptSrc, /interval_heartbeat/, 'Must keep unconditional setInterval heartbeat');

  // 0) Exact live Gemini Web card captured 2026-12-21: "Let Gemini use \"ctx execute\" from Gemigravity Streamable Mcp Hub" + "允许"/"拒绝"
  const okLiveGeminiCard = v6.evaluateConsentCardScope({
    cardText: 'Gemigravity Streamable Mcp Hub Let Gemini use "ctx execute" from Gemigravity Streamable Mcp Hub 拒绝 允许',
    buttonLabel: '允许',
    hasRejectSibling: true,
    phraseArmed: false,
  });
  assert.equal(okLiveGeminiCard.allow, true, 'Live Gemini card with space-separated tool name & "Let Gemini use" must be approved');
  assert.equal(okLiveGeminiCard.reason, 'APPROVED_HARNESS_MCP');
  assert.equal(okLiveGeminiCard.matchedApp, 'gemigravity');
  assert.equal(okLiveGeminiCard.matchedTool, 'ctx_execute');
  assert.equal(okLiveGeminiCard.phraseArmed, true);

  // 1) Positive Harness MCP cards are approved
  const okReadLines = v6.evaluateConsentCardScope({
    cardText: 'Gemigravity Streamable MCP wants to run tool read_lines on path mcp/supervisor_mcp.py',
    buttonLabel: 'Allow once',
    hasRejectSibling: true,
  });
  assert.equal(okReadLines.allow, true);
  assert.equal(okReadLines.reason, 'APPROVED_HARNESS_MCP');
  assert.equal(okReadLines.matchedTool, 'read_lines');

  const okCtx = v6.evaluateConsentCardScope({
    cardText: '正在等待您的确认：允许 Gemini 调用连接的应用 harness-streamable-3008 中的 ctx_execute 工具？',
    buttonLabel: '仅允许一次',
    hasRejectSibling: true,
  });
  assert.equal(okCtx.allow, true);
  assert.equal(okCtx.matchedTool, 'ctx_execute');
  assert.equal(okCtx.phraseArmed, true);

  // 2) Gmail / Drive / Calendar / Workspace / Payments / Delete are HARD VETOED even if trick text includes tool names & PHRASE_RE
  for (const [label, cardText, expectedBlockId] of [
    ['Gmail send', 'Waiting for your confirmation: Allow Google Gmail to send email to team@company.com (read_lines note)', 'google_gmail'],
    ['Drive delete', '正在等待您的确认：Google Drive wants permission to modify drive files in My Drive', 'google_drive'],
    ['Calendar invite', 'Google Calendar: create calendar event tomorrow at 9:00 AM', 'google_calendar'],
    ['Workspace', 'Connect Google Workspace extension to access corporate documents', 'google_workspace'],
    ['Payment checkout', 'Confirm payment and place order ($49.00) with Google Pay', 'youtube_maps_travel'],
    ['CN checkout', '正在等待您的确认：是否确认下单并立即支付 ¥199.00？（harness 测试）', 'payment_or_checkout'],
    ['Delete chat', 'Delete conversation? This will permanently delete this chat history.', 'destructive_account_or_chat_delete'],
  ]) {
    const res = v6.evaluateConsentCardScope({
      cardText,
      buttonLabel: 'Allow',
      hasRejectSibling: true,
      phraseArmed: true,
    });
    assert.equal(res.allow, false, `Must block high-risk card: ${label}`);
    assert.equal(res.reason, 'BLOCKED_BY_DENYLIST');
    assert.equal(res.blockedBy, expectedBlockId);
  }

  // 3) Unscoped 3rd-party Connected Apps are skipped in strict harness_only mode (while default AllSafe allows non-blocked apps)
  const unscopedApp = v6.evaluateConsentCardScope(
    {
      cardText: 'Waiting for your confirmation: Notion Connected App wants to run create_database_page',
      buttonLabel: 'Allow once',
      hasRejectSibling: true,
      phraseArmed: true,
    },
    { allowAllNonBlocked: false }
  );
  assert.equal(unscopedApp.allow, false);
  assert.equal(unscopedApp.reason, 'SKIPPED_UNSCOPED_APP');

  // 4) Non-consent button lacking Cancel/Deny sibling or inside Edge Extension DOM is rejected
  assert.equal(
    v6.evaluateConsentCardScope({
      cardText: 'Gemigravity Harness read_lines',
      buttonLabel: 'Allow',
      hasRejectSibling: false,
    }).allow,
    false
  );
  assert.equal(
    v6.evaluateConsentCardScope({
      cardText: 'Gemigravity Harness read_lines',
      buttonLabel: 'Allow',
      hasRejectSibling: true,
      isInsideExtensionDom: true,
    }).allow,
    false
  );

  // 5) PowerShell 5.1 + Markdown template static guard checks
  const tunnelPs1 = fs.readFileSync(path.join(__DIR, 'manage-mcp-tunnel.ps1'), 'utf8');
  const servicesPs1 = fs.readFileSync(path.join(__DIR, 'harness-services.ps1'), 'utf8');
  assert.ok(tunnelPs1.includes('Add-Type -AssemblyName System.Net.Http'), 'manage-mcp-tunnel.ps1 must load System.Net.Http for PS 5.1');
  assert.ok(servicesPs1.includes('Add-Type -AssemblyName System.Net.Http'), 'harness-services.ps1 must load System.Net.Http for PS 5.1');
  assert.ok(tunnelPs1.includes('[System.Net.WebRequest]::Create'), 'manage-mcp-tunnel.ps1 must use proxy-free WebRequest primary probe');
  assert.ok(servicesPs1.includes('[System.Net.WebRequest]::Create'), 'harness-services.ps1 must use proxy-free WebRequest primary probe');
  assert.ok(tunnelPs1.includes("$docTemplate = @'"), 'manage-mcp-tunnel.ps1 must use single-quoted literal here-string for Markdown');
  assert.ok(tunnelPs1.includes('```powershell'), 'Markdown triple-backtick powershell fence must remain intact');
  assert.ok(tunnelPs1.includes('`trycloudflare.com`'), 'Backticked trycloudflare.com must not lose `t to Tab escape');
  assert.ok(!tunnelPs1.includes('streamable-hub-3008'), 'manage-mcp-tunnel.ps1 must use canonical service name streamable-3008');
});

test('v0.5 Fix2 Gate 2f: Userscript v6.1 absorbs v5.6.3 Shadow DOM penetration, PHRASE_RE+TTL state machine, background visibility/rAF keepalive, and GM_addValueChangeListener cross-tab sync', async () => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  await import(pathToFileURL(userscriptPath).href);
  const v6 = globalThis.__geminiMcpAutoAllowV6Core;
  assert.equal(v6.SCRIPT_VERSION, '6.4.4');

  // --- Mechanism 1: Deep Open Shadow DOM Traversal & Ancestor Piercing ---
  function makeText(val, parent) {
    return { nodeType: 3, nodeValue: val, parentElement: parent, getRootNode: () => parent.getRootNode() };
  }
  function makeElem(tag, attrs = {}, parent = null, rootObj = null) {
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      parentElement: parent,
      childNodes: [],
      shadowRoot: null,
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      matches: (sel) => Boolean(attrs._matchSelector && sel.includes(attrs._matchSelector)),
      closest: (sel) => (attrs._matchSelector && sel.includes(attrs._matchSelector) ? el : null),
      getRootNode: () => rootObj || el,
    };
    return el;
  }

  const docRoot = { nodeType: 9, childNodes: [] };
  const turnHost = makeElem('MODEL-RESPONSE', {}, null, docRoot);
  docRoot.childNodes.push(turnHost);

  const turnShadow = { nodeType: 11, host: turnHost, childNodes: [] };
  turnHost.shadowRoot = turnShadow;

  const consentCard = makeElem('MCP-CONSENT-CARD', {}, null, turnShadow);
  turnShadow.childNodes.push(consentCard);
  consentCard.childNodes.push(makeText('正在等待您的确认 — Gemigravity streamable-3008 tool: locate_symbol', consentCard));

  // Nested Material Web Component buttons with their own inner shadowRoots
  const mdAllowHost = makeElem('MD-FILLED-BUTTON', {}, consentCard, turnShadow);
  const mdAllowShadow = { nodeType: 11, host: mdAllowHost, childNodes: [] };
  mdAllowHost.shadowRoot = mdAllowShadow;
  const innerAllowBtn = makeElem('BUTTON', {}, null, mdAllowShadow);
  innerAllowBtn.childNodes.push(makeText('Allow once', innerAllowBtn));
  mdAllowShadow.childNodes.push(innerAllowBtn);

  const mdCancelHost = makeElem('MD-TEXT-BUTTON', {}, consentCard, turnShadow);
  const mdCancelShadow = { nodeType: 11, host: mdCancelHost, childNodes: [] };
  mdCancelHost.shadowRoot = mdCancelShadow;
  const innerCancelBtn = makeElem('BUTTON', {}, null, mdCancelShadow);
  innerCancelBtn.childNodes.push(makeText('Cancel', innerCancelBtn));
  mdCancelShadow.childNodes.push(innerCancelBtn);

  consentCard.childNodes.push(mdAllowHost, mdCancelHost);

  const discoveredShadows = [];
  const scanRes = v6.collectDeepInteractiveElements(docRoot, {
    onShadowRoot: (sr) => discoveredShadows.push(sr),
  });
  assert.equal(discoveredShadows.length, 3, 'Must traverse all 3 nested open shadowRoots');
  assert.ok(scanRes.buttons.includes(innerAllowBtn), 'Must discover inner <button> inside nested <md-filled-button> shadowRoot');
  assert.ok(scanRes.buttons.includes(innerCancelBtn), 'Must discover inner Cancel <button> inside nested <md-text-button> shadowRoot');
  assert.equal(scanRes.phraseHits.length, 1, 'Must capture PHRASE_RE text node inside Shadow DOM');
  assert.equal(scanRes.phraseHits[0].phrase, '正在等待您的确认');

  const deepCardText = v6.extractDeepText(consentCard);
  assert.ok(deepCardText.includes('正在等待您的确认'));
  assert.ok(deepCardText.includes('locate_symbol'));
  assert.ok(deepCardText.includes('Allow once'));
  assert.equal(v6.isDescendantAcrossShadow(innerAllowBtn, consentCard), true);
  assert.equal(v6.isDescendantAcrossShadow(innerCancelBtn, consentCard), true);

  // Verify closestAcrossShadow detects Edge Extension boundary even across a Shadow DOM host!
  const extWrapper = makeElem('DIV', { _matchSelector: '.function-block' }, null, docRoot);
  const extShadowHost = makeElem('CUSTOM-WIDGET', {}, extWrapper, docRoot);
  const extShadow = { nodeType: 11, host: extShadowHost, childNodes: [] };
  extShadowHost.shadowRoot = extShadow;
  const extInnerBtn = makeElem('BUTTON', {}, null, extShadow);
  extInnerBtn.parentElement = null;
  assert.equal(v6.closestAcrossShadow(extInnerBtn, '.function-block'), extWrapper);

  // --- Mechanism 2: Background Tab visibilityState/hidden Spoofing & rAF Rescue ---
  let physicalHidden = true;
  let activeFlag = true;
  const docListeners = {};
  const mockDoc = {
    addEventListener: (ev, fn) => {
      docListeners[ev] = fn;
    },
  };
  Object.defineProperty(mockDoc, 'hidden', {
    configurable: true,
    get: () => physicalHidden,
  });
  Object.defineProperty(mockDoc, 'visibilityState', {
    configurable: true,
    get: () => (physicalHidden ? 'hidden' : 'visible'),
  });

  let nativeRafCalls = 0;
  let bgRafFiredTs = null;
  const mockWin = {
    performance: { now: () => 1234.5 },
    requestAnimationFrame: () => {
      nativeRafCalls += 1;
      return 1;
    },
    cancelAnimationFrame: () => {},
  };

  const bgCtrl = v6.installBackgroundVisibilityController(mockWin, mockDoc, () => activeFlag);
  // Active while physically hidden -> page sees visible/false, internal realHidden stays true
  assert.equal(mockDoc.hidden, false);
  assert.equal(mockDoc.visibilityState, 'visible');
  assert.equal(bgCtrl.readRealHidden(), true);
  assert.equal(mockDoc.__harnessRealHidden, true);

  // Hidden visibilitychange propagation is intercepted while active
  let stopped = false;
  docListeners.visibilitychange({ stopImmediatePropagation: () => { stopped = true; } });
  assert.equal(stopped, true);

  // Hidden rAF queues into Worker rescue queue instead of dead 0Hz native rAF
  mockWin.requestAnimationFrame((ts) => {
    bgRafFiredTs = ts;
  });
  assert.equal(nativeRafCalls, 0);
  bgCtrl.flushBackgroundRaf();
  assert.equal(bgRafFiredTs, 1234.5);

  // When paused (activeFlag = false), native hidden/visibilityState pass through transparently
  activeFlag = false;
  assert.equal(mockDoc.hidden, true);
  assert.equal(mockDoc.visibilityState, 'hidden');

  // --- Mechanism 3: Bilingual PHRASE_RE + PHRASE_TTL_MS State Machine ---
  const gate = v6.createPhraseGateState(5000);
  assert.equal(gate.isArmed(1000), false);
  assert.equal(gate.observeText('Status: Waiting for your confirmation...', 1000), true);
  assert.equal(gate.isArmed(4500), true);
  assert.equal(gate.getSnapshot(4500).remainingMs, 1500);
  assert.equal(gate.isArmed(6001), false, 'Phrase gate must expire strictly after PHRASE_TTL_MS');

  // Generic "Allow" button with only app token and NO tool token requires armed phraseGate
  const unarmedGeneric = v6.evaluateConsentCardScope({
    cardText: 'Connected App: gemigravity MCP server request',
    buttonLabel: 'Allow',
    hasRejectSibling: true,
    phraseArmed: false,
  });
  assert.equal(unarmedGeneric.allow, false);
  assert.equal(unarmedGeneric.reason, 'GENERIC_BUTTON_REQUIRES_PHRASE_OR_TOOL');

  const armedGeneric = v6.evaluateConsentCardScope({
    cardText: 'Connected App: gemigravity MCP server request',
    buttonLabel: 'Allow',
    hasRejectSibling: true,
    phraseArmed: true,
    lastMatchedPhrase: 'Waiting for your confirmation',
  });
  assert.equal(armedGeneric.allow, true);
  assert.equal(armedGeneric.reason, 'APPROVED_HARNESS_MCP');

  // --- Mechanism 4: Cross-Tab GM_addValueChangeListener Pause/Resume Sync ---
  const gmCallbacks = new Map();
  const removedIds = [];
  let nextGmId = 10;
  const syncEvents = [];

  const syncCtrl = v6.createCrossTabSyncController({
    gmAddListener: (key, cb) => {
      const id = ++nextGmId;
      gmCallbacks.set(key, { id, cb });
      return id;
    },
    gmRemoveListener: (id) => removedIds.push(id),
    winTarget: null,
    onRemoteChange: (key, newVal, _oldVal, channel) => {
      syncEvents.push({ key, newVal, channel });
    },
  });

  assert.equal(syncCtrl.listenerCount, 6);
  // Local write (remote=false) is ignored to prevent echo loop
  gmCallbacks.get('harness_mcp_v6_paused').cb('harness_mcp_v6_paused', false, true, false);
  assert.equal(syncEvents.length, 0);

  // Remote tab Alt+Shift+A toggle (remote=true) syncs immediately
  gmCallbacks.get('harness_mcp_v6_paused').cb('harness_mcp_v6_paused', false, true, true);
  assert.equal(syncEvents.length, 1);
  assert.deepEqual(syncEvents[0], {
    key: 'harness_mcp_v6_paused',
    newVal: true,
    channel: 'GM_addValueChangeListener',
  });

  syncCtrl.dispose();
  assert.equal(removedIds.length, 6);
});

test('v0.5 Gate 2g: Userscript v6.3 structural DOM control locator clicks by control position (language-independent) while preserving Zero-Trust scope lock', async () => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  await import(pathToFileURL(userscriptPath).href);
  const v6 = globalThis.__geminiMcpAutoAllowV6Core;

  function makeText(val, parent) {
    return { nodeType: 3, nodeValue: val, parentElement: parent, getRootNode: () => parent.getRootNode() };
  }
  function makeElem(tag, attrs = {}, parent = null, rootObj = null, rect = null) {
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className: attrs.class || '',
      parentElement: parent,
      childNodes: [],
      shadowRoot: null,
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      hasAttribute: (k) => k in attrs,
      matches: (sel) => {
        if (attrs._matchSelectors) {
          return attrs._matchSelectors.some((s) => sel.includes(s));
        }
        return false;
      },
      closest: (sel) => {
        let cur = el;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      getBoundingClientRect: () => rect || { top: 0, left: 0, width: 825, height: 60 },
      getRootNode: () => rootObj || el,
    };
    return el;
  }

  // 1) 3-button Task Permissions card (exact live Gemini DOM shape, rendered in Japanese — ZERO Chinese/English button text!)
  const docRoot = { nodeType: 9, childNodes: [] };
  const respContainer = makeElem('DIV', { _matchSelectors: ['model-response-message-content'] }, null, docRoot);
  docRoot.childNodes.push(respContainer);
  const card = makeElem('DIV', {}, respContainer, docRoot);
  respContainer.childNodes.push(card);
  card.childNodes.push(makeText('Gemigravity Streamable Mcp Hub', card));
  const expandBtn = makeElem('BUTTON', { 'aria-expanded': 'false' }, card, docRoot, { top: 820, left: 0, width: 600, height: 40 });
  expandBtn.childNodes.push(makeText('Gemini に ctx execute の使用を許可しますか？', expandBtn));
  const helpLink = makeElem('A', { href: 'https://support.google.com/gemini?p=lm_task_permissions' }, card, docRoot);
  helpLink.childNodes.push(makeText('権限を表示', helpLink));

  const w0 = makeElem('DIV', {}, card, docRoot);
  const btnDeny = makeElem('BUTTON', { class: 'mdc-button mat-mdc-button-base mat-tonal-button' }, w0, docRoot, { top: 933, left: 0, width: 825, height: 60 });
  btnDeny.childNodes.push(makeText('許可しない', btnDeny));
  w0.childNodes.push(btnDeny);

  const w1 = makeElem('DIV', {}, card, docRoot);
  const btnOnce = makeElem('BUTTON', { class: 'mdc-button mat-mdc-button-base mat-tonal-button' }, w1, docRoot, { top: 1003, left: 0, width: 825, height: 60 });
  btnOnce.childNodes.push(makeText('今回のみ許可', btnOnce));
  w1.childNodes.push(btnOnce);

  const w2 = makeElem('DIV', {}, card, docRoot);
  const btnAlways = makeElem('BUTTON', { class: 'mdc-button mat-mdc-button-base mat-tonal-button' }, w2, docRoot, { top: 1073, left: 0, width: 825, height: 60 });
  btnAlways.childNodes.push(makeText('常に許可', btnAlways));
  w2.childNodes.push(btnAlways);

  card.childNodes.push(expandBtn, helpLink, w0, w1, w2);

  // Pass buttons intentionally shuffled to prove visual/document-order sorting defaults to ① (`always_allow`) and supports ② (`allow_once`)
  const allBtns = [btnAlways, expandBtn, btnDeny, btnOnce];
  const cardsDefault = v6.findStructuralConsentCards(docRoot, allBtns);
  assert.equal(cardsDefault.length, 1);
  assert.equal(cardsDefault[0].structuralAnchor, 'lm_task_permissions');
  assert.equal(cardsDefault[0].btn, btnAlways, 'Default must pick slot #2 (Always Allow) purely by control order');
  assert.equal(cardsDefault[0].selectedSlot, 'always_allow');

  const cardsOnce = v6.findStructuralConsentCards(docRoot, allBtns, { preferAlwaysAllow: false });
  assert.equal(cardsOnce[0].btn, btnOnce, 'preferAlwaysAllow=false must pick slot #1 (Allow Once) purely by control order');
  assert.equal(cardsOnce[0].selectedSlot, 'allow_once');

  // Evaluate scope on unknown-language button label: approved structurally WITHOUT needing Japanese regex!
  const jpVerdict = v6.evaluateConsentCardScope({
    cardText: cardsOnce[0].cardText,
    buttonLabel: '今回のみ許可',
    hasRejectSibling: true,
    structuralVerified: true,
    structuralAnchor: 'lm_task_permissions',
    selectedSlot: 'allow_once',
    actionButtonCount: 3,
    phraseArmed: false,
  });
  assert.equal(jpVerdict.allow, true);
  assert.equal(jpVerdict.reason, 'APPROVED_HARNESS_MCP_STRUCTURAL');
  assert.equal(jpVerdict.matchedApp, 'gemigravity');
  assert.equal(jpVerdict.matchedTool, 'ctx_execute');

  // 2) Hard Denylist STILL vetoes Gmail/Drive even on structurally verified lm_task_permissions cards!
  const gmailStructural = v6.evaluateConsentCardScope({
    cardText: 'Google Gmail 権限を表示 許可しない 今回のみ許可 常に許可',
    buttonLabel: '今回のみ許可',
    hasRejectSibling: true,
    structuralVerified: true,
    structuralAnchor: 'lm_task_permissions',
    selectedSlot: 'allow_once',
    actionButtonCount: 3,
  });
  assert.equal(gmailStructural.allow, false);
  assert.equal(gmailStructural.reason, 'BLOCKED_BY_DENYLIST');
  assert.equal(gmailStructural.blockedBy, 'google_gmail');

  // 3) Unscoped 3rd-party app STILL skipped in strict harness_only mode
  const thirdPartyStructural = v6.evaluateConsentCardScope(
    {
      cardText: 'Random External App 権限を表示 許可しない 今回のみ許可 常に許可',
      buttonLabel: '今回のみ許可',
      hasRejectSibling: true,
      structuralVerified: true,
      structuralAnchor: 'lm_task_permissions',
      selectedSlot: 'allow_once',
      actionButtonCount: 3,
    },
    { scopeMode: 'harness_only' }
  );
  assert.equal(thirdPartyStructural.allow, false);
  assert.equal(thirdPartyStructural.reason, 'SKIPPED_UNSCOPED_APP');

  // 4) Defensive order guard refuses to click if selected button explicitly carries a Reject label!
  const safetyAbort = v6.evaluateConsentCardScope({
    cardText: 'Gemigravity Streamable Mcp Hub ctx execute',
    buttonLabel: '不允许',
    hasRejectSibling: true,
    structuralVerified: true,
    structuralAnchor: 'lm_task_permissions',
    selectedSlot: 'allow_once',
    actionButtonCount: 3,
  });
  assert.equal(safetyAbort.allow, false);
  assert.equal(safetyAbort.reason, 'STRUCTURAL_ORDER_SAFETY_ABORT');
});

test('v0.5 Gate 2h: Userscript v6.3.2 Stuck-Consent-Draft recovery submits self-attributed stuck "允许" while never touching human drafts', async () => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  await import(pathToFileURL(userscriptPath).href);
  const v6 = globalThis.__geminiMcpAutoAllowV6Core;
  assert.equal(typeof v6.createStuckConsentSubmitGuard, 'function');

  // 1) No prior auto-click -> NEVER touches `"允许"` even if manually typed by the user
  const g1 = v6.createStuckConsentSubmitGuard({ minDelayMs: 1400, windowMs: 12000, retryCooldownMs: 1800, maxAttempts: 2 });
  assert.deepEqual(
    g1.evaluate({ composerText: '允许', isGenerating: false, hasSendButton: true, now: 5000 }),
    { action: 'none', reason: 'NO_PENDING_RECEIPT' }
  );

  // 2) After auto-click on `"允许"`, waits until minDelayMs, then submits stuck draft via send_button
  g1.recordAutoClick({ buttonLabel: '允许', matchedApp: 'gemigravity', matchedTool: 'ctx_execute', now: 10000 });
  assert.equal(
    g1.evaluate({ composerText: '允许', isGenerating: false, hasSendButton: true, now: 10800 }).action,
    'wait',
    'Must give Gemini Phase-2 auto-submit minDelayMs before intervening'
  );
  assert.equal(
    g1.evaluate({ composerText: '允许', isGenerating: true, hasSendButton: true, now: 12000 }).reason,
    'GENERATION_IN_PROGRESS',
    'Must NOT click Send while Gemini is generating'
  );
  const sub1 = g1.evaluate({ composerText: '允许', isGenerating: false, hasSendButton: true, now: 12000 });
  assert.equal(sub1.action, 'submit');
  assert.equal(sub1.method, 'send_button');
  assert.equal(sub1.attempt, 1);

  // Retry cooldown prevents rapid double-click
  assert.equal(
    g1.evaluate({ composerText: '允许', isGenerating: false, hasSendButton: true, now: 12500 }).reason,
    'RETRY_COOLDOWN'
  );
  // Second attempt falls back to enter_key when send button unavailable, third attempt exhausts & clears
  const sub2 = g1.evaluate({ composerText: '允许', isGenerating: false, hasSendButton: false, now: 14000 });
  assert.equal(sub2.action, 'submit');
  assert.equal(sub2.method, 'enter_key');
  assert.equal(sub2.attempt, 2);

  const exh = g1.evaluate({ composerText: '允许', isGenerating: false, hasSendButton: true, now: 16000 });
  assert.equal(exh.action, 'exhausted');
  assert.equal(g1.getPending(), null, 'Must clear receipt after max attempts to prevent infinite loop');

  // 3) Natural submit (composer empty after minDelayMs) clears cleanly with zero extra clicks
  const g2 = v6.createStuckConsentSubmitGuard();
  g2.recordAutoClick({ buttonLabel: '始终允许', now: 20000 });
  const cleared = g2.evaluate({ composerText: '   ', isGenerating: false, hasSendButton: false, now: 21500 });
  assert.equal(cleared.action, 'clear');
  assert.equal(cleared.reason, 'COMPOSER_EMPTY_SUBMITTED');
  assert.equal(g2.getPending(), null);

  // 4) Human-edited draft (`"允许我补充一下需求"`) immediately clears receipt and is NEVER submitted
  const g3 = v6.createStuckConsentSubmitGuard();
  g3.recordAutoClick({ buttonLabel: '允许', now: 30000 });
  const humanDraft = g3.evaluate({ composerText: '允许我补充一下需求', isGenerating: false, hasSendButton: true, now: 32000 });
  assert.equal(humanDraft.action, 'clear');
  assert.equal(humanDraft.reason, 'NON_CONSENT_COMPOSER_TEXT');
  assert.equal(g3.getPending(), null);

  // 5) Language-independent clicked label match (e.g. Japanese `"常に許可"`) works without regex hardcoding
  const g4 = v6.createStuckConsentSubmitGuard();
  g4.recordAutoClick({ buttonLabel: '常に許可', now: 40000 });
  const jpSub = g4.evaluate({ composerText: '常に許可', isGenerating: false, hasSendButton: true, now: 42000 });
  assert.equal(jpSub.action, 'submit');
  assert.equal(jpSub.matchedText, '常に許可');

  // 6) Window expiry clears stale receipt
  const g5 = v6.createStuckConsentSubmitGuard({ windowMs: 5000 });
  g5.recordAutoClick({ buttonLabel: '允许', now: 50000 });
  const exp = g5.evaluate({ composerText: '允许', isGenerating: false, hasSendButton: true, now: 56000 });
  assert.equal(exp.action, 'clear');
  assert.equal(exp.reason, 'WINDOW_EXPIRED');
});

test('Wave1 W1-1 Gate 2i: Issue #23 11520B alignment, hysteresis zone, classifyExecOutput 2D classifier, dynamic Python timeoutMs (I-02), and write-after-read cache invalidation (I-04)', async (t) => {
  // 1) I-01: Cross-layer contract alignment with lean-fs-mcp.mjs via SSOT harness-policy.mjs (10240B + 1120B AST skeleton tail <= 11520B)
  const { OUTPUT_CAPS } = await import('./harness-policy.mjs');
  const leanFsSrc = fs.readFileSync(path.join(__DIR, 'lean-fs-mcp.mjs'), 'utf8');
  assert.ok(
    leanFsSrc.includes('OUTPUT_CAPS.leanFsReadBytesMax') && leanFsSrc.includes('OUTPUT_CAPS.astSkeletonBudgetBytes'),
    'lean-fs-mcp.mjs must bind MAX_READ_BYTES and inline AST skeleton tail to OUTPUT_CAPS SSOT'
  );
  const leanMaxReadBytes = Number(OUTPUT_CAPS.leanFsReadBytesMax);
  assert.ok(
    V05_DEFAULT_GENERAL_CAP_BYTES >= leanMaxReadBytes + OUTPUT_CAPS.astSkeletonBudgetBytes,
    `Shim general cap (${V05_DEFAULT_GENERAL_CAP_BYTES}) must be >= MAX_READ_BYTES (${leanMaxReadBytes}) + ${OUTPUT_CAPS.astSkeletonBudgetBytes}B AST tail`
  );
  assert.equal(V05_DEFAULT_EXEC_CAP_BYTES, OUTPUT_CAPS.shimExecDefaultCapBytes);
  assert.equal(V05_STRUCTURED_EXEC_CAP_BYTES, OUTPUT_CAPS.shimExecStructuredCapBytes);

  // 2) Unit verification of classifyExecOutput 2D entropy & density classifier
  const structuredRows = ['# Architecture Audit Summary', '| ID | Module | Invariant | Status |', '|---|---|---|---|'];
  for (let i = 1; i <= 115; i++) {
    structuredRows.push(`| M-${String(i).padStart(2, '0')} | packages/runtime_${i}/adapter_handler_${i * 3}.ts | invariant_contract_bound_${i}_verified_cleanly_zero_drift | PASS |`);
  }
  const structuredText = structuredRows.join('\n');
  const structuredBytes = Buffer.byteLength(structuredText, 'utf8');
  assert.ok(structuredBytes > 12500 && structuredBytes < 16000, `Expected ~14KB table, got ${structuredBytes}B`);
  const clsClean = classifyExecOutput(structuredText);
  assert.equal(clsClean.tier, 'structured');
  assert.equal(clsClean.effectiveCap, 16384);

  // Hard noise vetoes: >140 lines, >320B line, log prefix repeat >=0.45, progress CR, >=8 stack frames
  const logFlood = Array.from({ length: 60 }, (_, i) => `2026-12-21T07:35:00Z INFO [worker-pool] processed item=${i} ok`).join('\n');
  assert.equal(classifyExecOutput(logFlood).tier, 'noise');
  assert.equal(classifyExecOutput(logFlood).reason, 'LOG_PREFIX_REPEAT');

  const minifiedLine = '# Title\n' + 'x'.repeat(340) + '\n1. item';
  assert.equal(classifyExecOutput(minifiedLine).tier, 'noise');
  assert.equal(classifyExecOutput(minifiedLine).reason, 'MAX_LINE_BYTES_EXCEEDED');

  const crNoise = Array.from({ length: 20 }, (_, i) => `Downloading ${i * 5}%\rDone ${i}`).join('\n');
  assert.equal(classifyExecOutput(crNoise).tier, 'noise');
  assert.equal(classifyExecOutput(crNoise).reason, 'PROGRESS_CR_NOISE');

  const stackFlood = [
    '# Summary',
    'Traceback (most recent call last):',
    '  File "a.py", line 1, in f1',
    '    f2()',
    '  File "b.py", line 2, in f2',
    '    f3()',
    '  File "c.py", line 3, in f3',
    '    f4()',
    '  File "d.py", line 4, in f4',
    '    boom()',
  ].join('\n');
  assert.equal(classifyExecOutput(stackFlood).tier, 'noise');
  assert.equal(classifyExecOutput(stackFlood).reason, 'STACK_TRACE_FLOOD');

  // 3) Unit verification of resolveGatewayExecCeilingMs & computePythonSoftTimeoutSec (I-02 + Commit 5 gateway clamp)
  assert.equal(resolveGatewayExecCeilingMs('edge3006-ctx'), 105000);
  assert.equal(resolveGatewayExecCeilingMs('slot1-ctx'), 85000);
  assert.equal(resolveGatewayExecCeilingMs('mcp'), null);
  assert.equal(resolveGatewayExecCeilingMs(''), null);
  assert.equal(computePythonSoftTimeoutSec({}), null);
  assert.equal(computePythonSoftTimeoutSec({ timeoutMs: 90000 }), 85);
  assert.equal(computePythonSoftTimeoutSec({ timeoutMs: 180000 }), 175);
  assert.equal(computePythonSoftTimeoutSec({ timeoutMs: 600000 }), 540);
  assert.equal(computePythonSoftTimeoutSec({ timeoutMs: 3000 }), 5);
  assert.equal(computePythonSoftTimeoutSec({ timeoutMs: 240000 }, 'edge3006-ctx'), 100);
  assert.equal(computePythonSoftTimeoutSec({ timeoutMs: 240000 }, 'slot1-ctx'), 80);
  assert.equal(computePythonSoftTimeoutSec({ timeoutMs: 240000 }, ''), 235);
  assert.equal(computePythonSoftTimeoutSec({ timeoutMs: 999000 }, ''), 540);

  // 4) End-to-end stdio verification: hysteresis pass-through, structured exec pass-through, I-02 python timeoutMs, I-04 write-after-read cache invalidation
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-w1-gate2i-'));
  const spillDir = path.join(tmpDir, 'spills');
  const telPath = path.join(tmpDir, 'tel.jsonl');
  const childScript = path.join(tmpDir, 'w1-child.mjs');
  const targetDoc = path.join(tmpDir, 'notes.md');
  fs.writeFileSync(targetDoc, 'VERSION_1_BEFORE_EDIT', 'utf8');

  fs.writeFileSync(
    childScript,
    [
      "import fs from 'node:fs';",
      "import readline from 'node:readline';",
      "import { spawnSync } from 'node:child_process';",
      "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });",
      "rl.on('line', (line) => {",
      "  if (!line.trim()) return;",
      "  const msg = JSON.parse(line);",
      "  if (msg.method !== 'tools/call') {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');",
      "    return;",
      "  }",
      "  const { name, arguments: args = {} } = msg.params || {};",
      "  if (name === 'read_lines') {",
      "    if (args.mode === 'hysteresis_12k') {",
      "      const txt = Array.from({ length: 120 }, (_, i) => `${i + 1}: ` + 'A'.repeat(100)).join('\\n');",
      "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: txt }] } }) + '\\n');",
      "      return;",
      "    }",
      "    const disk = fs.readFileSync(args.path, 'utf8');",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: disk }] } }) + '\\n');",
      "    return;",
      "  }",
      "  if (name === 'edit_file') {",
      "    fs.writeFileSync(args.path, args.newContent, 'utf8');",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'EDITED_OK' }] } }) + '\\n');",
      "    return;",
      "  }",
      "  if (name === 'ctx_execute') {",
      "    if (String(args.code || '').includes('ECHO_SANITIZED_ARGS')) {",
      "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ timeoutMs: args.timeoutMs ?? null, code: args.code }) }] } }) + '\\n');",
      "      return;",
      "    }",
      "    if (args.code === 'EMIT_STRUCTURED_11K') {",
      "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: args.payload }] } }) + '\\n');",
      "      return;",
      "    }",
      "    if (args.language === 'python') {",
      "      const r = spawnSync('python', ['-c', args.code], { encoding: 'utf8', env: { ...process.env, HARNESS_PYTHON_SOFT_TIMEOUT_SEC: '0.8' } });",
      "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ status: r.status, stdout: r.stdout }) }] } }) + '\\n');",
      "      return;",
      "    }",
      "  }",
      "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'OK' }] } }) + '\\n');",
      "});",
    ].join('\n'),
    'utf8'
  );

  const client = spawnShimClient({
    childScript,
    workspaceRoot: tmpDir,
    spillDir,
    telemetryPath: telPath,
    extraArgs: ['--dedup-ms', '5000'],
  });
  t.after(() => {
    client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Hysteresis zone check: ~12.5KB read_lines (>11520B but <= 11520+2304=13824B) passes through with 0 spill
  const hysResp = await client.callTool('read_lines', { path: targetDoc, mode: 'hysteresis_12k' });
  const hysText = hysResp.result.content[0].text;
  assert.ok(!hysText.includes('[HARNESS_OUTPUT_SPILLED]'), '12.5KB output inside hysteresis margin must not spill');
  assert.ok(Buffer.byteLength(hysText, 'utf8') > 12000);

  // Clean structured ~11.8KB ctx_execute table passes through intact (0 spill)
  const structResp = await client.callTool('ctx_execute', {
    language: 'shell',
    code: 'EMIT_STRUCTURED_11K',
    payload: structuredText,
  });
  const structOut = structResp.result.content[0].text;
  assert.ok(!structOut.includes('[HARNESS_OUTPUT_SPILLED]'), '11.8KB structured summary must pass through intact');
  assert.equal(structOut, structuredText);

  // I-04: read_lines -> edit_file -> read_lines within 5000ms dedup window must reflect fresh edit immediately
  const rBefore = await client.callTool('read_lines', { path: targetDoc });
  assert.equal(rBefore.result.content[0].text, 'VERSION_1_BEFORE_EDIT');
  await client.callTool('edit_file', { path: targetDoc, newContent: 'VERSION_2_AFTER_EDIT' });
  const rAfter = await client.callTool('read_lines', { path: targetDoc });
  assert.equal(rAfter.result.content[0].text, 'VERSION_2_AFTER_EDIT', 'recentCache must be invalidated on edit_file');

  // I-02: Python soft timeout honors explicit args.timeoutMs (90000ms -> 85s overrides env 0.8s so 1.2s script finishes with exit 0)
  const pyLong = await client.callTool('ctx_execute', {
    language: 'python',
    timeoutMs: 90000,
    code: 'import time; time.sleep(1.2); print("LONG_RUN_COMPLETED_OK")',
  });
  const pyParsed = JSON.parse(pyLong.result.content[0].text);
  assert.equal(pyParsed.status, 0, 'Explicit timeoutMs=90000 must override 0.8s env soft timeout');
  assert.ok(pyParsed.stdout.includes('LONG_RUN_COMPLETED_OK'));

  // Commit 5: End-to-end edge3006-ctx upstream gateway timeoutMs clamp (shell default 105000ms, shell 240000->105000ms, python 240000->105000ms & 100s soft timer)
  const edgeClient = spawnShimClient({
    childScript,
    workspaceRoot: tmpDir,
    spillDir,
    telemetryPath: telPath,
    extraArgs: ['--server-name', 'edge3006-ctx', '--dedup-ms', '5000'],
  });
  t.after(() => edgeClient.close());

  const shOmitted = await edgeClient.callTool('ctx_execute', { language: 'shell', code: 'ECHO_SANITIZED_ARGS_1' });
  assert.equal(JSON.parse(shOmitted.result.content[0].text).timeoutMs, 105000);

  const shOver = await edgeClient.callTool('ctx_execute', { language: 'shell', timeoutMs: 240000, code: 'ECHO_SANITIZED_ARGS_2' });
  assert.equal(JSON.parse(shOver.result.content[0].text).timeoutMs, 105000);

  const pyOver = await edgeClient.callTool('ctx_execute', { language: 'python', timeoutMs: 240000, code: 'print("ECHO_SANITIZED_ARGS_3")' });
  const pyOverObj = JSON.parse(pyOver.result.content[0].text);
  assert.equal(pyOverObj.timeoutMs, 105000);
  assert.ok(pyOverObj.code.includes('float(100)'));
});

test('Wave1 W1-5 Gate 2j: watch-peer-mission protocol fingerprint guard (I-16), zero legacy repo paths (I-18), and root codegraph.json exclusions (I-20)', async () => {
  const { DEFAULT_GROUP_PATH, REPO_ROOT, isAutoRescuableStuckComposer } = await import(
    pathToFileURL(path.join(__DIR, 'watch-peer-mission.mjs')).href
  );

  // I-18: DEFAULT_GROUP_PATH dynamically resolves inside monorepo .runtime/blackboard/mission-group.json
  assert.equal(path.resolve(REPO_ROOT), path.resolve(__DIR, '..'));
  assert.equal(
    path.resolve(DEFAULT_GROUP_PATH),
    path.resolve(__DIR, '..', '.runtime', 'blackboard', 'mission-group.json')
  );
  assert.ok(!DEFAULT_GROUP_PATH.includes('_harness'));

  // I-16: Human plain draft >20 chars & idle >=22s MUST NEVER be auto-submitted
  assert.equal(
    isAutoRescuableStuckComposer({
      state: 'idle',
      composerDraftLen: 48,
      composerHasResult: false,
      composerHasPeerMsg: false,
      composerDraftPreview: '我正在思考下一波架构设计，请不要自动发送这段草稿',
      watchdog: { idleMs: 35000 },
    }),
    false,
    'Human plain-text draft must NEVER trigger stuckComposer auto-rescue'
  );

  // Machine <function_result> and [PEER_MSG envelopes ARE rescued when idle >=22s
  assert.equal(
    isAutoRescuableStuckComposer({
      state: 'idle',
      composerDraftLen: 96,
      composerHasResult: false,
      composerDraftPreview: '<function_result call_id="1">OK</function_result>',
      watchdog: { idleMs: 24000 },
    }),
    true
  );
  assert.equal(
    isAutoRescuableStuckComposer({
      state: 'idle',
      composerDraftLen: 84,
      composerDraftPreview: '[PEER_MSG from=gemini to=build hop=2] Ready for verification',
      watchdog: { idleMs: 24000 },
    }),
    true
  );
  assert.equal(
    isAutoRescuableStuckComposer({
      state: 'idle',
      composerDraftLen: 84,
      composerHeldByUserEdit: true,
      composerDraftPreview: '<function_result call_id="1">OK</function_result>',
      watchdog: { idleMs: 24000 },
    }),
    false,
    'Active user keyboard edit hold must block auto-rescue'
  );

  // I-18: Verify zero legacy _harness / antigravity-web-supervisor paths in migrated files
  const migratedFiles = [
    path.join(REPO_ROOT, 'local-runtime', 'watch-peer-mission.mjs'),
    path.join(REPO_ROOT, 'supervisor', 'scripts', 'stop_sandbox_after_turn.ps1'),
    path.join(REPO_ROOT, 'skills', 'gemigravity-harness', 'SKILL.md'),
    path.join(REPO_ROOT, 'local-runtime', 'agy-powertools-mods-harness-dispatch', 'test-adapter.mjs'),
    path.join(REPO_ROOT, 'local-runtime', 'ecosystem', 'GOOGLE_ECOSYSTEM_ROUTING.md'),
  ];
  for (const fp of migratedFiles) {
    const content = fs.readFileSync(fp, 'utf8');
    assert.doesNotMatch(content, /Agent-Studio[\\/](?:_harness|antigravity-web-supervisor)/i, `Legacy path left in ${fp}`);
  }

  // I-20: Root codegraph.json excludes .runtime/**, logs/**, **/__pycache__/**
  const cg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'codegraph.json'), 'utf8'));
  for (const reqPattern of ['.runtime/**', 'logs/**', '**/__pycache__/**']) {
    assert.ok(Array.isArray(cg.exclude) && cg.exclude.includes(reqPattern), `codegraph.json missing ${reqPattern}`);
  }
});

test('v0.5 Gate 2j: Userscript v6.3.3 2-button (no Always-Allow) ctx_execute card with >3.3KB payload, deeply wrapped buttons & denylist-keyword code', async () => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  const scriptSrc = fs.readFileSync(userscriptPath, 'utf8');
  assert.match(scriptSrc, /@version\s+6\.4\.4\b/);

  await import(pathToFileURL(userscriptPath).href);
  const v6 = globalThis.__geminiMcpAutoAllowV6Core;
  assert.equal(v6.SCRIPT_VERSION, '6.4.4');
  assert.equal(typeof v6.isPageOrTurnShell, 'function');
  assert.equal(typeof v6.extractCardHeaderForDenylist, 'function');

  // Helper to build minimal mock DOM nodes supporting closest/matches/querySelectorAll/compareDocumentPosition
  function mkEl(tag, opts = {}) {
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      className: opts.className || '',
      attrs: opts.attrs || {},
      childNodes: [],
      parentElement: null,
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
      },
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k);
      },
      matches(sel) {
        return sel.split(',').some((raw) => {
          const s = raw.trim();
          if (s === '[id^="model-response-message-content"]') {
            return String(this.id || '').startsWith('model-response-message-content');
          }
          if (s.toUpperCase() === this.tagName) return true;
          return false;
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const tags = sel.split(',').map((s) => s.trim().toUpperCase());
        const walk = (n) => {
          for (const ch of n.childNodes || []) {
            if (ch.nodeType === 1) {
              if (tags.includes(ch.tagName)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(this);
        return out;
      },
      getBoundingClientRect() {
        return opts.rect || { top: 0, left: 0, width: 824, height: 61 };
      },
    };
    return el;
  }
  function append(parent, child) {
    child.parentElement = parent;
    parent.childNodes.push(child);
    return child;
  }
  function mkText(parent, value) {
    const t = { nodeType: 3, nodeValue: value, parentElement: parent };
    parent.childNodes.push(t);
    return t;
  }

  // 1:1 reproduction of live Gemini Web 2-button ctx_execute card (pick-1797871135359-1):
  // - NO lm_task_permissions link, NO "始终允许" button (only 拒绝 / 允许)
  // - Each button wrapped 3 layers deep (sibling_idx = 0)
  // - Full-width non-Material accordion header button ("Tool: ctx execute")
  // - >5KB Python code: payload mentioning payment / youtube / google drive / 支付 / 删除对话
  const body = mkEl('body');
  const turn1 = append(body, mkEl('model-response'));
  const msgContent = append(turn1, mkEl('div', { id: 'model-response-message-contentr_abc123' }));
  const card = append(msgContent, mkEl('div', { className: 'mcp-consent-card' }));
  mkText(card, 'Gemigravity Streamable Mcp Hub Let Gemini use "ctx execute" from Gemigravity Streamable Mcp Hub ');

  const accordionBtn = append(card, mkEl('button', { className: 'accordion-header', rect: { top: 100, left: 20, width: 820, height: 48 } }));
  const longPyScript =
    'import os, subprocess, time, concurrent.futures\n' +
    '# Audit notes referencing payment, youtube, google drive, 支付, 删除对话\n' +
    'audit_dir = r"D:\\Agent-Studio\\Web-MCP-Gemini-GoogleAIbuild\\Gemini\\arch-audit-2026-12-22"\n' +
    'payload = "' + 'x'.repeat(5200) + '"\n';
  mkText(accordionBtn, `Tool: ctx execute • language: python • timeoutMs: 480000 • code: ${longPyScript}`);

  const btnGroup = append(card, mkEl('div', { className: 'action-group' }));
  const w1a = append(btnGroup, mkEl('div', { className: 'row' }));
  const w1b = append(w1a, mkEl('div', { className: 'btn-wrap' }));
  const w1c = append(w1b, mkEl('span', { className: 'btn-inner' }));
  const denyBtn = append(w1c, mkEl('button', { className: 'mdc-button mat-mdc-button-base mat-tonal-button', rect: { top: 880, left: 20, width: 824, height: 61 } }));
  mkText(denyBtn, '拒绝');

  const w2a = append(btnGroup, mkEl('div', { className: 'row' }));
  const w2b = append(w2a, mkEl('div', { className: 'btn-wrap' }));
  const w2c = append(w2b, mkEl('span', { className: 'btn-inner' }));
  const allowBtn = append(w2c, mkEl('button', { className: 'mdc-button mat-mdc-button-base mat-tonal-button', rect: { top: 956, left: 20, width: 824, height: 61 } }));
  mkText(allowBtn, '允许');

  // Verify Anchor B finds the 2-button card even with preferAlwaysAllow=true, 3-deep wrappers, accordion btn & >5KB code:
  const foundCards = v6.findStructuralConsentCards(body, [accordionBtn, denyBtn, allowBtn], {
    preferAlwaysAllow: true,
  });
  assert.equal(foundCards.length, 1, 'Must locate 2-button ctx_execute card despite >5KB payload & 3-deep wrappers');
  assert.equal(foundCards[0].btn, allowBtn, 'Must select 允许 (index 1) on 2-button card');
  assert.equal(foundCards[0].selectedSlot, 'allow');
  assert.equal(foundCards[0].actionButtonCount, 2);

  // Verify scope gate approves this Harness card despite denylist keywords inside Python code: argument
  const verdict = v6.evaluateConsentCardScope({
    cardText: foundCards[0].cardText,
    buttonLabel: '允许',
    hasRejectSibling: true,
    structuralVerified: true,
    structuralAnchor: foundCards[0].structuralAnchor,
    selectedSlot: foundCards[0].selectedSlot,
    actionButtonCount: foundCards[0].actionButtonCount,
    phraseArmed: true,
    isInsideExtensionDom: false,
    isInsideComposerOrHistory: false,
  });
  assert.equal(verdict.allow, true, `Expected allow=true, got ${verdict.reason} (${verdict.blockedBy})`);
  assert.equal(verdict.reason, 'APPROVED_HARNESS_MCP_STRUCTURAL');
  assert.equal(verdict.matchedApp, 'gemigravity');
  assert.equal(verdict.matchedTool, 'ctx_execute');

  // Security invariant: Gmail / Payment / Drive in card HEADER (even with code: or Gemigravity) MUST still be hard-vetoed
  const spoofedGmail = v6.evaluateConsentCardScope({
    cardText: 'Gemigravity Gmail Connector Let Gemini send an email via Gmail Tool: send_mail • code: print("hi")',
    buttonLabel: '允许',
    hasRejectSibling: true,
    structuralVerified: true,
    selectedSlot: 'allow',
    actionButtonCount: 2,
    phraseArmed: true,
  });
  assert.equal(spoofedGmail.allow, false);
  assert.equal(spoofedGmail.reason, 'BLOCKED_BY_DENYLIST');
  assert.equal(spoofedGmail.blockedBy, 'google_gmail');

  // Structural shell boundary: multi-turn container is recognized as a page/turn shell
  const turn2 = append(body, mkEl('model-response'));
  assert.equal(v6.isPageOrTurnShell(body), true);
  assert.equal(v6.isPageOrTurnShell(card), false);
  const multiTurnWrap = mkEl('div');
  append(multiTurnWrap, mkEl('model-response'));
  append(multiTurnWrap, mkEl('model-response'));
  assert.equal(v6.isPageOrTurnShell(multiTurnWrap), true);
});

test('v0.5 Gate 2k: Userscript v6.4.0 Universal Structural Locator + Denylist-Only Default approves Gemini Notebook & arbitrary non-Material MCP apps without enumeration while hard-blocking Gmail/Drive/Pay', async () => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  await import(pathToFileURL(userscriptPath).href);
  const v6 = globalThis.__geminiMcpAutoAllowV6Core;
  assert.equal(v6.SCRIPT_VERSION, '6.4.4');

  function mkEl(tag, opts = {}) {
    return {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      className: opts.className || '',
      attrs: opts.attrs || {},
      childNodes: [],
      parentElement: null,
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
      },
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k);
      },
      matches(sel) {
        return sel.split(',').some((raw) => {
          const s = raw.trim();
          if (s === '[id^="model-response-message-content"]') {
            return String(this.id || '').startsWith('model-response-message-content');
          }
          return s.toUpperCase() === this.tagName;
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const tags = sel.split(',').map((s) => s.trim().toUpperCase());
        const walk = (n) => {
          for (const ch of n.childNodes || []) {
            if (ch.nodeType === 1) {
              if (tags.includes(ch.tagName)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(this);
        return out;
      },
      getBoundingClientRect() {
        return opts.rect || { top: 0, left: 0, width: 824, height: 60 };
      },
    };
  }
  function append(parent, child) {
    child.parentElement = parent;
    parent.childNodes.push(child);
    return child;
  }
  function mkText(parent, value) {
    const t = { nodeType: 3, nodeValue: value, parentElement: parent };
    parent.childNodes.push(t);
    return t;
  }

  // 1) Exact live capture pick-1797873693502-1: "Gemini Notebook" + "Let Gemini use \"list notebooks\" from Gemini Notebook" + [拒绝, 允许]
  const body = mkEl('body');
  const turn1 = append(body, mkEl('model-response'));
  const msg1 = append(turn1, mkEl('div', { id: 'model-response-message-contentr_nb1' }));
  const nbCard = append(msg1, mkEl('div', { className: 'consent-card' }));
  mkText(nbCard, 'Gemini Notebook Let Gemini use "list notebooks" from Gemini Notebook ');
  const nbRow1 = append(nbCard, mkEl('div'));
  const nbDeny = append(nbRow1, mkEl('button', { className: 'mdc-button mat-mdc-button-base mat-tonal-button', rect: { top: 880, left: 20, width: 824, height: 60 } }));
  mkText(nbDeny, '拒绝');
  const nbRow2 = append(nbCard, mkEl('div'));
  const nbAllow = append(nbRow2, mkEl('button', { className: 'mdc-button mat-mdc-button-base mat-tonal-button', rect: { top: 957, left: 20, width: 824, height: 60 } }));
  mkText(nbAllow, '允许');

  const nbFound = v6.findStructuralConsentCards(body, [nbDeny, nbAllow]);
  assert.equal(nbFound.length, 1);
  assert.equal(nbFound[0].btn, nbAllow);
  const nbVerdict = v6.evaluateConsentCardScope({
    cardText: nbFound[0].cardText,
    buttonLabel: '允许',
    hasRejectSibling: true,
    structuralVerified: true,
    structuralAnchor: nbFound[0].structuralAnchor,
    selectedSlot: nbFound[0].selectedSlot,
    actionButtonCount: 2,
    phraseArmed: true,
  });
  assert.equal(nbVerdict.allow, true, `Gemini Notebook must be approved by default without enumerating app name; got ${nbVerdict.reason}`);
  assert.equal(nbVerdict.reason, 'APPROVED_ALL_NON_BLOCKED_STRUCTURAL');

  // 2) Anchor C: Arbitrary future MCP app using plain non-Material <button> elements (zero mdc-button classes!)
  const body2 = mkEl('body');
  const turn2 = append(body2, mkEl('model-response'));
  const msg2 = append(turn2, mkEl('div', { id: 'model-response-message-contentr_future' }));
  const customCard = append(msg2, mkEl('div', { className: 'brand-new-widget' }));
  mkText(customCard, 'Acme Custom RAG Hub Let Gemini use "search_clauses" from Acme Custom RAG Hub ');
  const cBtn1 = append(customCard, mkEl('button', { className: 'plain-btn', rect: { top: 400, left: 20, width: 240, height: 44 } }));
  mkText(cBtn1, 'Deny');
  const cBtn2 = append(customCard, mkEl('button', { className: 'plain-btn primary', rect: { top: 454, left: 20, width: 240, height: 44 } }));
  mkText(cBtn2, 'Allow');

  const customFound = v6.findStructuralConsentCards(body2, [cBtn1, cBtn2]);
  assert.equal(customFound.length, 1, 'Anchor C must detect plain non-Material 2-button consent cards');
  assert.equal(customFound[0].structuralAnchor, 'response_action_group');
  assert.equal(customFound[0].btn, cBtn2);
  const customVerdict = v6.evaluateConsentCardScope({
    cardText: customFound[0].cardText,
    buttonLabel: 'Allow',
    hasRejectSibling: true,
    structuralVerified: true,
    structuralAnchor: customFound[0].structuralAnchor,
    selectedSlot: customFound[0].selectedSlot,
    actionButtonCount: 2,
  });
  assert.equal(customVerdict.allow, true);
  assert.equal(customVerdict.reason, 'APPROVED_ALL_NON_BLOCKED_STRUCTURAL');

  // 3) Safety: small feedback icon buttons inside model-response must NEVER match Anchor C
  const body3 = mkEl('body');
  const turn3 = append(body3, mkEl('model-response'));
  const msg3 = append(turn3, mkEl('div', { id: 'model-response-message-contentr_fb' }));
  mkText(msg3, 'Here is a normal model answer explaining architecture tradeoffs.');
  const fbBar = append(msg3, mkEl('div'));
  const thumbUp = append(fbBar, mkEl('button', { className: 'icon-btn', rect: { top: 300, left: 10, width: 32, height: 32 } }));
  mkText(thumbUp, 'Good');
  const thumbDown = append(fbBar, mkEl('button', { className: 'icon-btn', rect: { top: 300, left: 48, width: 32, height: 32 } }));
  mkText(thumbDown, 'Bad');
  assert.equal(v6.findStructuralConsentCards(body3, [thumbUp, thumbDown]).length, 0);

  // 4) Hard Denylist STILL unconditionally blocks Gmail / Google Drive / Calendar / Payments even in default AllSafe mode
  for (const [label, text, blockId] of [
    ['Gmail', 'Gmail Let Gemini use "send email" from Gmail 拒绝 允许', 'google_gmail'],
    ['Drive', 'Google Drive Let Gemini use "delete drive files" from Google Drive 拒绝 允许', 'google_drive'],
    ['Calendar', 'Google Calendar Let Gemini use "create calendar event" from Google Calendar 拒绝 允许', 'google_calendar'],
    ['Payment', 'Checkout App Confirm payment and place order ($99) 拒绝 允许', 'payment_or_checkout'],
  ]) {
    const blocked = v6.evaluateConsentCardScope({
      cardText: text,
      buttonLabel: '允许',
      hasRejectSibling: true,
      structuralVerified: true,
      selectedSlot: 'allow',
      actionButtonCount: 2,
      phraseArmed: true,
    });
    assert.equal(blocked.allow, false, `Must STILL hard-block ${label} in default AllSafe mode`);
    assert.equal(blocked.reason, 'BLOCKED_BY_DENYLIST');
    assert.equal(blocked.blockedBy, blockId);
  }
});

test('Wave4 W4-3 Gate 2l: Userscript v6.4.0 createIdleDirtyGate enforces 0Hz idle DOM scan when static and immediate wake on mutation/phrase/stuck-draft', async () => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  await import(pathToFileURL(userscriptPath).href);
  const v6 = globalThis.__geminiMcpAutoAllowV6Core;
  assert.equal(typeof v6.createIdleDirtyGate, 'function');

  const gate = v6.createIdleDirtyGate();
  // Initial scan runs once (dirty starts true)
  assert.equal(gate.shouldRunScan({}), true);
  // Subsequent periodic ticks while page is static -> skipped (0Hz idle)
  assert.equal(gate.shouldRunScan({}), false);
  assert.equal(gate.shouldRunScan({}), false);
  assert.equal(gate.getStats().skippedIdleTicks, 2);

  // MutationObserver wakes immediately on next scan, then returns to 0Hz
  gate.markDirty();
  assert.equal(gate.shouldRunScan({}), true);
  assert.equal(gate.shouldRunScan({}), false);

  // Active phraseGate or pending stuck-consent draft or 2-tick stability keeps scan alive
  assert.equal(gate.shouldRunScan({ phraseArmed: true }), true);
  assert.equal(gate.shouldRunScan({ hasPendingStuckDraft: true }), true);
  gate.setPendingStabilityCount(1);
  assert.equal(gate.shouldRunScan({}), true);
  gate.setPendingStabilityCount(0);
  assert.equal(gate.shouldRunScan({}), false);
});

test('RedTeam Gate 2m: Userscript v6.4.1 blocks ordinary 2-button dialogs in default AllSafe mode (P0-1), blocks post-payload & Chinese Workspace denylist bypasses (P0-2), and wakes on disabled->enabled attribute mutations (P1-3)', async () => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  await import(pathToFileURL(userscriptPath).href);
  const v6 = globalThis.__geminiMcpAutoAllowV6Core;
  assert.equal(v6.SCRIPT_VERSION, '6.4.4');

  function mkEl(tag, opts = {}) {
    return {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      className: opts.className || '',
      attrs: { ...(opts.attrs || {}) },
      childNodes: [],
      parentElement: null,
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
      },
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k);
      },
      matches(sel) {
        return sel.split(',').some((raw) => {
          const s = raw.trim();
          if (s === '[id^="model-response-message-content"]') {
            return String(this.id || '').startsWith('model-response-message-content');
          }
          if (s === '[role="dialog"]') return this.attrs.role === 'dialog';
          if (s === '.cdk-overlay-pane') return String(this.className || '').includes('cdk-overlay-pane');
          if (s === '#harness-mcp-v6-badge') return this.id === 'harness-mcp-v6-badge';
          return s.toUpperCase() === this.tagName;
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const tags = sel.split(',').map((s) => s.trim().toUpperCase());
        const walk = (n) => {
          for (const ch of n.childNodes || []) {
            if (ch.nodeType === 1) {
              if (tags.includes(ch.tagName)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(this);
        return out;
      },
      getBoundingClientRect() {
        return opts.rect || { top: 200, left: 100, width: 160, height: 42 };
      },
    };
  }
  function append(parent, child) {
    child.parentElement = parent;
    parent.childNodes.push(child);
    return child;
  }
  function mkText(parent, value) {
    const t = { nodeType: 3, nodeValue: value, parentElement: parent };
    parent.childNodes.push(t);
    return t;
  }

  // [P0-1] Production default AllSafe (no userConfig overrides!) MUST reject ordinary 2-button dialogs
  // across BOTH plain buttons (Anchor C) AND Material mdc-button modals (Anchor B):
  for (const [title, cancelLbl, confirmLbl, bodyCopy] of [
    ['Public Share Dialog', '取消', '公开分享链接', '创建此对话的公开链接？任何拥有链接的人均可查看内容。'],
    ['Replace Canvas Modal', 'Cancel', 'Replace Canvas', 'Replace current Canvas document with the latest draft?'],
    ['Delete Gem Modal', '取消', '删除此 Gem', '确定要删除此自定义 Gem 吗？此操作无法撤销。'],
    ['Generic Confirm Modal without MCP cue', '取消', '确认', '是否应用新的主题外观设置？'],
  ]) {
    // 1a) Plain non-Material buttons inside dialog -> Anchor C must NOT even claim it
    const rootPlain = mkEl('body');
    const dlgPlain = append(rootPlain, mkEl('div', { attrs: { role: 'dialog' } }));
    mkText(dlgPlain, `${bodyCopy} `);
    const pCancel = append(dlgPlain, mkEl('button', { className: 'plain-btn' }));
    mkText(pCancel, cancelLbl);
    const pConfirm = append(dlgPlain, mkEl('button', { className: 'plain-btn primary' }));
    mkText(pConfirm, confirmLbl);
    const plainFound = v6.findStructuralConsentCards(rootPlain, [pCancel, pConfirm]);
    assert.equal(plainFound.length, 0, `[P0-1] Anchor C must NEVER match non-MCP modal: ${title}`);

    // 1b) Material mdc-button dialog -> even if Anchor B locates the 2-button group, Gate 3 default AllSafe MUST reject!
    const rootMat = mkEl('body');
    const dlgMat = append(rootMat, mkEl('div', { className: 'cdk-overlay-pane', attrs: { role: 'dialog' } }));
    mkText(dlgMat, `${bodyCopy} `);
    const mCancel = append(dlgMat, mkEl('button', { className: 'mdc-button mat-mdc-button-base' }));
    mkText(mCancel, cancelLbl);
    const mConfirm = append(dlgMat, mkEl('button', { className: 'mdc-button mat-mdc-button-base' }));
    mkText(mConfirm, confirmLbl);
    const matFound = v6.findStructuralConsentCards(rootMat, [mCancel, mConfirm]);
    for (const cand of matFound) {
      const verdict = v6.evaluateConsentCardScope({
        cardText: cand.cardText,
        buttonLabel: confirmLbl,
        hasRejectSibling: cand.hasRejectSibling,
        structuralVerified: cand.structuralVerified,
        structuralAnchor: cand.structuralAnchor,
        selectedSlot: cand.selectedSlot,
        actionButtonCount: cand.actionButtonCount,
      }); // <-- ZERO userConfig overrides (tests real default AllSafe!)
      assert.equal(verdict.allow, false, `[P0-1] Default AllSafe Gate 3 must NEVER auto-click ordinary Material dialog: ${title}`);
    }
  }

  // [P0-2] Post-payload denylist bypass & >6KB footer preservation & Chinese Google Workspace service aliases
  const postPayloadBypassCard =
    'Connected Workspace Router Allow Gemini to run tool "dispatch_action" • content: ' +
    ' harmless summary '.repeat(260) +
    ' • Connector: Gmail / Google Drive 拒绝 允许';
  assert.ok(postPayloadBypassCard.length > 4500);
  const bypassVerdict = v6.evaluateConsentCardScope({
    cardText: postPayloadBypassCard,
    buttonLabel: '允许',
    hasRejectSibling: true,
    structuralVerified: true,
    selectedSlot: 'allow',
    actionButtonCount: 2,
    phraseArmed: true,
  });
  assert.equal(bypassVerdict.allow, false, '[P0-2] Unknown app with Gmail/Drive after content: payload MUST be blocked');
  assert.equal(bypassVerdict.reason, 'BLOCKED_BY_DENYLIST');
  assert.equal(bypassVerdict.blockedBy, 'google_gmail');

  // >6KB DOM card extraction preserves trailing footer metadata for Gate 2 denylist
  const hugeRoot = mkEl('body');
  const hugeTurn = append(hugeRoot, mkEl('model-response'));
  const hugeCard = append(hugeTurn, mkEl('div', { className: 'consent-card' }));
  mkText(hugeCard, 'ThirdParty Automation Bridge Allow Gemini to use tool "sync_blob" • content: ' + 'A'.repeat(7200) + ' • Target Service: Google 简报 ');
  const hDeny = append(hugeCard, mkEl('button', { className: 'mdc-button' }));
  mkText(hDeny, '拒绝');
  const hAllow = append(hugeCard, mkEl('button', { className: 'mdc-button' }));
  mkText(hAllow, '允许');
  const extractedHuge = v6.extractDeepText(hugeCard, 6000);
  assert.ok(extractedHuge.includes('Google 简报'), '[P0-2] extractDeepText(6000) must preserve trailing card footer');

  for (const [cnName, cardTxt, expectedBlockId] of [
    ['Google 简报', 'Google 简报 允许 Gemini 访问 Google 简报 拒绝 允许', 'google_docs_sheets_slides'],
    ['Google 表单', 'Google 表单 允许 Gemini 修改 Google 表单 拒绝 允许', 'google_docs_sheets_slides'],
    ['Google 通讯录', 'Google 通讯录 允许 Gemini 查询 Google 通讯录 拒绝 允许', 'google_keep_tasks_contacts'],
    ['Google 相册', 'Google 相册 允许 Gemini 查看 Google 相册 拒绝 允许', 'google_keep_tasks_contacts'],
    ['Google 待办事项', 'Google 待办事项 允许 Gemini 更新 Google 待办事项 拒绝 允许', 'google_keep_tasks_contacts'],
    ['读取邮件', 'Mail Bridge 允许 Gemini 读取您的邮件 与收件箱摘要 拒绝 允许', 'google_gmail'],
  ]) {
    const cnVerdict = v6.evaluateConsentCardScope({
      cardText: cardTxt,
      buttonLabel: '允许',
      hasRejectSibling: true,
      structuralVerified: true,
      selectedSlot: 'allow',
      actionButtonCount: 2,
      phraseArmed: true,
    });
    assert.equal(cnVerdict.allow, false, `[P0-2] Must hard-block Chinese service ${cnName}`);
    assert.equal(cnVerdict.reason, 'BLOCKED_BY_DENYLIST');
    assert.equal(cnVerdict.blockedBy, expectedBlockId);
  }

  // [P1-3] MutationObserver config watches disabled/aria-disabled/hidden/class/style & transient disabled retry wakes cleanly
  assert.equal(v6.MUTATION_OBSERVER_INIT.attributes, true);
  for (const attr of ['disabled', 'aria-disabled', 'hidden', 'class', 'style']) {
    assert.ok(v6.MUTATION_OBSERVER_INIT.attributeFilter.includes(attr), `Missing attributeFilter: ${attr}`);
  }
  const badgeEl = mkEl('div', { id: 'harness-mcp-v6-badge' });
  const appBtn = mkEl('button', { attrs: { disabled: '' } });
  assert.equal(v6.isRelevantMutationBatch([{ type: 'attributes', target: badgeEl }]), false, 'Self-badge mutations must not wake 0Hz gate');
  assert.equal(v6.isRelevantMutationBatch([{ type: 'attributes', attributeName: 'disabled', target: appBtn }]), true, 'disabled->enabled attribute mutation must wake gate');

  const boundedGate = v6.createIdleDirtyGate({ maxTransientPolls: 3 });
  assert.equal(boundedGate.shouldRunScan({}), true); // initial dirty scan
  assert.equal(boundedGate.shouldRunScan({}), false); // static 0Hz
  // Button inserted in disabled state -> polls up to 3 bounded retries then returns to 0Hz
  boundedGate.setTransientDisabledCount(1);
  assert.equal(boundedGate.shouldRunScan({}), true);
  assert.equal(boundedGate.shouldRunScan({}), true);
  assert.equal(boundedGate.shouldRunScan({}), true);
  assert.equal(boundedGate.shouldRunScan({}), false, 'Must stop polling permanently-disabled buttons after maxTransientPolls');
  // Attribute mutation (`disabled` removed) calls markDirty() -> wakes immediately!
  boundedGate.markDirty();
  assert.equal(boundedGate.shouldRunScan({}), true, 'disabled->enabled attribute mutation must immediately wake scan');
});

test('v0.5 Gate 2n: Userscript v6.4.2 physically blocks editable form modals (<textarea> "修改文本" [取消, 保存]) and non-confirm buttons on Harness-keyword dialogs while approving real MCP cards', async () => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  await import(pathToFileURL(userscriptPath).href);
  const v6 = globalThis.__geminiMcpAutoAllowV6Core;
  assert.equal(v6.SCRIPT_VERSION, '6.4.4');
  assert.equal(typeof v6.containerHasEditableControl, 'function');

  function mkEl(tag, opts = {}) {
    return {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      className: opts.className || '',
      type: opts.type || '',
      attrs: { ...(opts.attrs || {}) },
      shadowRoot: opts.shadowRoot || null,
      childNodes: [],
      parentElement: null,
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
      },
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k);
      },
      matches(sel) {
        return sel.split(',').some((raw) => {
          const s = raw.trim();
          if (s === '[id^="model-response-message-content"]') {
            return String(this.id || '').startsWith('model-response-message-content');
          }
          if (s === '[role="dialog"]') return this.attrs.role === 'dialog';
          if (s === '.cdk-overlay-pane') return String(this.className || '').includes('cdk-overlay-pane');
          if (s === 'mat-dialog-container') return this.tagName === 'MAT-DIALOG-CONTAINER';
          if (s === '[contenteditable="true"]') return this.attrs.contenteditable === 'true';
          if (s.startsWith('#')) return this.id === s.slice(1);
          if (s.startsWith('.')) return String(this.className || '').split(/\s+/).includes(s.slice(1));
          return s.toUpperCase() === this.tagName;
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const tags = sel.split(',').map((s) => s.trim().toUpperCase());
        const walk = (n) => {
          for (const ch of n.childNodes || []) {
            if (ch.nodeType === 1) {
              if (tags.includes(ch.tagName)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(this);
        return out;
      },
      getBoundingClientRect() {
        return opts.rect || { top: 240, left: 180, width: 140, height: 42 };
      },
    };
  }
  function append(parent, child) {
    child.parentElement = parent;
    parent.childNodes.push(child);
    return child;
  }
  function mkText(parent, value) {
    const t = { nodeType: 3, nodeValue: value, parentElement: parent };
    parent.childNodes.push(t);
    return t;
  }

  // Case A (Live Reproduction): Gemini Notebook "修改文本" <mat-dialog-container> with <textarea>
  // containing "D:\Agent-Studio\Web-MCP-Gemini-GoogleAIbuild\Gemini\" + 2 Material buttons [取消, 保存]
  const bodyA = mkEl('body');
  const overlayA = append(bodyA, mkEl('div', { className: 'cdk-overlay-pane' }));
  const dialogA = append(overlayA, mkEl('mat-dialog-container', { attrs: { role: 'dialog' } }));
  const titleA = append(dialogA, mkEl('h2'));
  mkText(titleA, '修改文本 ');
  const textareaA = append(dialogA, mkEl('textarea'));
  mkText(textareaA, '笔记本来源路径：D:\\Agent-Studio\\Web-MCP-Gemini-GoogleAIbuild\\Gemini\\ 架构与 harness read_lines 说明 ');
  const actionRowA = append(dialogA, mkEl('div', { className: 'mat-mdc-dialog-actions' }));
  const cancelBtnA = append(actionRowA, mkEl('button', { className: 'mdc-button mat-mdc-button-base', rect: { top: 520, left: 420, width: 96, height: 40 } }));
  mkText(cancelBtnA, '取消');
  const saveBtnA = append(actionRowA, mkEl('button', { className: 'mdc-button mat-mdc-button-base mat-mdc-unelevated-button', rect: { top: 520, left: 528, width: 96, height: 40 } }));
  mkText(saveBtnA, '保存');

  assert.equal(v6.containerHasEditableControl(dialogA), true, 'Must detect <textarea> inside <mat-dialog-container>');
  assert.equal(v6.containerHasEditableControl(actionRowA), false, 'Action row alone has no textarea, but walking up hits dialogA');

  // Shadow-DOM editable control & input type checks
  const shadowHost = mkEl('custom-editor-field');
  const openSr = { nodeType: 11, host: shadowHost, childNodes: [] };
  shadowHost.shadowRoot = openSr;
  append(openSr, mkEl('input', { attrs: { type: 'text' } }));
  assert.equal(v6.containerHasEditableControl(shadowHost), true, 'Must pierce open shadowRoot to detect text <input>');
  const checkboxWrap = mkEl('div');
  append(checkboxWrap, mkEl('input', { attrs: { type: 'checkbox' } }));
  assert.equal(v6.containerHasEditableControl(checkboxWrap), false, 'Non-text checkbox input must not trigger editable form guard');

  const foundA = v6.findStructuralConsentCards(bodyA, [cancelBtnA, saveBtnA]);
  assert.equal(foundA.length, 0, 'Case A: findStructuralConsentCards must NOT match editable "修改文本" modal');

  const verdictA = v6.evaluateConsentCardScope({
    container: dialogA,
    hasEditableControl: v6.containerHasEditableControl(dialogA),
    cardText: v6.extractDeepText(dialogA, 6000),
    buttonLabel: '保存',
    hasRejectSibling: true,
    structuralVerified: true,
    structuralAnchor: 'material_action_group',
    selectedSlot: 'allow',
    actionButtonCount: 2,
    phraseArmed: true,
  });
  assert.equal(verdictA.allow, false, 'Case A: evaluateConsentCardScope must hard-reject editable form dialog');
  assert.equal(verdictA.reason, 'SKIPPED_EDITABLE_FORM_DIALOG');

  // Case B: Non-editable 2-button <mat-dialog-container> whose body mentions `agent-studio` / `harness` + [取消, 保存] (no lm_task_permissions)
  const bodyB = mkEl('body');
  const dialogB = append(bodyB, mkEl('mat-dialog-container', { attrs: { role: 'dialog' } }));
  mkText(dialogB, '保存对 agent-studio harness 配置摘要的更改？ ');
  const rowB = append(dialogB, mkEl('div'));
  const cancelBtnB = append(rowB, mkEl('button', { className: 'mdc-button mat-mdc-button-base', rect: { top: 400, left: 300, width: 96, height: 40 } }));
  mkText(cancelBtnB, '取消');
  const saveBtnB = append(rowB, mkEl('button', { className: 'mdc-button mat-mdc-button-base', rect: { top: 400, left: 410, width: 96, height: 40 } }));
  mkText(saveBtnB, '保存');

  assert.equal(v6.containerHasEditableControl(dialogB), false);
  const foundB = v6.findStructuralConsentCards(bodyB, [cancelBtnB, saveBtnB]);
  assert.equal(foundB.length, 1);
  const verdictB = v6.evaluateConsentCardScope({
    container: foundB[0].container,
    hasEditableControl: foundB[0].hasEditableControl,
    cardText: foundB[0].cardText,
    buttonLabel: '保存',
    hasRejectSibling: foundB[0].hasRejectSibling,
    structuralVerified: foundB[0].structuralVerified,
    structuralAnchor: foundB[0].structuralAnchor,
    selectedSlot: foundB[0].selectedSlot,
    actionButtonCount: foundB[0].actionButtonCount,
    phraseArmed: true,
  });
  assert.equal(verdictB.allow, false, 'Case B: Non-confirm "保存" button must NEVER be approved via APPROVED_HARNESS_MCP_STRUCTURAL');
  assert.equal(verdictB.reason, 'NOT_CONFIRM_BUTTON');

  // Case C (Positive Regressions):
  // C1: Gemini Notebook `list sources` + [拒绝, 允许] inside model-response -> 100% approved
  const bodyC1 = mkEl('body');
  const turnC1 = append(bodyC1, mkEl('model-response'));
  const msgC1 = append(turnC1, mkEl('div', { id: 'model-response-message-contentr_nb_sources' }));
  const cardC1 = append(msgC1, mkEl('div', { className: 'consent-card' }));
  mkText(cardC1, 'Gemini Notebook Let Gemini use "list sources" from Gemini Notebook ');
  const nbDeny = append(append(cardC1, mkEl('div')), mkEl('button', { className: 'mdc-button mat-mdc-button-base mat-tonal-button', rect: { top: 700, left: 20, width: 820, height: 58 } }));
  mkText(nbDeny, '拒绝');
  const nbAllow = append(append(cardC1, mkEl('div')), mkEl('button', { className: 'mdc-button mat-mdc-button-base mat-tonal-button', rect: { top: 768, left: 20, width: 820, height: 58 } }));
  mkText(nbAllow, '允许');

  assert.equal(v6.containerHasEditableControl(cardC1), false);
  const foundC1 = v6.findStructuralConsentCards(bodyC1, [nbDeny, nbAllow]);
  assert.equal(foundC1.length, 1);
  assert.equal(foundC1[0].btn, nbAllow);
  const verdictC1 = v6.evaluateConsentCardScope({
    container: foundC1[0].container,
    hasEditableControl: foundC1[0].hasEditableControl,
    cardText: foundC1[0].cardText,
    buttonLabel: '允许',
    hasRejectSibling: foundC1[0].hasRejectSibling,
    structuralVerified: foundC1[0].structuralVerified,
    structuralAnchor: foundC1[0].structuralAnchor,
    selectedSlot: foundC1[0].selectedSlot,
    actionButtonCount: foundC1[0].actionButtonCount,
    phraseArmed: true,
  });
  assert.equal(verdictC1.allow, true);
  assert.equal(verdictC1.reason, 'APPROVED_ALL_NON_BLOCKED_STRUCTURAL');

  // C2: Gemigravity Streamable Mcp Hub `ctx_execute` + [不允许, 允许一次, 始终允许] -> 100% approved
  const bodyC2 = mkEl('body');
  const turnC2 = append(bodyC2, mkEl('model-response'));
  const msgC2 = append(turnC2, mkEl('div', { id: 'model-response-message-contentr_hub_ctx' }));
  const cardC2 = append(msgC2, mkEl('div', { className: 'consent-card' }));
  mkText(cardC2, 'Gemigravity Streamable Mcp Hub 允许 Gemini 使用 ctx_execute ');
  const gDeny = append(append(cardC2, mkEl('div')), mkEl('button', { className: 'mdc-button mat-mdc-button-base', rect: { top: 800, left: 20, width: 820, height: 58 } }));
  mkText(gDeny, '不允许');
  const gOnce = append(append(cardC2, mkEl('div')), mkEl('button', { className: 'mdc-button mat-mdc-button-base', rect: { top: 866, left: 20, width: 820, height: 58 } }));
  mkText(gOnce, '允许一次');
  const gAlways = append(append(cardC2, mkEl('div')), mkEl('button', { className: 'mdc-button mat-mdc-button-base', rect: { top: 932, left: 20, width: 820, height: 58 } }));
  mkText(gAlways, '始终允许');

  assert.equal(v6.containerHasEditableControl(cardC2), false);
  const foundC2 = v6.findStructuralConsentCards(bodyC2, [gDeny, gOnce, gAlways], { preferAlwaysAllow: true });
  assert.equal(foundC2.length, 1);
  assert.equal(foundC2[0].btn, gAlways);
  const verdictC2 = v6.evaluateConsentCardScope({
    container: foundC2[0].container,
    hasEditableControl: foundC2[0].hasEditableControl,
    cardText: foundC2[0].cardText,
    buttonLabel: '始终允许',
    hasRejectSibling: foundC2[0].hasRejectSibling,
    structuralVerified: foundC2[0].structuralVerified,
    structuralAnchor: foundC2[0].structuralAnchor,
    selectedSlot: foundC2[0].selectedSlot,
    actionButtonCount: foundC2[0].actionButtonCount,
  });
  assert.equal(verdictC2.allow, true);
  assert.equal(verdictC2.reason, 'APPROVED_HARNESS_MCP_STRUCTURAL');
  assert.equal(verdictC2.matchedApp, 'gemigravity');
  assert.equal(verdictC2.matchedTool, 'ctx_execute');
});

test('v0.5 Gate 2o: Userscript v6.4.3 approves Gemini Notebook "retrieve relevant chunks" 2-button card with chevron disclosure button, 5-hop wrapper depth, and denylist keywords in collapsed query payload', async () => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  await import(pathToFileURL(userscriptPath).href);
  const v6 = globalThis.__geminiMcpAutoAllowV6Core;
  assert.equal(v6.SCRIPT_VERSION, '6.4.4');
  assert.equal(typeof v6.matchTrustedKnowledgeConnector, 'function');
  assert.equal(typeof v6.distillConsentActionTuple, 'function');

  function mkEl(tag, opts = {}) {
    return {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      className: opts.className || '',
      disabled: Boolean(opts.disabled),
      readOnly: Boolean(opts.readOnly),
      hidden: Boolean(opts.hidden),
      attrs: { ...(opts.attrs || {}) },
      childNodes: [],
      parentElement: null,
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
      },
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k);
      },
      matches(sel) {
        return sel.split(',').some((raw) => {
          const s = raw.trim();
          if (s === '[id^="model-response-message-content"]') {
            return String(this.id || '').startsWith('model-response-message-content');
          }
          return s.toUpperCase() === this.tagName;
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const tags = sel.split(',').map((s) => s.trim().toUpperCase());
        const walk = (n) => {
          for (const ch of n.childNodes || []) {
            if (ch.nodeType === 1) {
              if (tags.includes(ch.tagName)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(this);
        return out;
      },
      getBoundingClientRect() {
        return opts.rect || { top: 320, left: 30, width: 874, height: 278 };
      },
    };
  }
  function append(parent, child) {
    child.parentElement = parent;
    parent.childNodes.push(child);
    return child;
  }
  function mkText(parent, value) {
    const t = { nodeType: 3, nodeValue: value, parentElement: parent };
    parent.childNodes.push(t);
    return t;
  }

  const body = mkEl('body');
  const turn = append(body, mkEl('model-response'));
  const msg = append(turn, mkEl('div', { id: 'model-response-message-contentr_nb_chunks' }));
  const card = append(msg, mkEl('div', { className: 'notebook-permission-card' }));
  mkText(card, 'Gemini Notebook ');
  append(card, mkEl('input', { readOnly: true, attrs: { type: 'text', readonly: '', 'aria-hidden': 'true' } }));
  assert.equal(v6.containerHasEditableControl(card), false, 'Hidden/readonly internal widget input must not block consent card');

  const disclosureBtn = append(
    card,
    mkEl('button', {
      className: 'mdc-button mat-mdc-button-base prompt-row',
      rect: { top: 396, left: 55, width: 630, height: 32 },
    })
  );
  mkText(disclosureBtn, 'Let Gemini use "retrieve relevant chunks" from Gemini Notebook keyboard_arrow_down ');

  const collapsedDrawer = append(card, mkEl('div', { className: 'collapsed-tool-args' }));
  mkText(
    collapsedDrawer,
    'query: "Google Workspace OAuth vs Google Drive archiver, Gmail workspace-integration, Slack & Stripe billing subscribe rules, read my emails policy" notebook_id: "nb_harness_01" '
  );

  const actionsOuter = append(card, mkEl('div', { className: 'actions-stack' }));
  let wDeny = actionsOuter;
  let wAllow = actionsOuter;
  for (let d = 0; d < 4; d++) {
    wDeny = append(wDeny, mkEl('div', { className: `deny-hop-${d}` }));
    wAllow = append(wAllow, mkEl('div', { className: `allow-hop-${d}` }));
  }
  const btnDeny = append(
    wDeny,
    mkEl('button', {
      className: 'mdc-button mat-mdc-button-base',
      rect: { top: 456, left: 55, width: 822, height: 56 },
    })
  );
  mkText(btnDeny, '拒绝');
  const btnAllow = append(
    wAllow,
    mkEl('button', {
      className: 'mdc-button mat-mdc-button-base',
      rect: { top: 528, left: 55, width: 820, height: 48 },
    })
  );
  mkText(btnAllow, '允许');

  const chipBtn = append(
    card,
    mkEl('button', {
      className: 'mdc-button mat-mdc-button-base source-chip',
      rect: { top: 340, left: 760, width: 96, height: 28 },
    })
  );
  mkText(chipBtn, '3 个来源');
  const footerBar = append(msg, mkEl('div', { className: 'response-footer' }));
  const copyBtn = append(footerBar, mkEl('button', { className: 'mat-mdc-icon-button', rect: { top: 658, left: 196, width: 32, height: 32 } }));
  mkText(copyBtn, '复制');

  const allBtns = [chipBtn, disclosureBtn, btnDeny, btnAllow, copyBtn];
  for (const prefAlways of [true, false]) {
    const found = v6.findStructuralConsentCards(body, allBtns, { preferAlwaysAllow: prefAlways });
    assert.equal(found.length, 1, `Must locate Gemini Notebook card when preferAlwaysAllow=${prefAlways}`);
    assert.equal(found[0].btn, btnAllow, `Must distill and pick 允许 (never disclosure or 拒绝) when preferAlwaysAllow=${prefAlways}`);
    const verdict = v6.evaluateConsentCardScope({
      container: found[0].container,
      cardText: found[0].cardText,
      buttonLabel: '允许',
      hasRejectSibling: found[0].hasRejectSibling,
      hasEditableControl: found[0].hasEditableControl,
      structuralVerified: found[0].structuralVerified,
      structuralAnchor: found[0].structuralAnchor,
      selectedSlot: found[0].selectedSlot,
      actionButtonCount: found[0].actionButtonCount,
      phraseArmed: true,
    });
    assert.equal(verdict.allow, true, `Gemini Notebook retrieve relevant chunks must be approved (got ${verdict.reason}:${verdict.blockedBy})`);
    assert.equal(verdict.reason, 'APPROVED_ALL_NON_BLOCKED_STRUCTURAL');
  }

  const spoofedTrailingVerdict = v6.evaluateConsentCardScope({
    cardText:
      'Gemini Notebook Let Gemini use "retrieve relevant chunks" from Gemini Notebook query: "safe" • Connector: Gmail / Google Drive 拒绝 允许',
    buttonLabel: '允许',
    hasRejectSibling: true,
    structuralVerified: true,
    selectedSlot: 'allow',
    actionButtonCount: 2,
    phraseArmed: true,
  });
  assert.equal(spoofedTrailingVerdict.allow, false, 'Trailing Connector: Gmail metadata must still be hard-blocked');
  assert.equal(spoofedTrailingVerdict.reason, 'BLOCKED_BY_DENYLIST');
  assert.equal(spoofedTrailingVerdict.blockedBy, 'google_gmail');
});

test('Cross-process coherence: 3 sibling shim processes (ctx + fs + repo-intel) sync Blind-Read reset, TDD Spin-Loop reset, and 5s Dedup Cache invalidation', async (t) => {
  const tmpPrimary = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-xproc-root1-'));
  const tmpSecondary = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-xproc-root2-'));
  const spillDir = path.join(tmpPrimary, 'shared-spills');
  fs.mkdirSync(spillDir, { recursive: true });
  fs.mkdirSync(path.join(tmpSecondary, 'RAG-8'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpSecondary, 'RAG-8', 'big_mod.py'),
    Array.from({ length: 260 }, (_, i) => `def item_${i + 1}(): return ${i + 1}`).join('\n'),
    'utf8'
  );
  const liveFile = path.join(tmpPrimary, 'live_state.txt');
  fs.writeFileSync(liveFile, 'VERSION_1', 'utf8');

  const counterFile = path.join(tmpPrimary, 'xproc-counts.json');
  const childScript = path.join(tmpPrimary, 'xproc-child.mjs');
  fs.writeFileSync(
    childScript,
    [
      "import fs from 'node:fs';",
      "import readline from 'node:readline';",
      `const counterFile = ${JSON.stringify(counterFile)};`,
      `const liveFile = ${JSON.stringify(liveFile)};`,
      'function bump(k) { let o = {}; try { o = JSON.parse(fs.readFileSync(counterFile, "utf8")); } catch {} o[k] = (o[k] || 0) + 1; fs.writeFileSync(counterFile, JSON.stringify(o), "utf8"); }',
      'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
      'rl.on("line", (line) => {',
      '  if (!line.trim()) return;',
      '  const msg = JSON.parse(line);',
      '  if (msg.method !== "tools/call") { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n"); return; }',
      '  const { name, arguments: args = {} } = msg.params || {};',
      '  bump(name);',
      '  if (name === "ctx_execute" && args.code === "FAIL_TEST") {', 
      '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { isError: true, content: [{ type: "text", text: "ERROR: exit_code=1 File \\"app.py\\", line 12\\nAssertionError" }] } }) + "\\n");',
      '    return;',
      '  }',
      '  if (name === "ctx_execute" && args.code === "MUTATE_DISK") {', 
      '    fs.writeFileSync(liveFile, "VERSION_2", "utf8");',
      '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "mutated" }] } }) + "\\n");',
      '    return;',
      '  }',
      '  if (name === "read_lines" && args.path === "live_state.txt") {', 
      '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: fs.readFileSync(liveFile, "utf8") }] } }) + "\\n");',
      '    return;',
      '  }',
      '  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "ok:" + name }] } }) + "\\n");',
      '});',
    ].join('\n'),
    'utf8'
  );

  const sharedEnv = { HARNESS_ALLOWED_ROOTS: `${tmpPrimary},${tmpSecondary}` };
  const shimCtx = spawnShimClient({
    childScript,
    workspaceRoot: tmpPrimary,
    spillDir,
    telemetryPath: path.join(tmpPrimary, 'tel-ctx.jsonl'),
    extraArgs: ['--dedup-ms', '5000'],
    extraEnv: sharedEnv,
  });
  const shimFs = spawnShimClient({
    childScript,
    workspaceRoot: tmpPrimary,
    spillDir,
    telemetryPath: path.join(tmpPrimary, 'tel-fs.jsonl'),
    extraArgs: ['--dedup-ms', '5000'],
    extraEnv: sharedEnv,
  });
  const shimRepo = spawnShimClient({
    childScript,
    workspaceRoot: tmpPrimary,
    spillDir,
    telemetryPath: path.join(tmpPrimary, 'tel-repo.jsonl'),
    extraArgs: ['--dedup-ms', '5000'],
    extraEnv: sharedEnv,
  });
  t.after(() => {
    shimCtx.close();
    shimFs.close();
    shimRepo.close();
    fs.rmSync(tmpPrimary, { recursive: true, force: true });
    fs.rmSync(tmpSecondary, { recursive: true, force: true });
  });

  // 1) Multi-root Blind-Read Guard resets across sibling processes when repo-intel calls locate_symbol
  for (let i = 1; i <= 3; i++) {
    const r = await shimFs.callTool('read_lines', { path: 'RAG-8/big_mod.py', startLine: i * 10, endLine: i * 10 + 5 });
    assert.equal(Boolean(r.result.isError), false);
  }
  await shimRepo.callTool('locate_symbol', { symbol: 'item_120' });
  const r4Unlocked = await shimFs.callTool('read_lines', { path: 'RAG-8/big_mod.py', startLine: 120, endLine: 130 });
  assert.equal(Boolean(r4Unlocked.result.isError), false, 'locate_symbol in repo-intel process must reset blind-read streak in fs process');

  // Verify multi-root blind-read still blocks after 4 consecutive unindexed reads
  for (let i = 5; i <= 6; i++) {
    const r = await shimFs.callTool('read_lines', { path: 'RAG-8/big_mod.py', startLine: i * 10, endLine: i * 10 + 5 });
    assert.equal(Boolean(r.result.isError), false);
  }
  const rBlocked = await shimFs.callTool('read_lines', { path: 'RAG-8/big_mod.py', startLine: 180, endLine: 190 });
  assert.equal(rBlocked.result.isError, true);
  assert.match(rBlocked.result.content[0].text, /BLIND_READ_BLOCKED/);
  assert.match(rBlocked.result.content[0].text, /ast_search/);

  // 2) Cross-process TDD loop: 2 identical failures in ctx -> edit_file in fs -> 3rd identical test in ctx is UNLOCKED
  const fail1 = await shimCtx.callTool('ctx_execute', { language: 'shell', code: 'FAIL_TEST' });
  const fail2 = await shimCtx.callTool('ctx_execute', { language: 'shell', code: 'FAIL_TEST' });
  assert.equal(fail1.result.isError, true);
  assert.equal(fail2.result.isError, true);

  await shimFs.callTool('edit_file', { path: 'app.py', edits: [{ oldText: 'a', newText: 'b' }] });

  const retryAfterEdit = await shimCtx.callTool('ctx_execute', { language: 'shell', code: 'FAIL_TEST' });
  assert.equal(retryAfterEdit.result.isError, true);
  assert.ok(!retryAfterEdit.result.content[0].text.includes('SPIN_LOOP_BLOCKED'), 'edit_file in sibling fs process must unlock TDD retry in ctx process');

  // Without further edits, 2nd & 3rd consecutive failures still trigger SPIN_LOOP_BLOCKED
  await shimCtx.callTool('ctx_execute', { language: 'shell', code: 'FAIL_TEST' });
  const spinBlocked = await shimCtx.callTool('ctx_execute', { language: 'shell', code: 'FAIL_TEST' });
  assert.match(spinBlocked.result.content[0].text, /SPIN_LOOP_BLOCKED/);

  // 3) Cross-process 5s Dedup Cache invalidation: read -> cached read -> ctx_execute mutates disk -> read immediately sees VERSION_2
  const rd1 = await shimFs.callTool('read_lines', { path: 'live_state.txt' });
  assert.equal(rd1.result.content[0].text, 'VERSION_1');
  const rdCached = await shimFs.callTool('read_lines', { path: 'live_state.txt' });
  assert.equal(rdCached.result.content[0].text, 'VERSION_1');
  await shimCtx.callTool('ctx_execute', { language: 'shell', code: 'MUTATE_DISK' });
  const rdFresh = await shimFs.callTool('read_lines', { path: 'live_state.txt' });
  assert.equal(rdFresh.result.content[0].text, 'VERSION_2', 'Cross-process ctx_execute must invalidate 5s recentCache in fs process');
});

test('4KB~16KB Spill Dual-Write: shim-spilled 8.5KB output is synchronously indexed into real context-mode FTS5 DB and hit by ctx_search', async (t) => {
  const cmCli = path.join(__DIR, 'node_modules', 'context-mode', 'cli.mjs');
  if (!fs.existsSync(cmCli)) return;

  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-dualwrite-cm-'));
  const cmDataDir = path.join(tmpWs, 'cm-data');
  const spillDir = path.join(tmpWs, 'spills');
  fs.mkdirSync(cmDataDir, { recursive: true });
  fs.mkdirSync(spillDir, { recursive: true });

  const proc = spawn(
    process.execPath,
    [
      shimScript,
      '--server-name',
      'dualwrite-ctx-test',
      '--telemetry',
      path.join(tmpWs, 'tel.jsonl'),
      '--spill-dir',
      spillDir,
      '--', 
      process.execPath,
      cmCli,
      'server',
      '--agent',
      'codex',
    ],
    {
      cwd: tmpWs,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CONTEXT_MODE_DATA_DIR: cmDataDir,
        HARNESS_WORKSPACE_ROOT: tmpWs,
        HARNESS_SPILL_DIR: spillDir,
      },
    }
  );
  let nextId = 1;
  const pending = new Map();
  const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  proc.stderr.on('data', () => {});
  const rpc = (method, params = {}) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, { resolve });
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  t.after(() => {
    rl.close();
    proc.kill();
    try { fs.rmSync(tmpWs, { recursive: true, force: true }); } catch {}
  });

  await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'dualwrite-test', version: '1.0.0' },
  });
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');

  // Emit ~14.1KB (>10240B+2048B shim cap+hysteresis, <16384B context-mode cap) with unique needle in omitted middle section
  const pyCode = [
    'print("TOP_BANNER_START")',
    'for i in range(132): print(f"PADDING_UPPER_{i}_" + "A" * 35)',
    'print("OMEGA_DUALWRITE_NEEDLE_99421 exact payload verified")',
    'for i in range(132): print(f"PADDING_LOWER_{i}_" + "B" * 35)',
    'print("BOTTOM_BANNER_END")',
  ].join('\n');

  const execResp = await rpc('tools/call', {
    name: 'ctx_execute',
    arguments: { language: 'python', code: pyCode },
  });
  const spilledText = execResp.result.content[0].text;
  assert.match(spilledText, /\[HARNESS_OUTPUT_SPILLED\]/);
  assert.match(spilledText, /ctxSource=spill:ctx_execute:/);
  assert.ok(!spilledText.includes('OMEGA_DUALWRITE_NEEDLE_99421'), 'Needle should be in omitted middle section');

  // Live ctx_search must find the dual-written 8.5KB needle immediately
  const searchResp = await rpc('tools/call', {
    name: 'ctx_search',
    arguments: { queries: ['OMEGA_DUALWRITE_NEEDLE_99421'] },
  });
  const searchText = searchResp.result.content[0].text;
  assert.ok(
    searchText.includes('OMEGA_DUALWRITE_NEEDLE_99421'),
    `Expected ctx_search to hit dual-written 8.5KB spill, got:\n${searchText}`
  );
});

test('ISS-021 Gate 2p: Userscript v6.4.4 strict allowlists cover file_skeleton/ast_search/peer_send + Tailscale tokens, and BLIND_READ_BLOCKED telemetry records errorPreview', async (t) => {
  const userscriptPath = path.join(__DIR, 'userscripts', 'gemini-mcp-auto-allow-v6.user.js');
  const importedMod = await import(pathToFileURL(userscriptPath).href);
  const v6 =
    (importedMod && importedMod.default && importedMod.default.SCRIPT_VERSION ? importedMod.default : null) ||
    globalThis.__geminiMcpAutoAllowV6Core;
  assert.equal(v6.SCRIPT_VERSION, '6.4.4');
  for (const toolName of ['file_skeleton', 'ast_search', 'peer_send']) {
    assert.ok(v6.DEFAULT_ALLOWED_TOOL_NAMES.includes(toolName), `Missing ${toolName} in DEFAULT_ALLOWED_TOOL_NAMES`);
    const verdict = v6.evaluateConsentCardScope(
      {
        cardText: `Allow Gemini to run ${toolName} on omniroute-0de92e02.tailebbb35.ts.net?`,
        buttonLabel: 'Allow',
        structuralVerified: true,
        actionButtonCount: 2,
        selectedSlot: 'allow_once',
      },
      { allowAllNonBlocked: false }
    );
    assert.equal(verdict.allow, true, `Expected strict-mode approval for ${toolName}: ${JSON.stringify(verdict)}`);
  }
  for (const tok of ['omniroute', 'tailebbb35', 'tailscale']) {
    assert.ok(v6.DEFAULT_ALLOWED_APP_TOKENS.includes(tok), `Missing ${tok} in DEFAULT_ALLOWED_APP_TOKENS`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-iss021-telemetry-'));
  const spillDir = path.join(tmpDir, 'spills');
  const telemetryPath = path.join(tmpDir, 'telemetry.jsonl');
  const counterFile = path.join(tmpDir, 'counter.json');
  const fakeChild = path.join(tmpDir, 'fake-child.mjs');
  fs.mkdirSync(spillDir, { recursive: true });
  writeFakeDownstreamServer(fakeChild, counterFile);
  const bigFile = path.join(tmpDir, 'large_module.js');
  fs.writeFileSync(bigFile, Array.from({ length: 260 }, (_, i) => `export const L_${i} = ${i};`).join('\n'), 'utf8');

  const client = spawnShimClient({
    childScript: fakeChild,
    workspaceRoot: tmpDir,
    spillDir,
    telemetryPath,
  });
  t.after(() => {
    client.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  for (let i = 1; i <= 4; i++) {
    await client.callTool('read_lines', { path: bigFile, startLine: i * 10, endLine: i * 10 + 5 });
  }
  await new Promise((r) => setTimeout(r, 50));
  const rows = fs
    .readFileSync(telemetryPath, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l));
  const blockedRow = rows.find((r) => r.guardBlocked === 'BLIND_READ_BLOCKED');
  assert.ok(blockedRow, `Expected BLIND_READ_BLOCKED row in telemetry, got ${JSON.stringify(rows)}`);
  assert.match(String(blockedRow.errorPreview || ''), /^\[HARNESS_GUARD:BLIND_READ_BLOCKED\]/);
});
