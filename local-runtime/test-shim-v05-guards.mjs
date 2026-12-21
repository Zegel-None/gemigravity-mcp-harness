import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveOutputCaps } from './harness-stdio-shim.mjs';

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
    for (let i = 1; i <= 260; i++) {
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
    for (let i = 1; i <= 260; i++) {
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

  assert.ok(byteLen <= 4454, `Expected spilled exec output <= 4454 B, got ${byteLen} B`);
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

test('v0.5 Fix1 Gate 2d: Legacy HARNESS_MAX_TOOL_OUTPUT_BYTES=28672 in gateway-edge3006.json never widens 8KB/4KB caps, while explicit v0.5 env vars still allow rollback', async (t) => {
  assert.deepEqual(resolveOutputCaps({}), { maxOutputBytes: 8192, execMaxOutputBytes: 4096 });
  assert.deepEqual(
    resolveOutputCaps({ HARNESS_MAX_TOOL_OUTPUT_BYTES: '28672' }),
    { maxOutputBytes: 8192, execMaxOutputBytes: 4096 },
    'Legacy 28672 must be clamped to v0.5 8192/4096 ceilings'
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
  assert.match(execText, /\[HARNESS_OUTPUT_SPILLED\] Tool=ctx_execute \| \d+B \(\d+L\) > cap 4096B/);
  assert.ok(Buffer.byteLength(execText, 'utf8') <= 4454);

  const genResp = await client.callTool('codebase_map', { bigGeneral: true });
  const genText = genResp.result.content[0].text;
  assert.match(genText, /\[HARNESS_OUTPUT_SPILLED\] Tool=codebase_map \| \d+B \(\d+L\) > cap 8192B/);
  assert.ok(Buffer.byteLength(genText, 'utf8') <= 8600);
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
  assert.equal(v6.SCRIPT_VERSION, '6.3.1');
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

  // 3) Unscoped 3rd-party Connected Apps without explicit user allowlist are skipped
  const unscopedApp = v6.evaluateConsentCardScope({
    cardText: 'Waiting for your confirmation: Notion Connected App wants to run create_database_page',
    buttonLabel: 'Allow once',
    hasRejectSibling: true,
    phraseArmed: true,
  });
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
  assert.equal(v6.SCRIPT_VERSION, '6.3.1');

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

  assert.equal(syncCtrl.listenerCount, 5);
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
  assert.equal(removedIds.length, 5);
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

  // 3) Unscoped 3rd-party app STILL skipped even on structurally verified lm_task_permissions cards!
  const thirdPartyStructural = v6.evaluateConsentCardScope({
    cardText: 'Random External App 権限を表示 許可しない 今回のみ許可 常に許可',
    buttonLabel: '今回のみ許可',
    hasRejectSibling: true,
    structuralVerified: true,
    structuralAnchor: 'lm_task_permissions',
    selectedSlot: 'allow_once',
    actionButtonCount: 3,
  });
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
