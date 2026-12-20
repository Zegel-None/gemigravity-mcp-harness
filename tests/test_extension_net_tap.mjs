import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const PATCH_SRC = fs.readFileSync(path.join(REPO_ROOT, 'extension', 'patch_extension.mjs'), 'utf8').replace(/\r\n/g, '\n');
const WATCHDOG_SRC = fs.readFileSync(path.join(REPO_ROOT, 'extension', 'runtime', 'watchdog.js'), 'utf8').replace(/\r\n/g, '\n');
const SUP_CONTENT_SRC = fs.readFileSync(path.join(REPO_ROOT, 'extension', 'runtime', 'supervisor_content.js'), 'utf8').replace(/\r\n/g, '\n');
const SUP_BG_SRC = fs.readFileSync(path.join(REPO_ROOT, 'extension', 'runtime', 'supervisor_background.js'), 'utf8').replace(/\r\n/g, '\n');

// 1. Load runtime/token_tap_main.js (extracted from patch_extension.mjs for AST visibility)
const runtimeTapPath = path.join(REPO_ROOT, 'extension', 'runtime', 'token_tap_main.js');
assert.ok(fs.existsSync(runtimeTapPath), 'Missing extension/runtime/token_tap_main.js');
assert.ok(PATCH_SRC.includes("readRuntimeJs('token_tap_main.js')"), 'patch_extension.mjs must load runtime/token_tap_main.js');
const tapCode = fs.readFileSync(runtimeTapPath, 'utf8').replace(/\r\n/g, '\n');

// Verify syntax via vm.Script compilation
new vm.Script(tapCode, { filename: 'token_tap_main.js' });

// 2. Execute TOKEN_TAP_MAIN_JS in a realistic mocked browser MAIN-world VM
async function runNetTapVmTests() {
  const emittedEvents = [];
  const listeners = new Map();
  const dataset = {};

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  class MockXHR {
    constructor() {
      this._listeners = {};
      this.readyState = 0;
      this.status = 0;
      this.responseText = '';
      this._respHeaders = {};
    }
    open(method, url) { this._method = method; this._url = url; }
    setRequestHeader(k, v) { this._reqHeaders = { ...(this._reqHeaders || {}), [k]: v }; }
    getResponseHeader(k) { return this._respHeaders[String(k).toLowerCase()] ?? null; }
    addEventListener(ev, fn) { (this._listeners[ev] ||= []).push(fn); }
    _emit(ev) { for (const fn of (this._listeners[ev] || [])) fn(); }
    send(body) { this._body = body; }
  }

  let nextFetchImpl = async () => ({ ok: true, status: 200, headers: new Map(), clone() { return this; }, text: async () => '' });

  const sandbox = {
    window: null,
    location: { pathname: '/apps/demo-app-123' },
    document: {
      documentElement: {
        dataset,
        removeAttribute(name) {
          const camel = name.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          delete dataset[camel];
        },
      },
    },
    XMLHttpRequest: MockXHR,
    CustomEvent: MockCustomEvent,
    TextDecoder,
    URL,
    URLSearchParams,
    Headers: Map,
    Date,
    Number,
    Math,
    JSON,
    String,
    Object,
    Array,
    RegExp,
    setTimeout: () => 0,
    clearTimeout: () => {},
    addEventListener(ev, fn) { (listeners.get(ev) || listeners.set(ev, []).get(ev)).push(fn); },
    dispatchEvent(ev) {
      if (ev.type === 'mcp-net-event') {
        const parsed = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : ev.detail;
        emittedEvents.push(parsed);
      }
      for (const fn of (listeners.get(ev.type) || [])) fn(ev);
    },
    fetch: (...args) => nextFetchImpl(...args),
  };
  sandbox.window = sandbox;

  vm.runInNewContext(tapCode, sandbox, { filename: 'token_tap_main.js' });

  // Test A: AI Studio Build XHR StreamRunAgentTask HTTP 429 with Retry-After + daily limit
  const xhr429 = new sandbox.XMLHttpRequest();
  xhr429.open('POST', 'https://alkalimakersuite-pa.clients6.google.com/$rpc/AppletGenerationService/StreamRunAgentTask');
  xhr429.send('{"model":"models/gemini-4-neon","text":"hello"}');
  assert.equal(emittedEvents.length, 1);
  assert.equal(emittedEvents[0].signal.phase, 'request_sent');
  assert.equal(emittedEvents[0].signal.rpcMethod, 'StreamRunAgentTask');

  xhr429.readyState = 4;
  xhr429.status = 429;
  xhr429._respHeaders['retry-after'] = '120';
  xhr429.responseText = '{"error":{"message":"You have reached your daily limit"}}';
  xhr429._emit('loadend');

  const ev429 = emittedEvents.at(-1).signal;
  assert.equal(ev429.phase, 'http_error');
  assert.equal(ev429.httpStatus, 429);
  assert.equal(ev429.retryAfterSec, 120);
  assert.equal(ev429.quotaKind, 'daily');
  assert.ok(dataset.mcpNetSignal && JSON.parse(dataset.mcpNetSignal).httpStatus === 429);

  // Test B: Gemini Web fetch StreamGenerate streaming chunks -> completed
  const chunks = [
    new TextEncoder().encode('chunk-1-hello'),
    new TextEncoder().encode('chunk-2-world'),
  ];
  let idx = 0;
  nextFetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    clone() {
      return {
        body: {
          getReader() {
            return {
              async read() {
                if (idx < chunks.length) return { done: false, value: chunks[idx++] };
                return { done: true, value: undefined };
              },
            };
          },
        },
      };
    },
  });

  await sandbox.fetch('https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate', {
    method: 'POST',
    body: 'f.req=123',
  });
  // Allow reader microtasks to flush
  await new Promise((r) => setTimeout(r, 30));

  const lastGem = emittedEvents.at(-1).signal;
  assert.equal(lastGem.rpcMethod, 'StreamGenerate');
  assert.equal(lastGem.phase, 'completed');
  assert.equal(lastGem.httpStatus, 200);
  assert.equal(lastGem.bytesReceived, 26);

  // Regression Audit-B1: generic UI batchexecute must NOT emit net events or overwrite StreamGenerate signal
  const beforeBatch = emittedEvents.length;
  nextFetchImpl = async () => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this; }, text: async () => 'ok' });
  await sandbox.fetch('https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=foo', { method: 'POST', body: 'f.req=[]' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(emittedEvents.length, beforeBatch, 'batchexecute must not clobber generation network signal');

  // Regression Audit-C4: mid-stream AbortError transitions phase cleanly to 'idle' (never stuck on 'streaming')
  nextFetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    clone() {
      return {
        body: {
          getReader() {
            return {
              async read() {
                const err = new Error('The user aborted a request.');
                err.name = 'AbortError';
                throw err;
              },
            };
          },
        },
      };
    },
  });
  await sandbox.fetch('https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate', { method: 'POST', body: 'f.req=abort' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(emittedEvents.at(-1).signal.phase, 'idle');
  assert.equal(emittedEvents.at(-1).signal.errorMessage, 'stream_aborted');

  // Regression Audit-F7: XHR with non-text responseType='arraybuffer' (where .responseText throws) still emits phase='completed'
  const xhrBin = new sandbox.XMLHttpRequest();
  xhrBin.responseType = 'arraybuffer';
  Object.defineProperty(xhrBin, 'responseText', { get() { throw new Error('InvalidStateError'); } });
  xhrBin.open('POST', 'https://alkalimakersuite-pa.clients6.google.com/$rpc/AppletGenerationService/StreamRunAgentTask');
  xhrBin.send('bin-req');
  xhrBin.readyState = 4;
  xhrBin.status = 200;
  xhrBin._emit('readystatechange');
  assert.equal(emittedEvents.at(-1).signal.phase, 'completed');
  assert.equal(emittedEvents.at(-1).signal.httpStatus, 200);

  // Test C: Rollback switch window.__mcpNetTapMode = 'token_only' suppresses net events while keeping token capture
  const countBefore = emittedEvents.length;
  sandbox.__mcpNetTapMode = 'token_only';
  const xhrTok = new sandbox.XMLHttpRequest();
  xhrTok.open('POST', 'https://alkalimakersuite-pa.clients6.google.com/$rpc/LoadCodeAssistantInteractionHistory');
  xhrTok.send('req');
  xhrTok.readyState = 4;
  xhrTok.status = 200;
  xhrTok.responseText = '["models/gemini-4-hydrogen",null,["16141","133","2000"]]';
  xhrTok._emit('loadend');

  assert.equal(emittedEvents.length, countBefore, 'token_only rollback must suppress net events');
  const usage = JSON.parse(dataset.mcpTokenUsage);
  assert.equal(usage.promptTokens, 18141);
  assert.equal(usage.cachedInputTokens, 2000);

  // Regressions H14a/b/c + RT2: fetch(new URL), URLSearchParams body, overlapping stream guard, pageSeq
  sandbox.__mcpNetTapMode = 'full';
  const beforeUrlTest = emittedEvents.length;
  nextFetchImpl = async () => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this; }, text: async () => 'ok' });
  await sandbox.fetch(
    new URL('https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?bl=1'),
    { method: 'POST', body: new URLSearchParams({ 'f.req': '["models/gemini-4-neon"]' }) },
  );
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(emittedEvents.length >= beforeUrlTest + 2, 'fetch(new URL) must emit request_sent + completed');
  assert.ok(emittedEvents[beforeUrlTest].signal.requestSizeBytes > 0, 'URLSearchParams body must report non-zero requestSizeBytes');
  assert.ok(typeof emittedEvents[beforeUrlTest].signal.pageSeq === 'number' && emittedEvents[beforeUrlTest].signal.pageSeq > 0, 'pageSeq must be emitted');

  // H14c: Overlapping background CodeAssistantOffline completing must NOT overwrite active StreamRunAgentTask phase
  let finishSlow;
  const slowGate = new Promise((r) => { finishSlow = r; });
  nextFetchImpl = async (input) => {
    const u = typeof input === 'string' ? input : input.href;
    if (u.includes('StreamRunAgentTask')) {
      let step = 0;
      return {
        ok: true, status: 200, headers: { get: () => null },
        clone() {
          return {
            body: {
              getReader() {
                return {
                  async read() {
                    if (step === 0) { step++; return { done: false, value: new TextEncoder().encode('chunkA') }; }
                    await slowGate;
                    return { done: true, value: undefined };
                  },
                };
              },
            },
          };
        },
      };
    }
    return { ok: true, status: 200, headers: { get: () => null }, clone() { return this; }, text: async () => 'bg-ok' };
  };
  sandbox.fetch('https://alkalimakersuite-pa.clients6.google.com/$rpc/StreamRunAgentTask', { method: 'POST', body: 'main' });
  await new Promise((r) => setTimeout(r, 20));
  await sandbox.fetch('https://alkalimakersuite-pa.clients6.google.com/$rpc/CodeAssistantOffline', { method: 'POST', body: 'bg' });
  await new Promise((r) => setTimeout(r, 20));
  assert.notEqual(JSON.parse(dataset.mcpNetSignal).phase, 'completed', 'Background RPC completion must not clobber active main stream');
  finishSlow();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(JSON.parse(dataset.mcpNetSignal).phase, 'completed', 'Main stream completion should transition phase to completed');

  // Regressions R2-H3 & R2-H11:
  // 1) estimateThoughtReplyChars must measure structured reply parts, NEVER 200KB wire scaffolding!
  const beforeR2 = emittedEvents.length;
  const xhrRatio = new sandbox.XMLHttpRequest();
  xhrRatio.open('POST', 'https://alkalimakersuite-pa.clients6.google.com/$rpc/AppletGenerationService/StreamRunAgentTask');
  xhrRatio.send('{"model":"models/gemini-4-carbon"}');
  xhrRatio.readyState = 4;
  xhrRatio.status = 200;
  xhrRatio.responseText = `[{"candidates":[{"content":{"parts":[{"text":"${'T'.repeat(500)}","thought":true},{"text":"${'R'.repeat(100)}"}]}}]},{"metadata":"${'X'.repeat(180000)}"}]`;
  xhrRatio._emit('loadend');
  const r2Comp = emittedEvents.slice(beforeR2).find((e) => e.signal.phase === 'completed');
  assert.ok(r2Comp, 'Expected completed signal for R2-H3 test');
  assert.equal(r2Comp.signal.thoughtChars, 500);
  assert.equal(r2Comp.signal.replyChars, 100, 'replyChars must exclude raw wire scaffolding');

  // 2) R2-H11: Stuck StreamRunAgentTask XHR (received progress bytes, never fired readyState=4) MUST finalize
  //    when the next StreamRunAgentTask starts (or on mcp-turn-quiescent) so token ledger never loses turns!
  const beforeStuck = emittedEvents.length;
  const xhrStuck1 = new sandbox.XMLHttpRequest();
  xhrStuck1.open('POST', 'https://alkalimakersuite-pa.clients6.google.com/$rpc/AppletGenerationService/StreamRunAgentTask');
  xhrStuck1.send('{"model":"models/gemini-4-carbon","turn":1}');
  xhrStuck1.readyState = 3;
  xhrStuck1.status = 200;
  xhrStuck1.responseText = '["models/gemini-4-carbon",null,["12000","800","50000"]]';
  xhrStuck1._emit('progress');
  // Next turn starts without xhrStuck1 ever firing load/readyState=4:
  const xhrStuck2 = new sandbox.XMLHttpRequest();
  xhrStuck2.open('POST', 'https://alkalimakersuite-pa.clients6.google.com/$rpc/AppletGenerationService/StreamRunAgentTask');
  xhrStuck2.send('{"model":"models/gemini-4-carbon","turn":2}');
  const stuckEvents = emittedEvents.slice(beforeStuck).map((e) => e.signal);
  const autoComp = stuckEvents.find((s) => s.phase === 'completed');
  assert.ok(autoComp, 'Next StreamRunAgentTask must finalize prior stuck XHR and emit completed');
  assert.equal(autoComp.usage && autoComp.usage.promptTokens, 62000);
  // Clean up xhrStuck2 via mcp-turn-quiescent
  xhrStuck2.readyState = 3;
  xhrStuck2.status = 200;
  xhrStuck2.responseText = 'chunk-for-turn-2';
  xhrStuck2._emit('progress');
  sandbox.dispatchEvent(new MockCustomEvent('mcp-turn-quiescent'));
  assert.equal(emittedEvents.at(-1).signal.phase, 'completed', 'mcp-turn-quiescent must finalize silent stream');

  // 3) Regression v1.4.5: An open readyState===3 stream pausing >4.6s during Deep Think MUST NOT
  //    prematurely emit 'completed' before readyState===4 / mcp-turn-quiescent!
  const xhrThink = new sandbox.XMLHttpRequest();
  xhrThink.open('POST', 'https://alkalimakersuite-pa.clients6.google.com/$rpc/AppletGenerationService/StreamRunAgentTask');
  xhrThink.send('{"model":"models/gemini-4-carbon","turn":3}');
  xhrThink.readyState = 3;
  xhrThink.status = 200;
  xhrThink.responseText = 'initial-thought-header';
  xhrThink._emit('progress');
  await new Promise((r) => setTimeout(r, 4700));
  assert.notEqual(JSON.parse(dataset.mcpNetSignal).phase, 'completed', 'Open readyState===3 stream must not prematurely complete during Deep Think');
  xhrThink.readyState = 4;
  xhrThink.responseText = '["models/gemini-4-carbon",null,["3000","400","240000"]]';
  xhrThink._emit('loadend');
  assert.equal(JSON.parse(dataset.mcpNetSignal).phase, 'completed', 'readyState===4 loadend must complete stream cleanly');
  assert.equal(JSON.parse(dataset.mcpTokenUsage).promptTokens, 243000, 'Real end-of-turn token usage must be captured');
}

// 3. Verify Plan B-5 malformed tool call detector catches <<<function_call_start>>> and JSON array calls
function runPlanB5DetectorTests() {
  const watchdogSrc = fs.readFileSync(path.join(REPO_ROOT, 'extension', 'runtime', 'watchdog.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = watchdogSrc.indexOf('const detectMalformedToolCall=(preEl)=>{');
  const end = watchdogSrc.indexOf('\n  // Lightweight memory slimming:', start);
  assert.ok(start !== -1 && end > start, 'Could not locate detectMalformedToolCall in runtime/watchdog.js');
  const fnCode = watchdogSrc.slice(start, end);

  const ctx = {
    isKnownToolName: (n) => /^webcodex\./.test(String(n || '')),
  };
  vm.runInNewContext(fnCode + '; globalThis.__detect = detectMalformedToolCall;', ctx);
  const makePre = (txt) => ({
    isConnected: true,
    closest: () => null,
    querySelector: () => ({ textContent: txt }),
    textContent: txt,
  });

  const d1 = ctx.__detect(makePre('<<<function_call_start>>>\n{"name":"webcodex.read_files"}'));
  assert.ok(d1 && d1.kind === 'broken_jsonl', 'Should detect <<<function_call_start>>> drift');

  const d2 = ctx.__detect(makePre('[{"name":"webcodex.read_files","arguments":{"project":"p","paths":["a.py"]}}]'));
  assert.ok(d2 && d2.kind === 'wrong_json_wrapper' && d2.toolName === 'webcodex.read_files', 'Should detect fenced JSON array tool call');

  const d3 = ctx.__detect(makePre('print("just normal python code, not a tool call")'));
  assert.equal(d3, null, 'Normal code block must not false-positive');

  // Verify _hasStructuredToolResult does NOT false-positive on MCP instructions prose mentioning <function_result>
  const hStart = WATCHDOG_SRC.indexOf('const _hasStructuredToolResult=(txt)=>{');
  const hEnd = WATCHDOG_SRC.indexOf('};', hStart) + 2;
  assert.ok(hStart !== -1 && hEnd > hStart, 'Could not locate _hasStructuredToolResult');
  const hCode = WATCHDOG_SRC.slice(hStart, hEnd);
  const hCtx = {};
  vm.runInNewContext(hCode + '; globalThis.__hasRes = _hasStructuredToolResult;', hCtx);
  assert.equal(
    hCtx.__hasRes('WEBCODEX RULES: tool call emits {"type":"function_call_start"} and returns <function_result> payload.'),
    false,
    'MCP instructions prose must NOT trigger composerHasResult',
  );
  assert.equal(
    hCtx.__hasRes('<function_result call_id="1">{"ok":true}</function_result>'),
    true,
    'Real structured tool result must trigger composerHasResult',
  );

  // Verify parseSentinel requires standalone line & strips Gemini "后续可用操作" footer
  const pStart = SUP_CONTENT_SRC.indexOf('const parseSentinel=(text)=>{');
  const pEnd = SUP_CONTENT_SRC.indexOf('const readDraft=(adapter)=>{', pStart);
  assert.ok(pStart !== -1 && pEnd > pStart, 'Could not locate parseSentinel');
  const pCode = SUP_CONTENT_SRC.slice(pStart, pEnd);
  const pCtx = {};
  vm.runInNewContext(pCode + '; globalThis.__parseSentinel = parseSentinel;', pCtx);
  assert.equal(
    pCtx.__parseSentinel('请全部完成后输出 [[SUPERVISOR_DONE]] 即可。').sentinel,
    null,
    'Inline prose mentioning [[SUPERVISOR_DONE]] without backticks must NOT trigger DONE',
  );
  assert.equal(
    pCtx.__parseSentinel('All tests pass.\n[[SUPERVISOR_DONE]]\n后续可用操作\n继续优化性能').sentinel,
    'DONE',
    'Standalone [[SUPERVISOR_DONE]] followed by Gemini UI footer must still trigger DONE',
  );
}

// 4. Verify patch_extension.mjs refuses to pollute .supervisor-backups with an already-patched bundle
import { spawnSync } from 'node:child_process';
import os from 'node:os';

function runPristineBackupGuardTest() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-pristine-guard-'));
  try {
    const extDir = path.join(tmpDir, 'fake-ext');
    fs.mkdirSync(path.join(extDir, 'content'), { recursive: true });
    // Write an ALREADY-PATCHED fake bundle (missing Patch 1 anchor, containing __mcpSupervisorHandleCmd)
    fs.writeFileSync(
      path.join(extDir, 'content', 'index.iife.js'),
      'const __mcpSupervisorHandleCmd=()=>{}; /* already patched */',
      'utf8',
    );
    const proc = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'extension', 'patch_extension.mjs'), '--ext-dir', extDir],
      { encoding: 'utf8' },
    );
    assert.notEqual(proc.status, 0, 'patch_extension.mjs must fail when only an already-patched bundle is present');
    assert.match(proc.stderr + proc.stdout, /Pristine Check/i);
    assert.equal(
      fs.existsSync(path.join(extDir, '.supervisor-backups', 'index.iife.js.v0.3.0.bak')),
      false,
      'Must NEVER write an already-patched bundle into .supervisor-backups/*.v0.3.0.bak',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}


async function runV03V04CircuitBreakerAndIssue6Tests() {
  // A) Extract __mcpClampToolResultForDom & __mcpRunInsertSerial from Patch 3a
  const cStart = PATCH_SRC.indexOf('const __mcpClampToolResultForDom=');
  const cEnd = PATCH_SRC.indexOf('let{text:A,mediaFiles:_mcpMediaFiles}', cStart);
  assert.ok(cStart !== -1 && cEnd > cStart, 'Could not locate __mcpClampToolResultForDom in Patch 3a');
  const clampJs = vm.runInNewContext('`' + PATCH_SRC.slice(cStart, cEnd) + '`');
  const win = {};
  vm.runInNewContext(clampJs, { window: win, Promise });
  assert.equal(typeof win.__mcpClampToolResultForDom, 'function');
  assert.equal(typeof win.__mcpRunInsertSerial, 'function');

  const small = 'ok-line\n'.repeat(100);
  assert.equal(win.__mcpClampToolResultForDom(small), small, 'Outputs <= 28672 chars must pass untouched');
  const huge = 'H'.repeat(5000) + 'M'.repeat(35000) + 'T'.repeat(2500);
  const clamped = win.__mcpClampToolResultForDom(huge);
  assert.ok(clamped.length < 10000, '42.5KB output must be clamped well under 28KB');
  assert.ok(clamped.includes('[MCP_DOM_CIRCUIT_BREAKER: clamped 42500 chars > 28672 limit'));
  assert.ok(clamped.startsWith('H'.repeat(5000)) && clamped.endsWith('T'.repeat(2500)));

  // Serial insertion mutex must prevent overlapping concurrent insertText calls
  const trace = [];
  await Promise.all([
    win.__mcpRunInsertSerial(async () => { trace.push('s1'); await new Promise((r) => setTimeout(r, 25)); trace.push('e1'); }),
    win.__mcpRunInsertSerial(async () => { trace.push('s2'); await new Promise((r) => setTimeout(r, 5)); trace.push('e2'); }),
    win.__mcpRunInsertSerial(async () => { trace.push('s3'); trace.push('e3'); }),
  ]);
  assert.deepEqual(trace, ['s1', 'e1', 's2', 'e2', 's3', 'e3'], '__mcpRunInsertSerial must strictly serialize insertions');

  // B) Issue #6: cleanNodeText strips <function_result> & collectTurns marks pure tool-result bubbles as user
  const ctStart = SUP_CONTENT_SRC.indexOf('const cleanNodeText=(node,maxLen,mode)=>{');
  const ctEnd = SUP_CONTENT_SRC.indexOf('\n  const parseSentinel=', ctStart);
  assert.ok(ctStart !== -1 && ctEnd > ctStart, 'Could not locate cleanNodeText/collectTurns');
  const ctJs = SUP_CONTENT_SRC.slice(ctStart, ctEnd);
  const ctCtx = {};
  vm.runInNewContext(ctJs + '; globalThis.__clean = cleanNodeText; globalThis.__collect = collectTurns;', ctCtx);

  const makeBubble = (rawText, classes = ['bubble'], hasFnResultChild = false) => {
    const node = {
      isConnected: true,
      tagName: 'DIV',
      className: classes.join(' '),
      classList: { contains: (c) => classes.includes(c) },
      getAttribute: () => '',
      closest: () => null,
      contains: () => false,
      textContent: rawText,
      querySelector: (sel) => (hasFnResultChild && sel.includes('function-result') ? {} : null),
      querySelectorAll: () => [],
      cloneNode: () => ({
        textContent: rawText,
        querySelectorAll: () => [],
      }),
    };
    return node;
  };
  const foldedBubble = makeBubble('<function_result call_id="1">\n[[SUPERVISOR_DONE]]\n</function_result>', ['bubble'], false);
  assert.equal(ctCtx.__clean(foldedBubble, 1800, 'aistudio_build'), '', 'cleanNodeText must strip raw <function_result> block');
  const mockRoot = {
    querySelectorAll: (sel) => (sel === '.bubble' ? [foldedBubble] : []),
  };
  const collected = ctCtx.__collect(mockRoot, 'aistudio_build', 3);
  const recTurns = collected.recentTurns || collected.turns;
  assert.equal(recTurns.length, 1);
  assert.equal(recTurns[0].role, 'user', 'Pure <function_result> bubble must be classified as user turn, never assistant');

  // C) E-02 & Protected Applet URL helpers in background bridge
  const uStart = SUP_BG_SRC.indexOf('function normalizeSupBuildUrl(rawUrl) {');
  const uEnd = SUP_BG_SRC.indexOf('async function handleSupervisorCmd(cmd)', uStart);
  assert.ok(uStart !== -1 && uEnd > uStart, 'Could not locate normalizeSupBuildUrl');
  const uJs = SUP_BG_SRC.slice(uStart, uEnd);
  const uCtx = { URL };
  vm.runInNewContext(uJs + '; globalThis.__norm = normalizeSupBuildUrl; globalThis.__prot = isProtectedSupAppletUrl;', uCtx);
  const normUrl = uCtx.__norm('https://aistudio.google.com/apps/11111111-2222-3333-4444-555555555555?showPreview=true');
  assert.equal(normUrl.includes('showPreview'), false);
  assert.ok(normUrl.includes('showAssistant=true') && normUrl.includes('showCode=true'));
  assert.equal(uCtx.__prot('https://aistudio.google.com/apps/c076e051-0000-0000-0000-000000000000'), true);
  assert.equal(uCtx.__prot('https://aistudio.google.com/apps/96f9ea4b-0000-0000-0000-000000000000'), true);
  assert.equal(uCtx.__prot(normUrl), false);
}

async function runIssue10To16RegressionTests() {
  // 1. Issue #14: parseSentinel supports tail-anchored inline sentinels while stripping <function_result> & code blocks
  const psStart = SUP_CONTENT_SRC.indexOf('  const parseSentinel=(text)=>{');
  const psEnd = SUP_CONTENT_SRC.indexOf('  const readDraft=(adapter)=>{', psStart);
  assert.ok(psStart !== -1 && psEnd > psStart, 'Could not locate parseSentinel in supervisor_content.js');
  const psCtx = {};
  vm.runInNewContext(SUP_CONTENT_SRC.slice(psStart, psEnd) + '; globalThis.__ps = parseSentinel;', psCtx);
  assert.equal(psCtx.__ps('已完成所有修改并通过回归。[[SUPERVISOR_DONE]]').sentinel, 'DONE');
  const blkInline = psCtx.__ps('当前受阻：缺少测试密钥 [[SUPERVISOR_BLOCKED: missing TEST_KEY]]');
  assert.equal(blkInline.sentinel, 'BLOCKED');
  assert.equal(blkInline.sentinelReason, 'missing TEST_KEY');
  assert.equal(psCtx.__ps('<function_result call_id="9">\n[[SUPERVISOR_DONE]]\n</function_result>\n继续分析中').sentinel, null);
  assert.equal(psCtx.__ps('请勿提前输出 `[[SUPERVISOR_DONE]]` 标记，稍后继续。').sentinel, null);

  // 2. Issue #13: 40KB cumulative turn draft soft cap -> <2KB outline pointer + reset on submit
  const cbStart = PATCH_SRC.indexOf('const __mcpClampToolResultForDom=');
  const cbEnd = PATCH_SRC.indexOf(';let{text:A,mediaFiles:_mcpMediaFiles}=', cbStart);
  assert.ok(cbStart !== -1 && cbEnd > cbStart, 'Could not locate __mcpApplyDraftBudget in patch_extension.mjs');
  const rawBudgetJs = PATCH_SRC.slice(cbStart, cbEnd).replace(/\\\\n/g, '\\n').replace(/\\\\r/g, '\\r').replace(/\\\\s/g, '\\s').replace(/\\\\d/g, '\\d');
  const bCtx = {
    window: { __mcpTurnDraftAcc: 0 },
    document: { visibilityState: 'hidden', querySelector: () => ({ value: '' }) },
  };
  bCtx.globalThis = bCtx;
  vm.runInNewContext(rawBudgetJs, bCtx);
  const chunk22k = '# Section Alpha\nexport function alphaCore() {}\n' + 'a'.repeat(22000);
  const firstOut = bCtx.window.__mcpApplyDraftBudget(chunk22k);
  assert.equal(firstOut.length, chunk22k.length, 'First 22KB chunk under 40KB soft cap passes intact');
  const secondOut = bCtx.window.__mcpApplyDraftBudget(chunk22k);
  assert.ok(secondOut.includes('[MCP_DRAFT_BUDGET_POINTER:'), 'Second 22KB chunk exceeding 40KB must convert to outline pointer');
  assert.ok(secondOut.length < 2048, `Outline pointer must be <2KB, got ${secondOut.length}`);
  assert.ok(secondOut.includes('alphaCore'), 'Outline pointer must preserve symbol anchor');

  // 3. Issue #10, #13, #15, #16 static + structural invariants across watchdog, supervisor_content, and patch_extension
  assert.ok(PATCH_SRC.includes('Patch 11a') && PATCH_SRC.includes('arrow_upward'), 'Issue #10 upward-arrow send button selector missing');
  assert.ok(PATCH_SRC.includes('Math.min(o,750)') && PATCH_SRC.includes('Math.min(650,280+'), 'Issue #13 sub-second auto-submit / <750ms fallback missing');
  assert.ok(PATCH_SRC.includes('claimInvocationDelivery(_dedupKey)') && PATCH_SRC.includes('turnSessionId'), 'Issue #15 (turnSessionId, callId) dedup missing');
  assert.ok(WATCHDOG_SRC.includes('_reconcileExecCounters') && WATCHDOG_SRC.includes('aria-disabled'), 'Issue #16 watchdog counter self-heal & disabled stop filter missing');
  assert.ok(WATCHDOG_SRC.includes('Math.max(4500,') && WATCHDOG_SRC.includes('Math.max(5500,'), 'Issue #13 tightened Plan B dwell times missing');
  assert.ok(SUP_CONTENT_SRC.includes('else if(!stopVisible&&(pendingInsertButtons>0||composerHasResult))state="waiting_insert"'), 'Issue #16 waiting_insert priority over stale busy missing');
  assert.ok(SUP_CONTENT_SRC.includes('submitted_stuck_draft'), 'Issue #10 plain stuck draft rescue missing');
}

await runNetTapVmTests();
runPlanB5DetectorTests();
runPristineBackupGuardTest();
await runV03V04CircuitBreakerAndIssue6Tests();
await runIssue10To16RegressionTests();
console.log('ALL EXTENSION NETWORK TAP, PLAN B-5, ISSUE #10-#16 & PRISTINE GUARD VM TESTS PASSED (7/7)!');
