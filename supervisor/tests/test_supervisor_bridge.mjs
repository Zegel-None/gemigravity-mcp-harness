import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SIBLING_EXT_DIR = path.resolve(__TEST_DIR, '..', '..', '..', '_tools', 'mcp-superassistant-g');

function parseArg(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const eq = process.argv.find((a) => a.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : '';
}

const extDir = parseArg('--ext-dir') || process.env.MCP_EXT_DIR || (fs.existsSync(path.join(DEFAULT_SIBLING_EXT_DIR, 'content', 'index.iife.js')) ? DEFAULT_SIBLING_EXT_DIR : '');
if (!extDir) {
  console.error('Usage: node tests/test_supervisor_bridge.mjs --ext-dir <path-to-patched-MCP-SuperAssistant-G>');
  console.error('   or: MCP_EXT_DIR=<path> node tests/test_supervisor_bridge.mjs');
  process.exit(1);
}

const CS_PATH = path.join(path.resolve(extDir), 'content', 'index.iife.js');
const BG_PATH = path.join(path.resolve(extDir), 'background.js');

const cs = fs.readFileSync(CS_PATH, 'utf8');
const bg = fs.readFileSync(BG_PATH, 'utf8');

// 1. Verify key anchors exist in patched bundles (including ATP backward compatibility)
assert.ok(cs.includes('else if(o.type==="atp:inject")'), 'ATP inject handler preserved in content script');
assert.ok(cs.includes('else if(o.type==="supervisor:cmd")'), 'Supervisor handler installed in content script');
assert.ok(bg.includes('evt === "atp_inject"'), 'ATP SSE branch preserved in background.js');
assert.ok(bg.includes('evt === "supervisor_cmd"'), 'Supervisor SSE branch installed in background.js');

// 2. Extract the real __mcpSupervisorHandleCmd function directly from the patched content script
const startMarker = 'const __mcpSupervisorHandleCmd=async(action,payload)=>{';
const endMarker = '\nconst __mcpInitWatchdog=()=>{';
const sIdx = cs.indexOf(startMarker);
const eIdx = cs.indexOf(endMarker, sIdx);
assert.ok(sIdx !== -1 && eIdx > sIdx, 'Could not locate __mcpSupervisorHandleCmd in patched bundle');
const fnSource = cs.slice(sIdx, eIdx) + '\n;globalThis.__testHandle = __mcpSupervisorHandleCmd;';

// Minimal DOM mock supporting querySelector/querySelectorAll/cloneNode/compareDocumentPosition
class MockEl {
  constructor(tag, attrs = {}, text = '', children = []) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.className = attrs.class || '';
    this.classList = {
      contains: (c) => this.className.split(/\s+/).includes(c),
      add: (c) => { if (!this.classList.contains(c)) this.className = (this.className + ' ' + c).trim(); },
    };
    this.isConnected = true;
    this.hidden = false;
    this.disabled = Boolean(attrs.disabled);
    this._text = text;
    this.children = [];
    this.parent = null;
    this.clicked = 0;
    for (const ch of children) this.appendChild(ch);
  }
  appendChild(ch) { ch.parent = this; this.children.push(ch); return ch; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  getAttribute(k) { return k in this.attrs ? String(this.attrs[k]) : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur._matchesAny(sel)) return cur;
      cur = cur.parent;
    }
    return null;
  }
  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this);
    this.isConnected = false;
  }
  cloneNode(deep) {
    const copy = new MockEl(this.tagName, { ...this.attrs, class: this.className }, this._text, []);
    if (deep) for (const c of this.children) copy.appendChild(c.cloneNode(true));
    return copy;
  }
  click() { this.clicked++; }
  _matchesSingle(s) {
    s = s.trim();
    if (!s) return false;
    if (s.includes(' ')) {
      const parts = s.split(/\s+/);
      const tail = parts[parts.length - 1];
      if (!this._matchesSingle(tail)) return false;
      let p = this.parent;
      while (p) {
        if (p._matchesSingle(parts[0])) return true;
        p = p.parent;
      }
      return false;
    }
    if (s.startsWith('#')) return this.attrs.id === s.slice(1);
    if (s.startsWith('.')) {
      return s.slice(1).split('.').every(c => this.classList.contains(c));
    }
    if (s.startsWith('[')) {
      const m = s.match(/^\[([^=\]]+)(?:="([^"]+)")?\]$/);
      if (!m) return false;
      const val = this.getAttribute(m[1]);
      return m[2] === undefined ? val !== null : val === m[2];
    }
    const tagAttr = s.match(/^([a-z0-9-]+)\[([^=\]]+)(?:="([^"]+)")?\]$/i);
    if (tagAttr) {
      if (tagAttr[1].toUpperCase() !== this.tagName) return false;
      const val = this.getAttribute(tagAttr[2]);
      return tagAttr[3] === undefined ? val !== null : val === tagAttr[3];
    }
    const dotParts = s.split('.');
    if (dotParts[0].toUpperCase() !== this.tagName) return false;
    return dotParts.slice(1).every(c => this.classList.contains(c));
  }
  _matchesAny(sel) {
    return sel.split(',').some(part => this._matchesSingle(part));
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (ch._matchesAny(sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  compareDocumentPosition(other) {
    // Simple tree-order check via root walk
    let root = this;
    while (root.parent) root = root.parent;
    const order = [];
    const walk = (n) => { order.push(n); for (const c of n.children) walk(c); };
    walk(root);
    return order.indexOf(other) > order.indexOf(this) ? 4 : 2;
  }
}

function makeSandbox({ siteMode = 'aistudio_build', draft = '', turns = [], stopBtn = null, pendingCards = [] }) {
  const root = new MockEl('div', { id: 'root' });
  const chat = new MockEl(siteMode === 'gemini' ? 'chat-window' : (siteMode === 'aistudio_prompts' ? 'ms-autoscroll-container' : 'ms-code-assistant-chat'));
  root.appendChild(chat);
  for (const t of turns) chat.appendChild(t);
  for (const c of pendingCards) chat.appendChild(c);

  const calls = { insertText: [], submitForm: [], od: 0, markActivity: [], tick: 0, dismissAlert: 0 };
  const adapter = {
    name: siteMode === 'gemini' ? 'GeminiAdapter' : 'AIStudioAdapter',
    captureComposerSnapshot: () => ({ draft }),
    insertText: async (text, opts) => { calls.insertText.push({ text, opts }); return true; },
    submitForm: async (opts) => { calls.submitForm.push(opts); return true; },
    findVisibleStopControl: () => stopBtn,
  };

  const sandbox = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: {
      href: siteMode === 'gemini' ? 'https://gemini.google.com/app/abc' : (siteMode === 'aistudio_prompts' ? 'https://aistudio.google.com/prompts/new_chat' : 'https://aistudio.google.com/apps/test123'),
      pathname: siteMode === 'gemini' ? '/app/abc' : (siteMode === 'aistudio_prompts' ? '/prompts/new_chat' : '/apps/test123'),
    },
    document: {
      title: siteMode === 'gemini' ? 'Gemini Test' : 'Build Test',
      querySelector: (sel) => root.querySelector(sel),
      querySelectorAll: (sel) => root.querySelectorAll(sel),
      getElementsByTagName: () => root.querySelectorAll('*').length ? new Array(120) : new Array(120),
      dispatchEvent: () => {},
    },
    window: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      __mcpExecPending: 0,
      __mcpWatchdog: {
        getStatus: () => ({ version: 'plan-b-v3', busy: false, idleMs: 2000, consecutiveFormatNudges: 0, idleNotified: false }),
        markActivity: (r) => calls.markActivity.push(r),
        tick: async () => { calls.tick++; },
        dismissAlert: () => { calls.dismissAlert++; },
      },
    },
    Rn: { getState: () => ({ getActiveAdapter: () => ({ instance: adapter }) }) },
    _n: { getState: () => ({ status: 'connected' }) },
    an: { getState: () => ({ mcpEnabled: true, preferences: { autoExecute: true, autoInsert: true, autoSubmit: true } }) },
    ve: { flushing: false, chips: [] },
    yw: () => '<system>MOCK MCP INSTRUCTIONS</system>',
    Ve: () => 'MCP Instructions',
    $e: () => siteMode === 'gemini',
    pr: () => siteMode === 'aistudio_build',
    Ir: () => siteMode !== 'gemini',
    Qn: () => siteMode === 'aistudio_build',
    od: () => { calls.od++; },
    _d: () => Boolean(stopBtn),
    setTimeout,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    File: class MockFile { constructor(parts, name, opts) { this.name = name; this.type = opts?.type; } },
    HTMLTextAreaElement: { prototype: {} },
    Event: class MockEvent { constructor(t) { this.type = t; } },
    KeyboardEvent: class MockKeyboardEvent { constructor(type, opts) { this.type = type; this.key = opts && opts.key; } },
  };
  vm.createContext(sandbox);
  vm.runInContext(fnSource, sandbox);
  return { handle: sandbox.__testHandle, calls, root, sandbox, adapter };
}

// Test A: AI Studio Build inspect + sentinel parsing
{
  const uTurn = new MockEl('ms-chat-turn', { 'data-turn-role': 'user' }, 'Implement feature X');
  const aTurn = new MockEl('ms-chat-turn', { 'data-turn-role': 'model' }, 'All tests pass.\n[[SUPERVISOR_DONE]]');
  const { handle } = makeSandbox({ siteMode: 'aistudio_build', turns: [uTurn, aTurn] });
  const res = await handle('inspect', { recentTurns: 3 });
  assert.equal(res.ok, true);
  assert.equal(res.channelMode, 'aistudio_build_app');
  assert.equal(res.state, 'idle');
  assert.equal(res.mcpConnected, true);
  assert.equal(res.sentinel, 'DONE');
  assert.equal(res.turnCount, 2);
  assert.ok(res.lastAssistantReply.includes('All tests pass.'));
}

// Test B: Human draft protection refuses overwrite when draft is non-empty
{
  const { handle, calls } = makeSandbox({ siteMode: 'gemini', draft: 'User is typing...' });
  const res = await handle('dispatch', { prompt: 'Hello Gemini' });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'composer_has_user_draft');
  assert.equal(calls.insertText.length, 0);
}

// Test C: Fresh AI Studio Build dispatch atomically merges yw() instructions + prompt into 1 insertText call, calls od() and submitForm()
{
  const { handle, calls } = makeSandbox({ siteMode: 'aistudio_build', turns: [] });
  const res = await handle('dispatch', { prompt: 'Build end to end', injectInstructions: 'auto' });
  assert.equal(res.ok, true);
  assert.equal(res.instructionsInjected, true);
  assert.equal(res.submitted, true);
  assert.equal(calls.insertText.length, 1);
  assert.ok(calls.insertText[0].text.includes('<system>MOCK MCP INSTRUCTIONS</system>'));
  assert.ok(calls.insertText[0].text.includes('Build end to end'));
  assert.equal(calls.od, 1);
  assert.equal(calls.submitForm.length, 1);
  assert.deepEqual(calls.markActivity, ['supervisor-dispatch']);
}

// Test C2: Fresh AI Studio Prompts dispatch uses 2 insertText calls (chip instructions + prompt body)
{
  const { handle, calls } = makeSandbox({ siteMode: 'aistudio_prompts', turns: [] });
  const res = await handle('dispatch', { prompt: 'Analyze prompt flow', injectInstructions: 'auto' });
  assert.equal(res.ok, true);
  assert.equal(res.instructionsInjected, true);
  assert.equal(res.submitted, true);
  assert.equal(calls.insertText.length, 2);
  assert.equal(calls.insertText[0].opts.source, 'instructions');
  assert.equal(calls.insertText[0].text, '<system>MOCK MCP INSTRUCTIONS</system>');
  assert.equal(calls.insertText[1].text, 'Analyze prompt flow');
  assert.equal(calls.od, 0);
  assert.equal(calls.submitForm.length, 1);
}

// Test D: Intervene rescue clicks stalled execute button & stop clicks native Stop button
{
  const execBtn = new MockEl('button', { class: 'execute-button' }, 'Run');
  const card = new MockEl('div', { class: 'function-block' }, '', [execBtn]);
  const stopBtn = new MockEl('button', { class: 'stop-button', 'aria-label': 'Stop' }, 'Stop');
  const { handle } = makeSandbox({ siteMode: 'aistudio_build', pendingCards: [card], stopBtn });

  const rescueRes = await handle('intervene', { interveneAction: 'rescue' });
  assert.equal(rescueRes.ok, true);
  assert.equal(rescueRes.rescueAction, 'clicked_execute_buttons');
  assert.equal(execBtn.clicked, 1);
  assert.equal(execBtn.getAttribute('data-mcp-watchdog-exec'), '1');

  const stopRes = await handle('intervene', { interveneAction: 'stop' });
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.stopped, true);
  assert.equal(stopBtn.clicked, 1);
}

// Test E: Real AI Studio Build .bubble DOM with .function-result-container & backticked prompt sentinel
{
  const userBubble = new MockEl('div', { class: 'bubble user' }, '请完成任务并附 `[[SUPERVISOR_DONE]]`');
  const toolResult = new MockEl('div', { class: 'function-result-container' }, '<function_result>ok</function_result>');
  const resultBubble = new MockEl('div', { class: 'bubble user' }, '', [toolResult]);
  const asstBlock = new MockEl('div', { class: 'function-block exec-success' }, 'webcodex.list_projects');
  const asstBubble = new MockEl('div', { class: 'bubble' }, '当前本地共发现 3 个在线项目。\n[[SUPERVISOR_DONE]]', [asstBlock]);

  // Before assistant replies: user prompt's backticked sentinel MUST NOT trigger false DONE
  const { handle: handlePre } = makeSandbox({ siteMode: 'aistudio_build', turns: [userBubble] });
  const preRes = await handlePre('inspect', { recentTurns: 3 });
  assert.equal(preRes.sentinel, null, 'User prompt must not trigger false DONE sentinel');
  assert.equal(preRes.lastAssistantReply, '');

  // After assistant replies alongside .function-result-container: MUST extract reply and DONE
  const { handle: handlePost } = makeSandbox({ siteMode: 'aistudio_build', turns: [userBubble, resultBubble, asstBubble] });
  const postRes = await handlePost('inspect', { recentTurns: 4 });
  assert.equal(postRes.ok, true);
  assert.equal(postRes.sentinel, 'DONE');
  assert.ok(postRes.lastAssistantReply.includes('3 个在线项目'));
  assert.equal(postRes.recentTurns.filter(t => t.role === 'assistant').length, 1);
}

// Test F: Gemini UI chrome stripping (cdk-visually-hidden, model-thoughts, dynamic followup heading)
{
  const sr = new MockEl('h2', { class: 'cdk-visually-hidden' }, 'Gemini 说');
  const thoughts = new MockEl('model-thoughts', {}, 'internal chain of thought');
  const mResp = new MockEl('model-response', {}, '终验净文本直连通过。 终验通过后，您可以继续：', [sr, thoughts]);
  const { handle } = makeSandbox({ siteMode: 'gemini', turns: [mResp] });
  const res = await handle('inspect', { recentTurns: 2 });
  assert.equal(res.lastAssistantReply, '终验净文本直连通过。');
}

// Test G: AI Studio Build custom_instructions (get + set + Save changes + close, and Gemini guard)
{
  const ta = new MockEl('textarea', { id: 'custom-si-textarea', class: 'custom-system-instructions-textarea', placeholder: '// An example instruction set for a model' }, '');
  ta.value = 'old rules';
  ta.focus = () => {};
  const saveBtn = new MockEl('button', { disabled: true }, 'Save changes');
  const closeBtn = new MockEl('button', { 'aria-label': '关闭面板' }, '×');
  ta.dispatchEvent = (ev) => { if (ev && ev.type === 'input') saveBtn.disabled = false; };
  const dialog = new MockEl('mat-dialog-container', { role: 'dialog' }, '指令', [ta, saveBtn, closeBtn]);
  const rootBox = makeSandbox({ siteMode: 'aistudio_build', turns: [] });
  // Attach dialog directly outside ms-code-assistant-chat by mounting it on root
  const diagRoot = new MockEl('div', { id: 'root' }, '', [dialog]);
  // Verify get + set in a clean sandbox where dialog is top-level sibling of chat
  const gemBox = makeSandbox({ siteMode: 'gemini', turns: [] });
  const gemRes = await gemBox.handle('custom_instructions', { mode: 'get' });
  assert.equal(gemRes.ok, false);
  assert.equal(gemRes.error, 'only_supported_on_aistudio_build');

  // Build dedicated sandbox with top-level dialog sibling (not inside ms-code-assistant-chat)
  const sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://aistudio.google.com/apps/abc', pathname: '/apps/abc' },
    document: {
      title: 'Build',
      querySelector: (s) => diagRoot.querySelector(s),
      querySelectorAll: (s) => diagRoot.querySelectorAll(s),
      getElementsByTagName: () => new Array(100),
    },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    pr: () => true, $e: () => false, Ir: () => true,
    setTimeout,
    HTMLTextAreaElement: { prototype: {} },
    Event: class MockEvent { constructor(t) { this.type = t; } },
  };
  vm.createContext(sb);
  vm.runInContext(fnSource, sb);
  const gRes = await sb.__testHandle('custom_instructions', { mode: 'get' });
  assert.equal(gRes.ok, true);
  assert.equal(gRes.instructions, 'old rules');
  const sRes = await sb.__testHandle('custom_instructions', { mode: 'set', instructions: '=== UNIVERSAL ===\nNEW RULES' });
  assert.equal(sRes.ok, true);
  assert.equal(sRes.saved, true);
  assert.equal(ta.value, '=== UNIVERSAL ===\nNEW RULES');
  assert.equal(saveBtn.clicked, 1);
  assert.ok(closeBtn.clicked >= 1);
  assert.ok(rootBox.handle);

  // Test G2: Settings dialog opens on Integrations tab -> auto-clicks 'Chat' tab -> finds Custom instructions
  const gear2 = new MockEl('button', { 'aria-label': '设置' }, '');
  const chatTab2 = new MockEl('button', {}, 'Chat');
  const row2 = new MockEl('button', { 'aria-label': 'View or modify system instructions' }, 'Custom instructions');
  const ta2 = new MockEl('textarea', { id: 'custom-si-textarea' }, '');
  ta2.value = 'old2';
  ta2.focus = () => {};
  const close2 = new MockEl('button', { 'aria-label': '关闭面板' }, '×');
  const dlg2 = new MockEl('mat-dialog-container', { role: 'dialog' }, 'Integrations', [chatTab2, close2]);
  const root2 = new MockEl('div', { id: 'root' }, '', [gear2]);
  gear2.click = () => { gear2.clicked++; if (!root2.children.includes(dlg2)) root2.appendChild(dlg2); };
  chatTab2.click = () => { chatTab2.clicked++; if (!dlg2.children.includes(row2)) dlg2.appendChild(row2); };
  row2.click = () => { row2.clicked++; if (!dlg2.children.includes(ta2)) dlg2.appendChild(ta2); };
  close2.click = () => { close2.clicked++; dlg2.remove(); };
  const sb2 = { ...sb, document: { title: 'Build', querySelector: (s) => root2.querySelector(s), querySelectorAll: (s) => root2.querySelectorAll(s), getElementsByTagName: () => new Array(100) } };
  vm.createContext(sb2);
  vm.runInContext(fnSource, sb2);
  const gRes2 = await sb2.__testHandle('custom_instructions', { mode: 'get' });
  assert.equal(gRes2.ok, true);
  assert.equal(gRes2.instructions, 'old2');
  assert.equal(chatTab2.clicked, 1);
}

// Test H: Gemini native '+' menu tool selection (real .gem-menu / .submenu-gem-menu + decoy 主菜单 guard) + start_research intervene
{
  const decoyMainMenuBtn = new MockEl('button', { 'aria-label': '主菜单' }, '菜单');
  const plusBtn = new MockEl('button', { 'aria-label': '上传和工具' }, '');
  const moreItem = new MockEl('div', { class: 'gem-menu-item', role: 'menuitem' }, '更多工具');
  const drItem = new MockEl('div', { class: 'gem-menu-item', role: 'menuitem' }, 'Deep Research');
  const canvasItem = new MockEl('div', { class: 'gem-menu-item', role: 'menuitem' }, 'Canvas');
  const startBtn = new MockEl('button', {}, '开始研究');
  const menuPanel = new MockEl('div', { id: 'ng-menu-a34607-7', class: 'gem-menu ng-star-inserted opening-upward', role: 'menu' }, '');
  const subPanel = new MockEl('div', { id: 'ng-menu-a34607-9', class: 'gem-menu submenu-gem-menu opening-upward', role: 'menu' }, '');
  const root = new MockEl('div', { id: 'root' }, '', [decoyMainMenuBtn, plusBtn, menuPanel, subPanel, startBtn]);
  plusBtn.click = () => { plusBtn.clicked++; menuPanel.appendChild(moreItem); };
  moreItem.click = () => { moreItem.clicked++; subPanel.appendChild(drItem); subPanel.appendChild(canvasItem); };

  const adapter = {
    name: 'GeminiAdapter',
    captureComposerSnapshot: () => ({ draft: '' }),
    insertText: async () => true,
    submitForm: async () => true,
  };
  const sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://gemini.google.com/app/test', pathname: '/app/test' },
    document: {
      title: 'Gemini',
      querySelector: (s) => root.querySelector(s),
      querySelectorAll: (s) => root.querySelectorAll(s),
      getElementsByTagName: () => new Array(100),
      dispatchEvent: () => {},
    },
    window: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      __mcpWatchdog: { getStatus: () => ({ busy: false }), markActivity: () => {} },
    },
    Rn: { getState: () => ({ getActiveAdapter: () => ({ instance: adapter }) }) },
    _n: { getState: () => ({ status: 'connected' }) },
    an: { getState: () => ({ mcpEnabled: true, preferences: {} }) },
    ve: { flushing: false, chips: [] },
    $e: () => true, pr: () => false, Ir: () => false, Qn: () => false,
    MouseEvent: class MockMouseEvent { constructor(t) { this.type = t; } },
    KeyboardEvent: class MockKeyEvent { constructor(t) { this.type = t; } },
    setTimeout,
  };
  vm.createContext(sb);
  vm.runInContext(fnSource, sb);

  const dispRes = await sb.__testHandle('dispatch', { prompt: 'Research topic X', geminiTool: 'deep_research', geminiMode: 'keep', injectInstructions: 'never' });
  assert.equal(dispRes.ok, true);
  assert.equal(dispRes.geminiToolSelected, true);
  assert.equal(decoyMainMenuBtn.clicked, 0, 'Must never click top-left 主菜单 hamburger button');
  assert.equal(plusBtn.clicked, 1);
  assert.equal(moreItem.clicked, 1);
  assert.equal(drItem.clicked, 1);

  const srRes = await sb.__testHandle('intervene', { interveneAction: 'start_research' });
  assert.equal(srRes.ok, true);
  assert.equal(srRes.started, true);
  assert.equal(startBtn.clicked, 1);
}

// Test I: AI Studio Build 'Enter your environment variable to continue' prompt detection
{
  const secretInp = new MockEl('input', { placeholder: 'Secret value', type: 'password' }, '');
  const applyBtn = new MockEl('button', {}, 'Apply');
  const envCard = new MockEl('div', { class: 'env-var-prompt' }, 'Enter your environment variable to continue\n名称 HARNESS_API_TOKEN Value ', [secretInp, applyBtn]);
  const { handle } = makeSandbox({ siteMode: 'aistudio_build', turns: [envCard] });
  const res = await handle('inspect', { recentTurns: 2 });
  assert.equal(res.ok, true);
  assert.equal(res.envVarRequired, true);
  assert.equal(res.state, 'env_var_required');
  assert.ok(res.envVarNames.includes('HARNESS_API_TOKEN'));
}

// Test J: Generation mode / model mode switching (AI Studio Build /apps landing "Default mode" auto-Max + old-app Max guard & Gemini Neon->Deep Think)
{
  // Build (/apps landing): "Default mode" button + auto thinkingLevel -> automatically switches to Max
  const lvlBtn = new MockEl('button', {}, 'Default mode');
  const maxBtn = new MockEl('button', {}, 'MAX');
  const slider = new MockEl('input', { type: 'range', min: '0', max: '2' }, '');
  slider.value = '0';
  slider.min = '0';
  slider.max = '2';
  maxBtn.click = () => { maxBtn.clicked++; slider.value = '2'; lvlBtn._text = 'Max mode'; };
  const overlay = new MockEl('div', { class: 'cdk-overlay-pane' }, '');
  const bRoot = new MockEl('div', { id: 'root' }, '', [lvlBtn, overlay]);
  lvlBtn.click = () => { lvlBtn.clicked++; if (!overlay.children.length) { overlay.appendChild(maxBtn); overlay.appendChild(slider); } };
  const bAdapter = { name: 'AIStudioAdapter', captureComposerSnapshot: () => ({ draft: '' }), insertText: async () => true, submitForm: async () => true };
  const sbB = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://aistudio.google.com/apps', pathname: '/apps' },
    document: { title: 'Build', querySelector: (s) => bRoot.querySelector(s), querySelectorAll: (s) => bRoot.querySelectorAll(s), getElementsByTagName: () => new Array(100), dispatchEvent: () => {} },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }), __mcpWatchdog: { getStatus: () => ({ busy: false }), markActivity: () => {} } },
    Rn: { getState: () => ({ getActiveAdapter: () => ({ instance: bAdapter }) }) },
    _n: { getState: () => ({ status: 'connected' }) },
    an: { getState: () => ({ mcpEnabled: true, preferences: {} }) },
    ve: { flushing: false, chips: [] },
    pr: () => true, $e: () => false, Ir: () => true, Qn: () => false,
    Event: class MockEvent { constructor(t) { this.type = t; } },
    KeyboardEvent: class MockKeyEvent { constructor(t) { this.type = t; } },
    setTimeout,
  };
  vm.createContext(sbB);
  vm.runInContext(fnSource, sbB);
  const bAutoRes = await sbB.__testHandle('dispatch', { prompt: 'Light edit', thinkingLevel: 'auto', injectInstructions: 'never', autoSubmit: false });
  assert.equal(bAutoRes.thinkingLevelChanged, false, 'I-08: thinkingLevel=auto must preserve current page level');
  const bRes = await sbB.__testHandle('dispatch', { prompt: 'Heavy refactor', thinkingLevel: 'max', injectInstructions: 'never', forceOverwriteDraft: true });
  assert.equal(bRes.ok, true);
  assert.equal(bRes.thinkingLevelChanged, true);
  assert.equal(maxBtn.clicked, 1);
  assert.equal(slider.value, '2');

  // Build (existing non-Max app): .mode-callout guard returns max_mode_requires_new_app_or_remix
  const lvlBtn2 = new MockEl('button', {}, '默认');
  const callout = new MockEl('div', { class: 'mode-callout' }, 'Max mode is only available in new apps. Remix this app to activate Max mode.');
  const overlay2 = new MockEl('div', { class: 'cdk-overlay-pane' }, '');
  const bRoot2 = new MockEl('div', { id: 'root' }, '', [lvlBtn2, overlay2]);
  lvlBtn2.click = () => { lvlBtn2.clicked++; if (!overlay2.children.length) overlay2.appendChild(callout); };
  const sbB2 = { ...sbB, location: { href: 'https://aistudio.google.com/apps/abc123', pathname: '/apps/abc123' }, document: { title: 'Build', querySelector: (s) => bRoot2.querySelector(s), querySelectorAll: (s) => bRoot2.querySelectorAll(s), getElementsByTagName: () => new Array(100), dispatchEvent: () => {} } };
  vm.createContext(sbB2);
  vm.runInContext(fnSource, sbB2);
  const bRes2 = await sbB2.__testHandle('dispatch', { prompt: 'Try max on old app', thinkingLevel: 'max', injectInstructions: 'never' });
  assert.equal(bRes2.ok, true);
  assert.equal(bRes2.thinkingLevelChanged, false);
  assert.equal(bRes2.thinkingLevelWarning, 'max_mode_requires_new_app_or_remix');

  // Gemini: Neon -> Deep Think
  const modeBtn = new MockEl('button', { 'aria-label': '打开模式选择器，当前模式为“Gemini Neon”' }, 'Gemini Neon');
  const dtOpt = new MockEl('div', { class: 'gem-menu-item', role: 'menuitem' }, 'Deep Think');
  const gMenu = new MockEl('div', { class: 'gem-menu', role: 'menu' }, '');
  const gRoot = new MockEl('div', { id: 'root' }, '', [modeBtn, gMenu]);
  modeBtn.click = () => { modeBtn.clicked++; gMenu.appendChild(dtOpt); };
  const gAdapter = { name: 'GeminiAdapter', captureComposerSnapshot: () => ({ draft: '' }), insertText: async () => true, submitForm: async () => true };
  const sbG = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://gemini.google.com/app/1', pathname: '/app/1' },
    document: { title: 'Gemini', querySelector: (s) => gRoot.querySelector(s), querySelectorAll: (s) => gRoot.querySelectorAll(s), getElementsByTagName: () => new Array(100), dispatchEvent: () => {} },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }), __mcpWatchdog: { getStatus: () => ({ busy: false }), markActivity: () => {} } },
    Rn: { getState: () => ({ getActiveAdapter: () => ({ instance: gAdapter }) }) },
    _n: { getState: () => ({ status: 'connected' }) },
    an: { getState: () => ({ mcpEnabled: true, preferences: {} }) },
    ve: { flushing: false, chips: [] },
    pr: () => false, $e: () => true, Ir: () => false, Qn: () => false,
    KeyboardEvent: class MockKeyEvent { constructor(t) { this.type = t; } },
    setTimeout,
  };
  vm.createContext(sbG);
  vm.runInContext(fnSource, sbG);
  const gRes = await sbG.__testHandle('dispatch', { prompt: 'Hard math problem', thinkingLevel: 'deep_think', geminiMode: 'keep', injectInstructions: 'never' });
  assert.equal(gRes.ok, true);
  assert.equal(gRes.thinkingLevelChanged, true);
  assert.equal(dtOpt.clicked, 1);
}

// Test K: Gemini extract_media (Canvas HTML + generated data-URL image)
{
  const canvasPanel = new MockEl('immersive-panel', {}, '<!DOCTYPE html><html><body><h1>Demo</h1></body></html>');
  const genImg = new MockEl('img', { src: 'data:image/png;base64,iVBORw0KGgo=' }, '');
  genImg.naturalWidth = 1024;
  genImg.naturalHeight = 1024;
  const resp = new MockEl('model-response', {}, 'Here is your image', [genImg]);
  const root = new MockEl('div', { id: 'root' }, '', [canvasPanel, resp]);
  const sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://gemini.google.com/app/media', pathname: '/app/media' },
    document: { title: 'Gemini', querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s), getElementsByTagName: () => new Array(50) },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    $e: () => true, pr: () => false, Ir: () => false,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    setTimeout,
  };
  vm.createContext(sb);
  vm.runInContext(fnSource, sb);
  const mRes = await sb.__testHandle('extract_media', { includeCanvas: true, maxItems: 4 });
  assert.equal(mRes.ok, true);
  assert.equal(mRes.count, 2);
  assert.equal(mRes.items[0].kind, 'canvas');
  assert.equal(mRes.items[0].fileName, 'canvas_export.html');
  assert.equal(mRes.items[1].kind, 'image');
  assert.equal(mRes.items[1].dataBase64, 'iVBORw0KGgo=');
}

// ---------- Test 12: /apps landing readDraft reads contenteditable even with empty textarea earlier in DOM ----------
{
  const hiddenTa = new MockEl('textarea', {}, '');
  hiddenTa.value = '';
  const ce = new MockEl('div', { role: 'textbox', contenteditable: 'true' }, 'Reply with READY');
  ce.innerText = 'Reply with READY';
  const form = new MockEl('ms-applet-generator-form', {}, '', [ce]);
  const root = new MockEl('div', { id: 'root' }, '', [hiddenTa, form]);
  const sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://aistudio.google.com/apps?showPreview=true', pathname: '/apps' },
    document: { title: 'Build | Google AI Studio', querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s), getElementsByTagName: () => new Array(100) },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    $e: () => false, pr: () => true, Ir: () => true,
    xa: () => ce,
    setTimeout,
  };
  vm.createContext(sb);
  vm.runInContext(fnSource, sb);
  const snap = await sb.__testHandle('inspect', {});
  assert.equal(snap.ok, true);
  assert.equal(snap.channelMode, 'aistudio_build_landing');
  assert.equal(snap.composerDraftLen, 'Reply with READY'.length);
}

// ---------- Test 13: /apps landing dispatch rejects when Send does not navigate or clear draft (CreateApplet 429) ----------
{
  const ce = new MockEl('div', { role: 'textbox', contenteditable: 'true' }, '');
  ce.innerText = '';
  const form = new MockEl('ms-applet-generator-form', {}, '', [ce]);
  const root = new MockEl('div', { id: 'root' }, '', [form]);
  let marked = false;
  const mockAdapter = {
    insertText: async (txt) => { ce.innerText = txt; return true; },
    submitForm: async () => true, // simulates clicking Send while CreateApplet returns 429 silently
  };
  const sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://aistudio.google.com/apps?showPreview=true', pathname: '/apps' },
    document: { title: 'Build | Google AI Studio', querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s), getElementsByTagName: () => new Array(100) },
    window: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      __mcpWatchdog: { markActivity: () => { marked = true; }, getStatus: () => ({ idleNotified: false, busy: false }) },
    },
    $e: () => false, pr: () => true, Ir: () => true,
    xa: () => ce,
    Rn: { getState: () => ({ getActiveAdapter: () => ({ instance: mockAdapter }) }) },
    setTimeout: (fn) => { fn(); return 0; },
  };
  vm.createContext(sb);
  vm.runInContext(fnSource, sb);
  const disp = await sb.__testHandle('dispatch', { prompt: 'Hello Build', injectInstructions: 'never', thinkingLevel: 'none', autoSubmit: true });
  assert.equal(disp.ok, false);
  assert.equal(disp.submitted, false);
  assert.equal(disp.error, 'landing_submit_rejected_or_rate_limited');
  assert.equal(disp.draftStillPresent, true);
  assert.equal(marked, false);
}

// ---------- Test 14: intervene(new_chat) clicks in-app '+' (新对话) button inside existing /apps/<id> ----------
{
  const turn1 = new MockEl('div', { class: 'chat-turn-container user' }, 'Old turn');
  const turn2 = new MockEl('div', { class: 'chat-turn-container model' }, 'Old reply');
  const turnsWrap = new MockEl('div', { class: 'turns' }, '', [turn1, turn2]);
  let plusClicked = false;
  let dismissed = false;
  const plusBtn = new MockEl('button', { 'aria-label': '新对话', class: 'mat-mdc-menu-trigger ms-button-icon' }, '+');
  plusBtn.click = () => {
    plusClicked = true;
    turnsWrap.children = [];
  };
  const composerPlus = new MockEl('button', { 'aria-label': 'Add attachment' }, '+');
  const composer = new MockEl('div', { class: 'input-container' }, '', [composerPlus]);
  const chatHost = new MockEl('ms-code-assistant-chat', {}, '', [plusBtn, turnsWrap, composer]);
  const root = new MockEl('div', { id: 'root' }, '', [chatHost]);
  const sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://aistudio.google.com/apps/96f9ea4b-bad0-4d6e-a2f2-aea4fb33118c?showPreview=true&showAssistant=true', pathname: '/apps/96f9ea4b-bad0-4d6e-a2f2-aea4fb33118c' },
    document: { title: 'RAG-OCR | Google AI Studio', querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s), getElementsByTagName: () => new Array(100) },
    window: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      __mcpWatchdog: { dismissAlert: () => { dismissed = true; }, markActivity: () => {} },
    },
    $e: () => false, pr: () => true, Ir: () => true,
    setTimeout: (fn) => { fn(); return 0; },
  };
  vm.createContext(sb);
  vm.runInContext(fnSource, sb);
  const res = await sb.__testHandle('intervene', { interveneAction: 'new_chat' });
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'in_app_new_chat');
  assert.equal(res.label, '新对话');
  assert.equal(res.turnCountAfter, 0);
  assert.equal(plusClicked, true);
  assert.equal(dismissed, true);
}

// ---------- Test 15: Patch 9 token_tap_main.js sums uncached+cached tokens, auto-refreshes after stream, & flags 200K ----------
{
  const tapPath = CS_PATH.replace(/index\.iife\.js$/, 'token_tap_main.js');
  const tapSrc = fs.readFileSync(tapPath, 'utf8');
  const docEl = { dataset: {}, removeAttribute(k) { if (k === 'data-mcp-token-usage') delete this.dataset.mcpTokenUsage; if (k === 'data-mcp-stream-model') delete this.dataset.mcpStreamModel; } };
  const sentReqs = [];
  function FakeXHR() { this._h = {}; this._hdrs = {}; }
  FakeXHR.prototype.open = function(m, u) { this._m = m; this._u = u; };
  FakeXHR.prototype.setRequestHeader = function(k, v) { this._hdrs[k] = v; };
  FakeXHR.prototype.addEventListener = function(ev, fn) { this._h[ev] = fn; };
  FakeXHR.prototype.send = function(body) { sentReqs.push({ req: this, body }); };
  const tapListeners = {};
  const tapSb = {
    window: {},
    document: { documentElement: docEl },
    location: { pathname: '/apps/96f9ea4b-bad0-4d6e-a2f2-aea4fb33118c' },
    XMLHttpRequest: FakeXHR,
    addEventListener: (ev, fn) => { tapListeners[ev] = fn; },
    setTimeout: (fn) => { fn(); return 0; },
  };
  tapSb.window = tapSb;
  vm.createContext(tapSb);
  vm.runInContext(tapSrc, tapSb);

  // 1) Initial LoadCodeAssistantInteractionHistory (real Turn 47 triple: uncached=21617, out=5459, cached=129411 => 151028)
  const xhr1 = new FakeXHR();
  xhr1.open('POST', 'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/LoadCodeAssistantInteractionHistory');
  xhr1.setRequestHeader('x-goog-api-key', 'TEST');
  xhr1.setRequestHeader('Authorization', 'SAPISIDHASH OLD_TOKEN');
  xhr1.send('["96f9ea4b-bad0-4d6e-a2f2-aea4fb33118c",100,null,null,null,"CA175"]');
  xhr1.readyState = 4;
  xhr1.responseText = '[null,[[[[[null,"hi"]],"model"],null,1,1,"models/gemini-4-hydrogen",null,["16141","133"],"CA175"],[[[[[null,"t47"]],"model"],null,47,1,"models/gemini-4-hydrogen",null,["21617","5459","129411"],"CA175"]]]';
  xhr1._h.loadend.call(xhr1);
  let parsed = JSON.parse(docEl.dataset.mcpTokenUsage);
  assert.equal(parsed.uncachedInputTokens, 21617);
  assert.equal(parsed.outputTokens, 5459);
  assert.equal(parsed.cachedInputTokens, 129411);
  assert.equal(parsed.promptTokens, 151028);
  assert.equal(parsed.model, 'models/gemini-4-hydrogen');
  assert.equal(parsed.appletId, '96f9ea4b-bad0-4d6e-a2f2-aea4fb33118c');

  // 2) Live StreamRunAgentTask finishes with fresh Authorization header -> refresh uses fresh header & prose model mention does NOT pollute mcpStreamModel (P0-6c)
  const xhr2 = new FakeXHR();
  xhr2.open('POST', 'https://alkalimakersuiteapplets.pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.applets.AppletGenerationService/StreamRunAgentTask');
  xhr2.setRequestHeader('Authorization', 'SAPISIDHASH FRESH_TOKEN');
  xhr2.send('["models/gemini-4-carbon"]');
  xhr2.readyState = 4;
  xhr2.responseText = '["prose mentioning \\"models/gemini-2.5-flash\\" in code snippet"]';
  xhr2._h.loadend.call(xhr2);
  assert.equal(JSON.parse(docEl.dataset.mcpStreamModel).model, 'models/gemini-4-carbon');
  assert.equal(sentReqs.length, 3, 'Expected auto read-only LoadCodeAssistantInteractionHistory refresh');
  const refreshXhr = sentReqs[2].req;
  assert.equal(refreshXhr._hdrs.Authorization, 'SAPISIDHASH FRESH_TOKEN', 'Refresh must use freshest Authorization header');
  refreshXhr.status = 200;
  refreshXhr.readyState = 4;
  refreshXhr.responseText = '[null,[[[[[null,"t55"]],"model"],null,55,1,"models/gemini-4-hydrogen",null,["25000","3200","380500"],"CA175"]]]';
  refreshXhr._h.load.call(refreshXhr);
  parsed = JSON.parse(docEl.dataset.mcpTokenUsage);
  assert.equal(parsed.promptTokens, 405500);
  assert.equal(parsed.stale, false);

  // 2b) On mcp-token-tap-reset (in-app '+' new_chat), stale lastHistoryReq & stream model are cleared
  assert.equal(typeof tapListeners['mcp-token-tap-reset'], 'function');
  tapListeners['mcp-token-tap-reset']();
  assert.equal(docEl.dataset.mcpTokenUsage, undefined);
  assert.equal(docEl.dataset.mcpStreamModel, undefined);
  // Re-seed usage + stream model for step 3 inspect check
  docEl.dataset.mcpTokenUsage = JSON.stringify(parsed);
  docEl.dataset.mcpStreamModel = JSON.stringify({ model: 'models/gemini-4-carbon', appletId: '96f9ea4b-bad0-4d6e-a2f2-aea4fb33118c', ts: Date.now() });

  // 3) Verify inspectNow reads exact server tokens (uncached+cached=405500) and flags contextHighRisk >= 400K
  const t1 = new MockEl('div', { class: 'chat-turn-container model' }, 'Done');
  const root = new MockEl('div', { id: 'root' }, '', [t1]);
  const sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://aistudio.google.com/apps/96f9ea4b-bad0-4d6e-a2f2-aea4fb33118c?showPreview=true', pathname: '/apps/96f9ea4b-bad0-4d6e-a2f2-aea4fb33118c' },
    document: { title: 'App', documentElement: docEl, querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s), getElementsByTagName: () => new Array(100) },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    $e: () => false, pr: () => true, Ir: () => true,
    setTimeout,
  };
  vm.createContext(sb);
  vm.runInContext(fnSource, sb);
  const snap = await sb.__testHandle('inspect', { includeContextText: true });
  assert.equal(snap.contextTokens, 405500);
  assert.equal(snap.contextUncachedTokens, 25000);
  assert.equal(snap.contextCachedTokens, 380500);
  assert.equal(snap.contextTokenSource, 'aistudio_server_rpc');
  assert.equal(snap.contextHighRisk, true);
  assert.equal(snap.contextLimitTokens, 400000);
  assert.ok(snap.contextTextChars > 0);
  assert.ok(snap.contextTextHash.length > 0);
  assert.equal(snap.contextText, 'Done');
  assert.equal(snap.uiSelectedModel, 'models/gemini-4-carbon');
}

// ---------- Test 16: Patched _d() ignores in-app '+' header Cancel button & background new_session matches 'AI Studio' ----------
{
  const dStart = cs.indexOf('_d=o=>{');
  assert.ok(dStart > 0, 'Patched _d=o=>{ not found in content bundle');
  const dEnd = cs.indexOf(',hS=o=>', dStart);
  assert.ok(dEnd > dStart, 'End of _d not found');
  const dSrc = 'const ' + cs.slice(dStart, dEnd) + '; globalThis.__testD = _d;';
  const headerCancel = new MockEl('button', { 'aria-label': 'Cancel' }, 'Cancel');
  const header = new MockEl('div', { class: 'chat-header' }, '', [headerCancel]);
  const sendBtn = new MockEl('button', { 'aria-label': 'Send', class: 'send-button' }, '');
  const inputBox = new MockEl('div', { class: 'input-container' }, '', [sendBtn]);
  const chat = new MockEl('ms-code-assistant-chat', {}, '', [header, inputBox]);
  const sb = {
    Mc: 'ms-code-assistant-chat, ms-applet-generator-form',
    document: { querySelector: (s) => chat.querySelector(s) || (s.includes('ms-code-assistant-chat') ? chat : null) },
    window: { getComputedStyle: () => ({ display: 'inline-flex', visibility: 'visible' }) },
  };
  vm.createContext(sb);
  vm.runInContext(dSrc, sb);
  // Header "Cancel" button MUST NOT trigger _d() === true
  assert.equal(sb.__testD(chat), false);
  // Genuine stop-generating button inside .input-container MUST trigger _d() === true
  const stopBtn = new MockEl('button', { 'aria-label': 'Stop generating', class: 'stop-button' }, 'Stop');
  inputBox.children.push(stopBtn);
  assert.equal(sb.__testD(chat), true);
  // Background new_session MUST match 'AI Studio' (with space, as emitted by collectAiTabs)
  assert.ok(bg.includes('/^AI\\s*Studio$/i.test(String(tabInfo.site'), 'background.js must match "AI Studio" with space');
}

// ---------- Test 17: intervene(select_model) switches AI Studio Build via the Settings dialog ----------
{
  const { handle, root } = makeSandbox({ siteMode: 'aistudio_build' });
  let selectedModelText = 'Gemini 4 Hydrogen';
  const settingsBtn = new MockEl('button', { 'aria-label': '设置' }, '');
  const panel = new MockEl('div', { role: 'dialog' });
  const select = new MockEl('mat-select', { id: 'mat-select-1', 'aria-label': 'Select the model for chat' });
  const valueText = new MockEl('span', { class: 'mat-mdc-select-value-text' }, 'Gemini 4 Hydrogen');
  Object.defineProperty(valueText, 'textContent', { get: () => selectedModelText, configurable: true });
  const trigger = new MockEl('div', { class: 'mat-mdc-select-trigger' }, '');
  select.appendChild(trigger);
  select.appendChild(valueText);
  panel.appendChild(select);
  const neonOpt = new MockEl('mat-option', { role: 'option' }, 'Gemini 4 Neon (default)');
  neonOpt.click = () => { neonOpt.clicked++; selectedModelText = 'Gemini 4 Neon (default)'; };
  root.appendChild(settingsBtn);
  settingsBtn.click = () => { settingsBtn.clicked++; root.appendChild(panel); root.appendChild(neonOpt); };
  const res = await handle('intervene', { interveneAction: 'select_model', model: 'neon' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.model, 'neon');
  assert.match(res.before, /Gemini 4 Hydrogen/);
  assert.match(res.after, /Gemini 4 Neon/);
  assert.equal(neonOpt.clicked, 1);
  assert.equal(settingsBtn.clicked, 1);
  assert.equal(res.settingsClosed, true);
}

// ---------- Test 18: intervene(select_model) switches Gemini Web via the mode selector ----------
{
  const { handle, root } = makeSandbox({ siteMode: 'gemini' });
  const modeBtn = new MockEl('button', { 'aria-label': '打开模式选择器，当前模式为“Gemini Neon”' }, '');
  const menu = new MockEl('div', { role: 'menu' });
  const carbonOpt = new MockEl('div', { role: 'radio', 'aria-label': '代码和复杂工作 4 Carbon' }, '');
  const neonOpt = new MockEl('div', { role: 'radio', 'aria-label': '已选中 更深入的分析 4 Neon' }, '');
  menu.appendChild(carbonOpt);
  menu.appendChild(neonOpt);
  root.appendChild(modeBtn);
  modeBtn.click = () => { modeBtn.clicked++; root.appendChild(menu); };
  carbonOpt.click = () => { carbonOpt.clicked++; modeBtn.setAttribute('aria-label', '打开模式选择器，当前模式为“Gemini Carbon”'); };
  const res = await handle('intervene', { interveneAction: 'select_model', model: 'carbon' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.model, 'carbon');
  assert.match(res.before, /Gemini Neon/);
  assert.match(res.after, /Gemini Carbon/);
  assert.equal(carbonOpt.clicked, 1);
  assert.equal(modeBtn.clicked, 1);
}

// ---------- Test 19: P0-6b extract_media on Build ignores editor; P1-3 select_model switches Chat tab; P1-4 new_chat rejects non-reset ----------
{
  // 19a. Build extract_media with includeCanvas=true ignores immersive-panel/code-editor
  const fakeEditor = new MockEl('immersive-panel', {}, 'export function App() { return <div>Editor Code</div>; }');
  const { handle: handleBuild, root: bRoot } = makeSandbox({ siteMode: 'aistudio_build' });
  bRoot.appendChild(fakeEditor);
  const emRes = await handleBuild('extract_media', { includeCanvas: true, maxItems: 4 });
  assert.equal(emRes.ok, true);
  assert.equal(emRes.count, 0, 'Build extract_media must not mis-export editor panel as Gemini Canvas');

  // 19b. Build select_model auto-clicks 'Chat' tab when Settings opens on Integrations tab
  const { handle: handleTab, root: tabRoot } = makeSandbox({ siteMode: 'aistudio_build' });
  let selText = 'Gemini 4 Hydrogen';
  const sBtn = new MockEl('button', { 'aria-label': '设置' }, '');
  const dlg = new MockEl('div', { role: 'dialog' }, 'Integrations');
  const chatTabBtn = new MockEl('button', { role: 'tab' }, 'Chat');
  const selEl = new MockEl('mat-select', { 'aria-label': 'Select the model for chat' });
  const valSpan = new MockEl('span', { class: 'mat-mdc-select-value-text' }, 'Gemini 4 Hydrogen');
  Object.defineProperty(valSpan, 'textContent', { get: () => selText, configurable: true });
  selEl.appendChild(new MockEl('div', { class: 'mat-mdc-select-trigger' }, ''));
  selEl.appendChild(valSpan);
  const optCarbon = new MockEl('mat-option', { role: 'option' }, 'Gemini 4 Carbon');
  optCarbon.click = () => { optCarbon.clicked++; selText = 'Gemini 4 Carbon'; };
  dlg.appendChild(chatTabBtn);
  tabRoot.appendChild(sBtn);
  sBtn.click = () => { sBtn.clicked++; tabRoot.appendChild(dlg); };
  chatTabBtn.click = () => { chatTabBtn.clicked++; dlg.appendChild(selEl); tabRoot.appendChild(optCarbon); };
  const smRes = await handleTab('intervene', { interveneAction: 'select_model', model: 'carbon' });
  assert.equal(smRes.ok, true, JSON.stringify(smRes));
  assert.equal(chatTabBtn.clicked, 1);
  assert.equal(optCarbon.clicked, 1);

  // 19c. new_chat returns ok=false when turnCountAfter >= turnCountBefore (did not actually reset)
  const stuckTurn = new MockEl('div', { class: 'chat-turn-container model' }, 'Still here');
  const stuckPlus = new MockEl('button', { 'aria-label': '新对话' }, '+');
  const stuckChat = new MockEl('ms-code-assistant-chat', {}, '', [stuckPlus, stuckTurn]);
  const stuckRoot = new MockEl('div', { id: 'root' }, '', [stuckChat]);
  const stuckSb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://aistudio.google.com/apps/abc', pathname: '/apps/abc' },
    document: { title: 'App', querySelector: (s) => stuckRoot.querySelector(s), querySelectorAll: (s) => stuckRoot.querySelectorAll(s), getElementsByTagName: () => new Array(50) },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    $e: () => false, pr: () => true, Ir: () => true,
    setTimeout: (fn) => { fn(); return 0; },
  };
  vm.createContext(stuckSb);
  vm.runInContext(fnSource, stuckSb);
  const ncRes = await stuckSb.__testHandle('intervene', { interveneAction: 'new_chat' });
  assert.equal(ncRes.ok, false);
  assert.equal(ncRes.error, 'in_app_new_chat_did_not_reset');
}

// Test 20 (v1.4.7): Mid-session dispatch with injectInstructions='auto' re-injects yw() ONLY on tool-declaration-loss BLOCKED sentinel
{
  const u1 = new MockEl('div', { class: 'bubble user' }, 'Run Exp-B2');
  const aNormal = new MockEl('div', { class: 'bubble' }, 'Step 1 completed.');
  const { handle: hNorm, calls: cNorm } = makeSandbox({ siteMode: 'aistudio_build', turns: [u1, aNormal] });
  const rNorm = await hNorm('dispatch', { prompt: 'Next step', injectInstructions: 'auto' });
  assert.equal(rNorm.ok, true);
  assert.equal(rNorm.instructionsInjected, false);
  assert.equal(cNorm.insertText.length, 1);
  const aBlocked = new MockEl('div', { class: 'bubble' }, 'Compaction stripped schemas.\n[[SUPERVISOR_BLOCKED: AI Studio auto-compaction resume stripped webcodex MCP tool declarations]]');
  const { handle: hBlk, calls: cBlk } = makeSandbox({ siteMode: 'aistudio_build', turns: [u1, aBlocked] });
  const rBlk = await hBlk('dispatch', { prompt: 'Resume Exp-B2 from checkpoint', injectInstructions: 'auto' });
  assert.equal(rBlk.ok, true);
  assert.equal(rBlk.instructionsInjected, true);
  assert.equal(cBlk.insertText.length, 1);
  assert.ok(cBlk.insertText[0].text.includes('<system>MOCK MCP INSTRUCTIONS</system>'));
  assert.ok(cBlk.insertText[0].text.includes('Resume Exp-B2 from checkpoint'));
}
// Test 21 (v1.4.8 DBG-15): Gemini select_model('carbon') matches bare 'Carbon — 代码和复杂工作' menuitem without 'Gemini 4' prefix
{
  let curGemLabel = '自动';
  const modeBtn = new MockEl('button', { 'aria-label': '打开模式选择器' }, '自动');
  Object.defineProperty(modeBtn, 'textContent', { get: () => curGemLabel, configurable: true });
  const optAuto = new MockEl('button', { class: 'gem-menu-item', role: 'menuitem' }, '自动 — 日常帮助');
  const optCarbonBare = new MockEl('button', { class: 'gem-menu-item', role: 'menuitem' }, 'Carbon — 代码和复杂工作');
  const gemMenu = new MockEl('div', { class: 'gem-menu', role: 'menu' }, '', [optAuto, optCarbonBare]);
  const { handle: hGem, root: rGem } = makeSandbox({ siteMode: 'gemini' });
  rGem.appendChild(modeBtn);
  modeBtn.click = () => { modeBtn.clicked++; if (!rGem.children.includes(gemMenu)) rGem.appendChild(gemMenu); };
  optCarbonBare.click = () => { optCarbonBare.clicked++; curGemLabel = 'Carbon'; gemMenu.remove(); };
  const selRes = await hGem('intervene', { interveneAction: 'select_model', model: 'carbon' });
  assert.equal(selRes.ok, true, JSON.stringify(selRes));
  assert.equal(optCarbonBare.clicked, 1);
}
// Test 22 (v1.4.9 DBG-16): Real ATP Gemini DOM capture — Menu#ng-menu-a97580-84 + RadioButton '代码和复杂工作 4 Carbon' (incl. ElementInternals direct-child without role attr)
{
  let btnAria = '打开模式选择器，当前模式为“自动”';
  let btnTxt = '自动';
  const trig = new MockEl('button', { class: 'mdc-button mat-mdc-button-base input-area-switch', 'aria-label': btnAria }, btnTxt);
  const origGetAttr = trig.getAttribute.bind(trig);
  trig.getAttribute = (k) => k === 'aria-label' ? btnAria : origGetAttr(k);
  Object.defineProperty(trig, 'textContent', { get: () => btnTxt, configurable: true });
  // Case A: [role=radio] inside Menu#ng-menu-a97580-84
  const rbAuto = new MockEl('div', { role: 'radio', class: 'ng-star-inserted active' }, '自动');
  const rbFast = new MockEl('div', { role: 'radio', class: 'ng-star-inserted' }, '日常帮助 4 Hydrogen');
  const rbCarbon = new MockEl('div', { role: 'radio', class: 'ng-star-inserted' }, '代码和复杂工作 4 Carbon');
  const ngMenu = new MockEl('div', { id: 'ng-menu-a97580-84', role: 'menu' }, '', [rbAuto, rbFast, rbCarbon]);
  const { handle: hA, root: rA } = makeSandbox({ siteMode: 'gemini' });
  rA.appendChild(trig);
  trig.click = () => { trig.clicked++; if (!rA.children.includes(ngMenu)) rA.appendChild(ngMenu); };
  rbCarbon.click = () => { rbCarbon.clicked++; btnAria = '打开模式选择器，当前模式为“Carbon”'; btnTxt = 'Carbon'; ngMenu.remove(); };
  const resA = await hA('intervene', { interveneAction: 'select_model', model: 'carbon' });
  assert.equal(resA.ok, true, JSON.stringify(resA));
  assert.equal(rbCarbon.clicked, 1);
  // Case B: ElementInternals RadioButton (no HTML role attribute, only div.ng-star-inserted direct child inside #ng-menu-a97580-84)
  let btnAriaB = '打开模式选择器，当前模式为“自动”';
  const trigB = new MockEl('button', { class: 'input-area-switch', 'aria-label': btnAriaB }, '自动');
  trigB.getAttribute = (k) => k === 'aria-label' ? btnAriaB : null;
  const eiAuto = new MockEl('div', { class: 'ng-star-inserted active' }, '自动');
  const eiCarbon = new MockEl('div', { class: 'ng-star-inserted' }, '代码和复杂工作 4 Carbon');
  const ngMenuB = new MockEl('div', { id: 'ng-menu-a97580-84' }, '', [eiAuto, eiCarbon]);
  const { handle: hB, root: rB } = makeSandbox({ siteMode: 'gemini' });
  rB.appendChild(trigB);
  trigB.click = () => { trigB.clicked++; if (!rB.children.includes(ngMenuB)) rB.appendChild(ngMenuB); };
  eiCarbon.click = () => { eiCarbon.clicked++; btnAriaB = '打开模式选择器，当前模式为“代码和复杂工作 4 Carbon”'; ngMenuB.remove(); };
  const resB = await hB('intervene', { interveneAction: 'select_model', model: 'carbon' });
  assert.equal(resB.ok, true, JSON.stringify(resB));
  assert.equal(eiCarbon.clicked, 1);
}
// Test 23 (v1.4.11): Gemini silent downgrade Carbon -> Hydrogen sets modelDowngraded=true
{
  let curLbl = 'Carbon';
  const modeBtn = new MockEl('button', { 'aria-label': '打开模式选择器' }, curLbl);
  Object.defineProperty(modeBtn, 'textContent', { get: () => curLbl, configurable: true });
  const root = new MockEl('div', { id: 'root' }, '', [modeBtn]);
  const sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://gemini.google.com/app/test_h2', pathname: '/app/test_h2' },
    document: {
      title: 'Gemini',
      documentElement: { dataset: {} },
      querySelector: (s) => root.querySelector(s),
      querySelectorAll: (s) => root.querySelectorAll(s),
      getElementsByTagName: () => new Array(50),
    },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    $e: () => true, pr: () => false, Ir: () => false,
    setTimeout,
  };
  vm.createContext(sb);
  vm.runInContext(fnSource, sb);
  const s1 = await sb.__testHandle('inspect', {});
  assert.equal(s1.ok, true);
  assert.equal(s1.liveDomModelLabel, 'Carbon');
  assert.equal(s1.modelDowngraded, false);
  curLbl = 'Hydrogen';
  const s2 = await sb.__testHandle('inspect', {});
  assert.equal(s2.ok, true);
  assert.equal(s2.liveDomModelLabel, 'Hydrogen');
  assert.equal(s2.modelDowngraded, true);
  assert.equal(s2.uiSelectedModel, 'gemini-auto-downgraded');
  curLbl = '基础 4 Helium';
  const s3 = await sb.__testHandle('inspect', {});
  assert.equal(s3.ok, true);
  assert.equal(s3.liveDomModelLabel, '基础 4 Helium');
  assert.equal(s3.modelDowngraded, true);
  assert.equal(s3.uiSelectedModel, 'gemini-auto-downgraded');
}
// Test 24 (v1.4.11): gemini.google.com/usage read-only DOM parsing returns geminiUsageQuota
{
  const bodyEl = new MockEl('div', {}, '用量限额\n5 小时限额 88% 重置时间：13:54\n每周限额 31% 重置时间：12-23 22:54');
  bodyEl.innerText = bodyEl.textContent;
  const root = new MockEl('div', { id: 'root' }, '', [bodyEl]);
  const sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://gemini.google.com/usage', pathname: '/usage' },
    document: {
      title: '用量 - Google Gemini',
      body: bodyEl,
      documentElement: { dataset: {} },
      querySelector: (s) => root.querySelector(s),
      querySelectorAll: (s) => root.querySelectorAll(s),
      getElementsByTagName: () => new Array(50),
    },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    $e: () => true, pr: () => false, Ir: () => false,
    setTimeout,
  };
  vm.createContext(sb);
  vm.runInContext(fnSource, sb);
  const snap = await sb.__testHandle('inspect', {});
  assert.equal(snap.ok, true);
  assert.ok(snap.geminiUsageQuota, 'Expected geminiUsageQuota on /usage');
  assert.equal(snap.geminiUsageQuota.fiveHourPct, 88);
  assert.equal(snap.geminiUsageQuota.weeklyPct, 31);
  assert.ok(snap.geminiUsageQuota.fiveHourResetText.includes('13:54'));
}
// Test 25 (v1.4.11): readServerTokenUsage accepts Gemini Web mode when token_tap_main.js publishes usage
{
  const u1 = new MockEl('user-query', {}, 'Hi');
  const a1 = new MockEl('model-response', {}, 'Hello');
  const root = new MockEl('div', { id: 'root' }, '', [u1, a1]);
  const ds = {
    mcpTokenUsage: JSON.stringify({
      model: 'models/gemini-4-carbon',
      promptTokens: 54000,
      uncachedInputTokens: 12000,
      cachedInputTokens: 42000,
      outputTokens: 900,
      rpc: 'StreamGenerate',
      ts: Date.now(),
    }),
  };
  const sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    location: { href: 'https://gemini.google.com/app/test123', pathname: '/app/test123' },
    document: {
      title: 'Gemini',
      documentElement: { dataset: ds },
      querySelector: (s) => root.querySelector(s),
      querySelectorAll: (s) => root.querySelectorAll(s),
      getElementsByTagName: () => new Array(50),
    },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    $e: () => true, pr: () => false, Ir: () => false,
    setTimeout,
  };
  vm.createContext(sb);
  vm.runInContext(fnSource, sb);
  const snap = await sb.__testHandle('inspect', {});
  assert.equal(snap.ok, true);
  assert.equal(snap.contextTokens, 54000);
  assert.equal(snap.contextCachedTokens, 42000);
}
// Test C3 (Wave 2 / Issue #24): Standalone gemini_silent_bridge.js runs WITHOUT index.iife.js or Rn/Ye/$e/pr/Ir/yw/Ve/ve globals
{
  const silentPath = path.join(path.resolve(extDir), 'content', 'gemini_silent_bridge.js');
  const manifestPath = path.join(path.resolve(extDir), 'manifest.json');
  assert.ok(fs.existsSync(silentPath), 'content/gemini_silent_bridge.js must exist');
  assert.ok(fs.existsSync(manifestPath), 'manifest.json must exist');

  // 1) Manifest 3-way physical site isolation assertions
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.optional_host_permissions, undefined, 'optional_host_permissions (<all_urls>) must be removed');
  assert.deepEqual(
    [...manifest.host_permissions].sort(),
    [
      '*://*.aistudio.google.com/*',
      '*://*.gemini.google.com/*',
      '*://aistudio.google.com/*',
      '*://gemini.google.com/*',
      'http://127.0.0.1:17755/*',
      'http://127.0.0.1:3006/*',
    ].sort()
  );
  assert.equal(manifest.content_scripts.length, 3, 'Expected exact 3 orthogonal content_scripts entries');
  const iifeEntry = manifest.content_scripts.find((c) => c.js.includes('content/index.iife.js'));
  const geminiEntry = manifest.content_scripts.find((c) => c.js.includes('content/gemini_silent_bridge.js'));
  const tapEntry = manifest.content_scripts.find((c) => c.js.includes('content/token_tap_main.js'));
  assert.ok(iifeEntry && geminiEntry && tapEntry, 'All 3 content_scripts entries must exist');
  assert.ok(iifeEntry.matches.every((m) => m.includes('aistudio.google.com')), 'index.iife.js must ONLY match aistudio.google.com');
  assert.ok(!iifeEntry.matches.some((m) => m.includes('gemini.google.com')), 'index.iife.js must NEVER match gemini.google.com');
  assert.ok(geminiEntry.matches.every((m) => m.includes('gemini.google.com')), 'gemini_silent_bridge.js must ONLY match gemini.google.com');
  assert.equal(tapEntry.world, 'MAIN');
  assert.equal(tapEntry.run_at, 'document_start');

  // 2) Background :3006 isolation assertions
  assert.ok(bg.includes('globalThis.__mcpIsLegacy3006Tab = (tab) =>'), 'background.js must define __mcpIsLegacy3006Tab');
  assert.ok(bg.includes('globalThis.__mcpIsLegacy3006Tab(s) && chrome.tabs.sendMessage(s.id, n)'), 'Nt/Hr :3006 broadcasts must skip Gemini tabs');
  assert.ok(!bg.includes('chatgpt\.com|chat\.openai\.com'), 'AI_HOST_RE must exclude unrelated third-party chat sites');

  // 3) Standalone VM execution of gemini_silent_bridge.js with ZERO index.iife.js closure variables
  const silentSrc = fs.readFileSync(silentPath, 'utf8');
  assert.ok(!silentSrc.includes('#mcp-button-wrapper') || !silentSrc.includes('createPopover'), 'gemini_silent_bridge.js must not embed SuperAssistant UI bundle');
  const editor = new MockEl('div', { class: 'ql-editor', role: 'textbox', contenteditable: 'true' }, 'Human draft in progress');
  editor.innerText = 'Human draft in progress';
  const richTa = new MockEl('rich-textarea', {}, '', [editor]);
  const sendBtn = new MockEl('button', { class: 'send-button', 'aria-label': 'Send message' }, '');
  let lastSilentSentText = '';
  sendBtn.click = () => {
    sendBtn.clicked++;
    if (!sendBtn.disabled && sendBtn.attrs['aria-disabled'] !== 'true') {
      lastSilentSentText = editor.innerText || editor.textContent || '';
      editor._text = '';
      editor.innerText = '';
      editor.children = [];
    }
  };
  const uTurn = new MockEl('user-query', {}, 'Audit architecture');
  const longBody = 'Detailed analysis paragraph. '.repeat(520) + '\nFinal summary note. '.repeat(55) + '\n[[SUPERVISOR_DONE]]';
  const aTurn = new MockEl('model-response', {}, longBody);
  const root = new MockEl('div', { id: 'gemini-root' }, '', [uTurn, aTurn, richTa, sendBtn]);

  const msgListeners = [];
  const silentSb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    URL,
    location: { hostname: 'gemini.google.com', pathname: '/app/silent_c3', href: 'https://gemini.google.com/app/silent_c3', origin: 'https://gemini.google.com' },
    document: {
      title: 'Google Gemini',
      documentElement: { dataset: {} },
      querySelector: (s) => root.querySelector(s),
      querySelectorAll: (s) => root.querySelectorAll(s),
      getElementsByTagName: () => new Array(80),
      addEventListener: () => {},
      dispatchEvent: () => {},
    },
    window: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      addEventListener: () => {},
      dispatchEvent: () => {},
    },
    chrome: {
      runtime: {
        sendMessage: () => Promise.resolve({ ok: true }),
        onMessage: { addListener: (fn) => msgListeners.push(fn) },
      },
    },
    Event: class MockEvent { constructor(t, o) { this.type = t; this.opts = o; } },
    InputEvent: class MockInputEvent { constructor(t, o) { this.type = t; this.data = o?.data; } },
    CustomEvent: class MockCustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
    setTimeout: (fn) => { fn(); return 1; },
    setInterval: () => 1,
    clearInterval: () => {},
  };
  silentSb.globalThis = silentSb;
  vm.createContext(silentSb);
  vm.runInContext(silentSrc, silentSb);

  assert.equal(silentSb.window.__mcpSilentBridgeOnly, true);
  assert.equal(silentSb.window.__mcpSilentAdapter.name, 'GeminiSilentDomAdapter');
  assert.equal(silentSb.window.__mcpSseNoiseGuard, undefined, 'Gemini silent bridge must NOT install :3006 SSE noise guard');
  assert.equal(msgListeners.length, 1, 'Expected 1 chrome.runtime.onMessage listener');

  const sendRuntimeMsg = (msg) => new Promise((resolve) => {
    const handled = msgListeners[0](msg, {}, resolve);
    if (!handled) resolve({ __ignored: true });
  });

  // Unrelated :3006 message is ignored
  const ignored3006 = await sendRuntimeMsg({ type: 'connection:status-changed', payload: { status: 'connected' } });
  assert.equal(ignored3006.__ignored, true);

  // Inspect works without $e/Rn/Ye and I-11 detects [[SUPERVISOR_DONE]] from raw DOM 2048-char tail on >15KB reply
  const insp = await sendRuntimeMsg({ type: 'supervisor:cmd', action: 'inspect', payload: { recentTurns: 3 } });
  assert.equal(insp.ok, true);
  assert.equal(insp.channelMode, 'gemini');
  assert.equal(insp.site, 'Gemini');
  assert.equal(insp.adapterName, 'GeminiSilentDomAdapter');
  assert.equal(insp.mcpProxyRequired, false, '[P1-1] Gemini silent bridge must report mcpProxyRequired=false');
  assert.equal(insp.mcpStatus, 'not_applicable', '[P1-1] Gemini silent bridge must report mcpStatus=not_applicable');
  assert.equal(insp.mcpConnected, true, '[P1-1] Gemini silent bridge must never report mcpConnected=false');
  assert.equal(insp.turnCount, 2);
  assert.equal(insp.sentinel, 'DONE');

  // Dispatch refuses overwrite when human draft exists (composer_has_user_draft)
  const blockedDisp = await sendRuntimeMsg({ type: 'supervisor:cmd', action: 'dispatch', payload: { prompt: 'Peer pointer msg' } });
  assert.equal(blockedDisp.ok, false);
  assert.equal(blockedDisp.error, 'composer_has_user_draft');
  assert.equal(sendBtn.clicked, 0);

  // Clear draft -> dispatch with injectInstructions:'always' NEVER injects legacy instructions on Gemini silent bridge
  editor._text = '';
  editor.innerText = '';
  const okDisp = await sendRuntimeMsg({
    type: 'supervisor:cmd',
    action: 'dispatch',
    payload: { prompt: '[PEER_MSG mission=w2] Review artifact', injectInstructions: 'always', autoSubmit: true },
  });
  assert.equal(okDisp.ok, true);
  assert.equal(okDisp.instructionsInjected, false, 'instructionsInjected must ALWAYS be false on Gemini silent bridge');
  assert.equal(okDisp.submitted, true);
  assert.equal(lastSilentSentText, '[PEER_MSG mission=w2] Review artifact');
  assert.ok(!lastSilentSentText.includes('<system>'));
  assert.equal(editor.innerText, '');
  assert.equal(sendBtn.clicked, 1);

  // Extract / read_full_reply works end-to-end
  const extRes = await sendRuntimeMsg({ type: 'supervisor:cmd', action: 'extract', payload: {} });
  assert.equal(extRes.ok, true);
  assert.equal(extRes.sentinel, 'DONE');
  assert.ok(extRes.length > 5000);

  // I-08 regression: thinkingLevel='auto' on aistudio_build_landing does NOT force 'max'
  const landCe = new MockEl('div', { role: 'textbox', contenteditable: 'true' }, '');
  landCe.innerText = '';
  const landRoot = new MockEl('div', { id: 'root' }, '', [new MockEl('ms-applet-generator-form', {}, '', [landCe])]);
  const landSb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    URL,
    location: { href: 'https://aistudio.google.com/apps', pathname: '/apps' },
    document: { title: 'Build', querySelector: (s) => landRoot.querySelector(s), querySelectorAll: (s) => landRoot.querySelectorAll(s), getElementsByTagName: () => new Array(40) },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    Rn: { getState: () => ({ getActiveAdapter: () => ({ instance: { insertText: async () => true, submitForm: async () => false } }) }) },
    setTimeout: (fn) => { fn(); return 0; },
  };
  vm.createContext(landSb);
  vm.runInContext(fnSource, landSb);
  const landDisp = await landSb.__testHandle('dispatch', { prompt: 'Quick typo fix', injectInstructions: 'never', thinkingLevel: 'auto', autoSubmit: false });
  assert.equal(landDisp.ok, true);
  assert.equal(landDisp.thinkingLevelChanged, false);
  assert.equal(landDisp.thinkingLevelWarning, '');

  // [P0-3] + [P2-3] Regression: >90KB real childNodes tree (exceeding old 64KB hardCap!) preserves true tail + [[SUPERVISOR_DONE]]
  // AND de-nests inner model-response across ShadowRoot `.host` boundary!
  function mkRealDomText(txt, parent) {
    const t = { nodeType: 3, nodeValue: txt, parentNode: parent, parentElement: parent };
    parent.childNodes.push(t);
    return t;
  }
  const hugeTurn = new MockEl('model-response', {}, '');
  hugeTurn.childNodes = [];
  for (let idx = 0; idx < 45; idx++) {
    const bodyTxt = `Section-${idx}: ` + 'X'.repeat(2100);
    const p = new MockEl('p', {}, bodyTxt);
    p.parentElement = hugeTurn;
    p.parentNode = hugeTurn;
    p.childNodes = [];
    mkRealDomText(bodyTxt, p);
    hugeTurn.children.push(p);
    hugeTurn.childNodes.push(p);
  }
  const tailTxt = 'FINAL_95KB_TAIL_ANCHOR_VERIFIED\n[[SUPERVISOR_DONE]]';
  const tailPara = new MockEl('p', {}, tailTxt);
  tailPara.parentElement = hugeTurn;
  tailPara.parentNode = hugeTurn;
  tailPara.childNodes = [];
  mkRealDomText(tailTxt, tailPara);
  hugeTurn.children.push(tailPara);
  hugeTurn.childNodes.push(tailPara);

  // Nested inner model-response inside a ShadowRoot hosted under hugeTurn ([P2-3])
  const shadowHost = new MockEl('div', {}, '');
  shadowHost.parentElement = hugeTurn;
  const shadowRootMock = { nodeType: 11, host: shadowHost, parentElement: null, parentNode: null };
  const nestedInnerResp = new MockEl('model-response', {}, 'Nested citation card');
  nestedInnerResp.parentElement = null;
  nestedInnerResp.parentNode = shadowRootMock;

  const p03Root = {
    isConnected: true,
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel === 'user-query, model-response') return [uTurn, hugeTurn, nestedInnerResp];
      return [];
    },
  };
  const gemHost = 'gemini.' + 'google.com';
  const p03Sb = {
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    URL,
    location: { hostname: gemHost, pathname: '/app/p03', href: 'https://' + gemHost + '/app/p03' },
    document: {
      title: 'Gemini',
      documentElement: { dataset: {} },
      querySelector: () => null,
      querySelectorAll: (s) => p03Root.querySelectorAll(s),
      getElementsByTagName: () => new Array(100),
    },
    window: { __mcpSilentBridgeOnly: true, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    setTimeout: (fn) => { fn(); return 0; },
  };
  p03Sb.globalThis = p03Sb;
  vm.createContext(p03Sb);
  vm.runInContext(fnSource, p03Sb);

  const p03Insp = await p03Sb.__testHandle('inspect', { recentTurns: 3 });
  assert.equal(p03Insp.turnCount, 2, '[P2-3] ShadowRoot-nested model-response must be de-nested via .host');
  assert.ok(p03Insp.lastAssistantReply.includes('FINAL_95KB_TAIL_ANCHOR_VERIFIED'), '[P0-3] >90KB DOM reply must preserve true tail past 64KB');
  assert.ok(p03Insp.lastReplyTail.includes('FINAL_95KB_TAIL_ANCHOR_VERIFIED'), '[P0-3] lastReplyTail must reflect true end of >90KB reply');
  assert.equal(p03Insp.sentinel, 'DONE', '[P0-3] >90KB DOM reply must preserve [[SUPERVISOR_DONE]] sentinel');

  const p03Full = await p03Sb.__testHandle('read_full_reply', {});
  assert.ok(p03Full.length > 90000, `[P0-3] read_full_reply must return full >90KB clean text without 64KB cutoff, got ${p03Full.length}`);
  assert.ok(p03Full.text.endsWith('[[SUPERVISOR_DONE]]'));

  // Background .ql-editor DOM test (NO `_text` property, `ql-blank` class, initially disabled Send button unlocking on host `input` event)
  const realQl = {
    tagName: 'DIV',
    isConnected: true,
    hidden: false,
    firstChild: null,
    children: [],
    textContent: '',
    innerText: '',
    _classes: new Set(['ql-editor', 'ql-blank']),
    classList: {
      contains(c) { return realQl._classes.has(c); },
      remove(c) { realQl._classes.delete(c); },
    },
    closest(sel) { return sel.includes('rich-textarea') ? realHost : null; },
    appendChild(ch) {
      realQl.children.push(ch);
      realQl.firstChild = realQl.children[0] || null;
      realQl.textContent = realQl.children.map((p) => p.textContent || '').join('\n');
      realQl.innerText = realQl.textContent;
    },
    removeChild(ch) {
      realQl.children = realQl.children.filter((x) => x !== ch);
      realQl.firstChild = realQl.children[0] || null;
    },
    focus() {},
    dispatchEvent() { return true; },
  };
  let hostInputEvents = 0;
  let bgSendClicks = 0;
  const bgSendBtn = {
    tagName: 'BUTTON',
    isConnected: true,
    hidden: false,
    disabled: true,
    _attrs: { 'aria-label': '发送', 'aria-disabled': 'true' },
    classList: { contains: () => false },
    closest: () => null,
    getAttribute(k) { return bgSendBtn._attrs[k] || null; },
    click() { bgSendClicks += 1; },
  };
  const realHost = {
    tagName: 'RICH-TEXTAREA',
    dispatchEvent(ev) {
      if (ev && ev.type === 'input' && !realQl._classes.has('ql-blank') && realQl.textContent.trim().length > 0) {
        hostInputEvents += 1;
        bgSendBtn.disabled = false;
        bgSendBtn._attrs['aria-disabled'] = 'false';
      }
      return true;
    },
  };
  const bgAdapterSb = {
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    document: {
      execCommand: () => false, // Simulate Chromium background tab rejecting execCommand!
      createElement: (t) => ({ tagName: t.toUpperCase(), textContent: '', appendChild() {} }),
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel.includes('ql-editor')) return [realQl];
        if (sel.includes('send-button')) return [bgSendBtn];
        return [];
      },
    },
    Event: class { constructor(t, o) { this.type = t; this.opts = o; } },
    InputEvent: class { constructor(t, o) { this.type = t; this.data = o?.data; } },
    KeyboardEvent: class { constructor(t, o) { this.type = t; this.key = o?.key; } },
    setTimeout: (fn) => { fn(); return 1; },
  };
  bgAdapterSb.globalThis = bgAdapterSb;
  vm.createContext(bgAdapterSb);
  vm.runInContext(fs.readFileSync(path.resolve(__TEST_DIR, '..', 'extension', 'runtime', 'gemini_silent_adapter.js'), 'utf8'), bgAdapterSb);

  const bgAd = bgAdapterSb.window.__mcpSilentAdapter;
  const bgInsOk = await bgAd.insertText('Line 1 from background\nLine 2 payload');
  assert.equal(bgInsOk, true);
  assert.equal(realQl._classes.has('ql-blank'), false, 'Must strip ql-blank class on background Quill write');
  assert.equal(realQl.children.length, 2, 'Must build Quill <p> paragraphs when execCommand fails in background tab');
  assert.ok(hostInputEvents >= 1, 'Must bubble/sync input event to <rich-textarea> host to unlock Send button');
  const bgSubOk = await bgAd.submitForm();
  assert.equal(bgSubOk, true);
  assert.equal(bgSendClicks, 1, 'Unlocked Send button in background tab must be clicked cleanly');

  // Test C4 (Fact 1B): Foreground Gemini tab where execCommand('insertText') WOULD truncate & prematurely fire Enter-to-Send on '\n'
  let fgExecCalls = 0;
  let fgPrematureSent = false;
  const fgQl = {
    tagName: 'DIV',
    isConnected: true,
    hidden: false,
    firstChild: null,
    children: [],
    textContent: '',
    innerText: '',
    _classes: new Set(['ql-editor', 'ql-blank']),
    classList: {
      contains(c) { return fgQl._classes.has(c); },
      remove(c) { fgQl._classes.delete(c); },
    },
    closest(sel) { return sel.includes('rich-textarea') ? realHost : null; },
    appendChild(ch) {
      fgQl.children.push(ch);
      fgQl.firstChild = fgQl.children[0] || null;
      fgQl.textContent = fgQl.children.map((p) => p.textContent || '').join('\n');
      fgQl.innerText = fgQl.textContent;
    },
    removeChild(ch) {
      fgQl.children = fgQl.children.filter((x) => x !== ch);
      fgQl.firstChild = fgQl.children[0] || null;
    },
    focus() {},
    dispatchEvent() { return true; },
  };
  const fgAdapterSb = {
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    document: {
      execCommand: (_cmd, _ui, val) => {
        fgExecCalls += 1;
        // Simulate Chromium Blink + Gemini rich-textarea bug: if '\n' reaches execCommand, only line 1 is kept and Enter-submit fires!
        if (String(val || '').includes('\n')) {
          fgPrematureSent = true;
          fgQl.textContent = String(val).split('\n')[0];
          fgQl.innerText = fgQl.textContent;
          return true;
        }
        fgQl.textContent = String(val || '');
        fgQl.innerText = fgQl.textContent;
        return true;
      },
      createElement: (t) => ({ tagName: t.toUpperCase(), textContent: '', appendChild() {}, dispatchEvent() { return true; } }),
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel.includes('ql-editor')) return [fgQl];
        if (sel.includes('stop') && fgPrematureSent) {
          return [{ tagName: 'BUTTON', isConnected: true, hidden: false, disabled: false, getAttribute: () => 'Stop response', textContent: 'Stop' }];
        }
        if (sel.includes('send-button')) return [bgSendBtn];
        return [];
      },
    },
    Event: class { constructor(t, o) { this.type = t; this.opts = o; } },
    InputEvent: class { constructor(t, o) { this.type = t; this.inputType = o?.inputType; this.data = o?.data; } },
    KeyboardEvent: class { constructor(t, o) { this.type = t; this.key = o?.key; } },
    setTimeout: (fn) => { fn(); return 1; },
  };
  fgAdapterSb.globalThis = fgAdapterSb;
  vm.createContext(fgAdapterSb);
  vm.runInContext(fs.readFileSync(path.resolve(__TEST_DIR, '..', 'extension', 'runtime', 'gemini_silent_adapter.js'), 'utf8'), fgAdapterSb);
  const fgAd = fgAdapterSb.window.__mcpSilentAdapter;
  const multilinePrompt = 'Header Line 1\n\nMiddle Line 3 with details\nFinal Tail Anchor Line 4';
  const fgInsOk = await fgAd.insertText(multilinePrompt);
  assert.equal(fgInsOk, true, 'Foreground multiline insertText must succeed without premature Enter truncation');
  assert.equal(fgExecCalls, 0, 'Must NEVER pass multiline prompt containing \\n to document.execCommand("insertText")');
  assert.equal(fgPrematureSent, false, 'Must NEVER trigger premature Enter-to-Send during multiline insertion');
  assert.equal(fgQl.children.length, 4, 'All 4 multiline lines (including blank line) must be built as Quill <p> paragraphs');
  assert.ok(fgQl.textContent.includes('Final Tail Anchor Line 4'), 'Tail line after \\n must remain intact in composer');
}

// --- Test C5 (Fact 1A): AI Studio Build disabled Send button auto-heals unset Model Selection (None -> Carbon) & surfaces submitDiagnostics when unhealable ---
{
  // 5a) Auto-heal path: Send button starts disabled because Settings -> Chat -> #mat-select-1 is "None"; selecting Gemini 4 Carbon unlocks Send button!
  const sbHeal = makeSandbox({ siteMode: 'aistudio_build', draft: '' });
  let curHealDraft = '';
  sbHeal.adapter.captureComposerSnapshot = () => ({ draft: curHealDraft });
  sbHeal.adapter.insertText = async (txt) => { curHealDraft = String(txt || ''); return true; };
  const sendBtn = new MockEl('button', { class: 'send-button', 'aria-label': '发送', 'aria-disabled': 'true' }, '发送');
  sendBtn.disabled = true;
  let modelValue = 'None';
  const matSelectVal = new MockEl('span', { class: 'mat-mdc-select-value-text' }, 'None');
  const matSelect = new MockEl('mat-select', { id: 'mat-select-1', role: 'combobox', 'aria-label': 'Select model for chat' }, '');
  matSelect.appendChild(matSelectVal);
  const settingsDlg = new MockEl('mat-dialog-container', { role: 'dialog' }, 'Select model for chat');
  settingsDlg.appendChild(matSelect);
  const closeDlgBtn = new MockEl('button', { 'aria-label': 'Close' }, 'Close');
  settingsDlg.appendChild(closeDlgBtn);
  let dlgOpen = false;
  let optsOpen = false;
  const settingsBtn = new MockEl('button', { 'aria-label': 'Settings' }, 'Settings');
  settingsBtn.click = () => { dlgOpen = true; };
  matSelect.click = () => { optsOpen = true; };
  const optCarbon = new MockEl('mat-option', { role: 'option' }, 'Gemini 4 Carbon');
  optCarbon.click = () => {
    modelValue = 'Gemini 4 Carbon';
    matSelectVal._text = 'Gemini 4 Carbon';
    sendBtn.disabled = false;
    sendBtn.attrs['aria-disabled'] = 'false';
    optsOpen = false;
  };
  closeDlgBtn.click = () => { dlgOpen = false; };
  sendBtn.click = () => {
    if (!sendBtn.disabled) {
      curHealDraft = '';
    }
  };
  sbHeal.adapter.submitForm = async () => {
    if (sendBtn.disabled) return false;
    curHealDraft = '';
    return true;
  };
  const origQsa = sbHeal.sandbox.document.querySelectorAll.bind(sbHeal.sandbox.document);
  const origQs = sbHeal.sandbox.document.querySelector.bind(sbHeal.sandbox.document);
  sbHeal.sandbox.document.querySelector = (sel) => {
    if (sel === '#mat-select-1') return dlgOpen ? matSelect : null;
    return origQs(sel);
  };
  sbHeal.sandbox.document.querySelectorAll = (sel) => {
    if (sel.includes('button.send-button')) return [sendBtn];
    if (sel.includes('mat-dialog-container') && sel.includes('aside')) return dlgOpen ? [settingsDlg] : [];
    if (sel === 'mat-select, [role="combobox"]') return dlgOpen ? [matSelect] : [];
    if (sel === 'button, [role=button]') return [settingsBtn, sendBtn];
    if (sel.includes('mat-option')) return (dlgOpen && optsOpen) ? [optCarbon] : [];
    return origQsa(sel);
  };
  const healRes = await sbHeal.handle('dispatch', {
    prompt: 'Build multi-kilobyte verification task',
    desiredModel: 'carbon',
    autoSubmit: true,
  });
  assert.equal(healRes.ok, true, `Auto-heal should unlock disabled Build Send button and submit cleanly: ${JSON.stringify(healRes)}`);
  assert.equal(healRes.submitted, true);
  assert.equal(modelValue, 'Gemini 4 Carbon');
  assert.equal(healRes.modelAutoHeal?.healed, true);
  assert.equal(healRes.modelAutoHeal?.wasUnset, true);

  // 5b) Unhealable disabled Send button after "Agent execution terminated due to error." -> returns explicit error, hint & submitDiagnostics (never blind!)
  const sbLocked = makeSandbox({ siteMode: 'aistudio_build', draft: '' });
  let curLockedDraft = '';
  sbLocked.adapter.captureComposerSnapshot = () => ({ draft: curLockedDraft });
  sbLocked.adapter.insertText = async (txt) => { curLockedDraft = String(txt || ''); return true; };
  sbLocked.adapter.submitForm = async () => false;
  const lockedBtn = new MockEl('button', { class: 'send-button', 'aria-label': '发送', 'aria-disabled': 'true' }, '发送');
  lockedBtn.disabled = true;
  const liveAnnouncer = new MockEl('div', { id: 'cdk-live-announcer-0' }, '错误：Agent execution terminated due to error.');
  const origQsa2 = sbLocked.sandbox.document.querySelectorAll.bind(sbLocked.sandbox.document);
  sbLocked.sandbox.document.querySelectorAll = (sel) => {
    if (sel.includes('button.send-button')) return [lockedBtn];
    if (sel.includes('#cdk-live-announcer-0')) return [liveAnnouncer];
    return origQsa2(sel);
  };
  const lockRes = await sbLocked.handle('dispatch', {
    prompt: 'Attempt dispatch while Build Send button is locked',
    autoSubmit: true,
  });
  assert.equal(lockRes.ok, false);
  assert.equal(lockRes.submitted, false);
  assert.equal(lockRes.error, 'send_button_disabled_after_agent_error');
  assert.ok(lockRes.hint && lockRes.hint.includes('select_model'));
  assert.equal(lockRes.submitDiagnostics?.sendButtonFound, true);
  assert.equal(lockRes.submitDiagnostics?.sendButtonEnabled, false);
  assert.equal(lockRes.submitDiagnostics?.agentTerminatedError, true);

  // Rescue also returns structured error & submitDiagnostics instead of blind {ok: false, submitted: false}
  const rescueLockRes = await sbLocked.handle('intervene', { interveneAction: 'rescue' });
  assert.equal(rescueLockRes.ok, false);
  assert.equal(rescueLockRes.error, 'send_button_disabled_after_agent_error');
  assert.equal(rescueLockRes.submitDiagnostics?.sendButtonEnabled, false);
}

// --- Test C6: Gemini attachment ready-wait + post-submit draft verification (no Enter preventDefault false-positive) ---
{
  const silentPath = path.join(path.resolve(extDir), 'content', 'gemini_silent_bridge.js');
  const silentSrc = fs.readFileSync(silentPath, 'utf8');
  const buildGeminiAttachVm = ({ unlockAfterMs }) => {
    let virtualElapsedMs = 0;
    let uploadStarted = false;
    const editor = new MockEl('div', { class: 'ql-editor', role: 'textbox', contenteditable: 'true' }, '');
    editor.innerText = '';
    // Simulate Quill keydown calling preventDefault() (dispatchEvent returns false) WITHOUT sending when Send button is aria-disabled!
    editor.dispatchEvent = (ev) => {
      if (ev && ev.type === 'keydown' && ev.key === 'Enter') {
        if (!sendBtn.disabled && sendBtn.attrs['aria-disabled'] !== 'true') {
          editor._text = '';
          editor.innerText = '';
          editor.children = [];
        }
        return false; // Quill prevented default newline/keydown
      }
      return true;
    };
    const richTa = new MockEl('rich-textarea', {}, '', [editor]);
    const fileInput = new MockEl('input', { type: 'file' }, '');
    const sendBtn = new MockEl('button', { class: 'send-button', 'aria-label': 'Send message', 'aria-disabled': 'false' }, '');
    fileInput.dispatchEvent = (ev) => {
      if (ev && ev.type === 'change') {
        uploadStarted = true;
        virtualElapsedMs = 0;
        sendBtn.attrs['aria-disabled'] = 'true';
      }
      return true;
    };
    sendBtn.click = () => {
      sendBtn.clicked++;
      if (!sendBtn.disabled && sendBtn.attrs['aria-disabled'] !== 'true') {
        editor._text = '';
        editor.innerText = '';
        editor.children = [];
      }
    };
    const root = new MockEl('div', { id: 'gemini-root' }, '', [richTa, fileInput, sendBtn]);
    const msgListeners = [];
    const sb = {
      Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
      URL,
      atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
      Uint8Array,
      File: class MockFile {
        constructor(parts, name, opts) {
          this.parts = parts;
          this.name = name;
          this.type = opts?.type || '';
        }
      },
      DataTransfer: class MockDataTransfer {
        constructor() {
          this.files = [];
          this.items = { add: (f) => this.files.push(f) };
        }
      },
      location: { hostname: 'gemini.google.com', pathname: '/app/attach_c6', href: 'https://gemini.google.com/app/attach_c6', origin: 'https://gemini.google.com' },
      document: {
        title: 'Google Gemini',
        documentElement: { dataset: {} },
        querySelector: (s) => root.querySelector(s),
        querySelectorAll: (s) => root.querySelectorAll(s),
        getElementsByTagName: () => new Array(50),
        createElement: (t) => new MockEl(t),
        addEventListener: () => {},
        dispatchEvent: () => true,
      },
      window: {
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
        addEventListener: () => {},
        dispatchEvent: () => true,
      },
      chrome: {
        runtime: {
          sendMessage: () => Promise.resolve({ ok: true }),
          onMessage: { addListener: (fn) => msgListeners.push(fn) },
        },
      },
      Event: class MockEvent { constructor(t, o) { this.type = t; this.opts = o; } },
      InputEvent: class MockInputEvent { constructor(t, o) { this.type = t; this.data = o?.data; } },
      KeyboardEvent: class MockKeyboardEvent { constructor(t, o) { this.type = t; this.key = o?.key; this.cancelable = !!o?.cancelable; } },
      CustomEvent: class MockCustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
      setTimeout: (fn, ms = 0) => {
        virtualElapsedMs += Number(ms || 0);
        if (uploadStarted && unlockAfterMs !== null && virtualElapsedMs >= unlockAfterMs) {
          sendBtn.attrs['aria-disabled'] = 'false';
        }
        fn();
        return 1;
      },
      setInterval: () => 1,
      clearInterval: () => {},
    };
    sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(silentSrc, sb);
    const sendCmd = (action, payload) => new Promise((resolve) => {
      msgListeners[0]({ type: 'supervisor:cmd', action, payload }, {}, resolve);
    });
    return { sb, editor, sendBtn, sendCmd, getElapsedMs: () => virtualElapsedMs };
  };

  // C6a: Delayed attachment upload unlocks Send button after ~600ms -> polls until unlocked, clicks Send, clears draft, returns submitted:true
  {
    const { editor, sendBtn, sendCmd, getElapsedMs } = buildGeminiAttachVm({ unlockAfterMs: 600 });
    const res = await sendCmd('dispatch', {
      prompt: 'Audit attached architecture doc',
      files: [{ fileName: 'arch.md', mimeType: 'text/markdown', dataBase64: Buffer.from('# Architecture\nDetails').toString('base64') }],
      autoSubmit: true,
    });
    assert.equal(res.ok, true, `Delayed Gemini attachment upload should succeed once Send unlocks: ${JSON.stringify(res)}`);
    assert.equal(res.attachedCount, 1);
    assert.equal(res.submitted, true);
    assert.equal(sendBtn.clicked, 1, 'Send button must be clicked after unlocking at ~600ms');
    assert.equal((editor.innerText || editor.textContent || '').trim(), '', 'Draft must be cleared after Send');
    assert.ok(getElapsedMs() >= 600, 'Adapter must wait until Send button unlocks (~600ms)');
  }

  // C6b: Permanently disabled Send button + Quill preventDefault() on Enter with draft intact -> fails honestly (ok:false, submitted:false)
  {
    const { sb, editor, sendBtn, sendCmd } = buildGeminiAttachVm({ unlockAfterMs: null });
    const res = await sendCmd('dispatch', {
      prompt: 'Unsent draft behind disabled upload chip',
      files: [{ fileName: 'broken.md', mimeType: 'text/markdown', dataBase64: Buffer.from('test').toString('base64') }],
      autoSubmit: true,
    });
    assert.equal(res.ok, false, `Must NOT return false-positive ok:true when draft remains unsent: ${JSON.stringify(res)}`);
    assert.equal(res.submitted, false, 'Must report submitted:false when Send stays aria-disabled and draft remains in .ql-editor');
    assert.equal(sendBtn.clicked, 0, 'Disabled Send button must never be clicked');
    assert.equal(res.error, 'send_button_disabled');
    assert.equal(res.submitDiagnostics?.sendButtonFound, true);
    assert.equal(res.submitDiagnostics?.sendButtonEnabled, false);
    assert.ok((editor.innerText || editor.textContent || '').includes('Unsent draft behind disabled upload chip'));
    // Direct adapter submitForm() also returns false (never tricked by Quill keydown preventDefault alone)
    const directSub = await sb.window.__mcpSilentAdapter.submitForm();
    assert.equal(directSub, false);
  }
}

// ---------- Test C7: Gemini Web mechanical DOM Chat/Task ('对话'/'任务') mode auto-switch ----------
{
  const silentSrc = fs.readFileSync(path.join(path.resolve(extDir), 'content', 'gemini_silent_bridge.js'), 'utf8');
  const buildGeminiWorkModeVm = ({
    pathname = '/app',
    chatLabel = '对话',
    taskLabel = '任务',
    initialMode = 'chat',
    includeToggle = true,
    toggleWorks = true,
  } = {}) => {
    const root = new MockEl('div');
    // Sidebar decoys that must NEVER be clicked as work-mode toggles
    const sidenav = new MockEl('nav', { role: 'navigation' });
    const newChatDecoy = new MockEl('button', { 'aria-label': '发起新对话' }, '发起新对话');
    sidenav.appendChild(newChatDecoy);
    root.appendChild(sidenav);

    const composer = new MockEl('div', { class: 'input-area-container' });
    const richTa = new MockEl('rich-textarea', { 'data-placeholder': initialMode === 'task' ? '描述任务' : '问问 Gemini' });
    const editor = new MockEl('div', { class: 'ql-editor', contenteditable: 'true', role: 'textbox' });
    editor.innerText = '';
    editor.focus = () => {};
    editor.dispatchEvent = () => true;
    richTa.appendChild(editor);
    composer.appendChild(richTa);

    let chatBtn = null;
    let taskBtn = null;
    let currentMode = initialMode;
    if (includeToggle) {
      const toggleGroup = new MockEl('div', { class: 'work-mode-toggle-group' });
      chatBtn = new MockEl('button', { 'aria-pressed': initialMode === 'chat' ? 'true' : 'false' }, chatLabel);
      taskBtn = new MockEl('button', { 'aria-pressed': initialMode === 'task' ? 'true' : 'false' }, taskLabel);
      chatBtn.click = () => {
        chatBtn.clicked++;
        if (toggleWorks) {
          currentMode = 'chat';
          chatBtn.setAttribute('aria-pressed', 'true');
          taskBtn.setAttribute('aria-pressed', 'false');
          richTa.setAttribute('data-placeholder', '问问 Gemini');
        }
      };
      taskBtn.click = () => {
        taskBtn.clicked++;
        if (toggleWorks) {
          currentMode = 'task';
          taskBtn.setAttribute('aria-pressed', 'true');
          chatBtn.setAttribute('aria-pressed', 'false');
          richTa.setAttribute('data-placeholder', '描述任务');
        }
      };
      toggleGroup.appendChild(chatBtn);
      toggleGroup.appendChild(taskBtn);
      composer.appendChild(toggleGroup);
    }

    const sendBtn = new MockEl('button', { class: 'send-button', 'aria-label': '发送', 'aria-disabled': 'false' }, '发送');
    sendBtn.click = () => {
      sendBtn.clicked++;
      editor.innerText = '';
      editor._text = '';
    };
    composer.appendChild(sendBtn);
    root.appendChild(composer);

    const msgListeners = [];
    const sb = {
      console,
      URL,
      Blob,
      Buffer,
      Uint8Array,
      File: class MockFile { constructor(parts, name, opts = {}) { this.name = name; this.type = opts.type || ''; } },
      location: { hostname: 'gemini.google.com', pathname, href: `https://gemini.google.com${pathname}`, origin: 'https://gemini.google.com' },
      document: {
        title: 'Google Gemini',
        documentElement: { dataset: {} },
        querySelector: (s) => root.querySelector(s),
        querySelectorAll: (s) => root.querySelectorAll(s),
        getElementsByTagName: () => new Array(50),
        createElement: (t) => new MockEl(t),
        addEventListener: () => {},
        dispatchEvent: () => true,
      },
      window: {
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
        addEventListener: () => {},
        dispatchEvent: () => true,
      },
      chrome: {
        runtime: {
          sendMessage: () => Promise.resolve({ ok: true }),
          onMessage: { addListener: (fn) => msgListeners.push(fn) },
        },
      },
      Event: class MockEvent { constructor(t, o) { this.type = t; this.opts = o; } },
      InputEvent: class MockInputEvent { constructor(t, o) { this.type = t; this.data = o?.data; } },
      KeyboardEvent: class MockKeyboardEvent { constructor(t, o) { this.type = t; this.key = o?.key; this.cancelable = !!o?.cancelable; } },
      CustomEvent: class MockCustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
      setTimeout: (fn) => { fn(); return 1; },
      setInterval: () => 1,
      clearInterval: () => {},
    };
    sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(silentSrc, sb);
    const sendCmd = (action, payload) => new Promise((resolve) => {
      msgListeners[0]({ type: 'supervisor:cmd', action, payload }, {}, resolve);
    });
    return { sendCmd, chatBtn, taskBtn, sendBtn, newChatDecoy, getMode: () => currentMode };
  };

  // C7a: Fresh /app in '对话' mode -> default dispatch mechanically clicks '任务' before sending
  {
    const { sendCmd, chatBtn, taskBtn, sendBtn, newChatDecoy } = buildGeminiWorkModeVm({ initialMode: 'chat' });
    const preProbe = await sendCmd('inspect', { summaryOnly: true });
    assert.equal(preProbe.geminiWorkMode, 'chat');
    const disp = await sendCmd('dispatch', { prompt: 'Run red-team hygiene audit', autoSubmit: true });
    assert.equal(disp.ok, true, `Default task-mode dispatch must succeed: ${JSON.stringify(disp)}`);
    assert.equal(disp.geminiWorkMode, 'task');
    assert.equal(disp.geminiWorkModeChanged, true);
    assert.equal(disp.geminiWorkModeWarning, '');
    assert.equal(taskBtn.clicked, 1);
    assert.equal(chatBtn.clicked, 0);
    assert.equal(newChatDecoy.clicked, 0);
    assert.equal(sendBtn.clicked, 1);
    const postProbe = await sendCmd('inspect', { summaryOnly: true });
    assert.equal(postProbe.geminiWorkMode, 'task');
  }

  // C7b: Already in '任务' mode -> idempotent, zero extra toggle clicks
  {
    const { sendCmd, taskBtn, sendBtn } = buildGeminiWorkModeVm({ initialMode: 'task' });
    const disp = await sendCmd('dispatch', { prompt: 'Already in task mode', autoSubmit: true });
    assert.equal(disp.ok, true);
    assert.equal(disp.geminiWorkMode, 'task');
    assert.equal(disp.geminiWorkModeChanged, false);
    assert.equal(taskBtn.clicked, 0);
    assert.equal(sendBtn.clicked, 1);
  }

  // C7c: English 'Chat'/'Tasks' labels + explicit intervene(select_gemini_mode)
  {
    const { sendCmd, chatBtn, taskBtn } = buildGeminiWorkModeVm({ chatLabel: 'Chat', taskLabel: 'Tasks', initialMode: 'chat' });
    const r1 = await sendCmd('intervene', { interveneAction: 'select_gemini_mode', geminiMode: 'task' });
    assert.equal(r1.ok, true);
    assert.equal(r1.before, 'chat');
    assert.equal(r1.after, 'task');
    assert.equal(r1.changed, true);
    assert.equal(taskBtn.clicked, 1);
    const r2 = await sendCmd('intervene', { interveneAction: 'select_gemini_mode', geminiMode: 'chat' });
    assert.equal(r2.ok, true);
    assert.equal(r2.before, 'task');
    assert.equal(r2.after, 'chat');
    assert.equal(chatBtn.clicked, 1);
  }

  // C7d: Fail-closed when toggle pair exists but mechanical click fails to flip state
  {
    const { sendCmd, sendBtn } = buildGeminiWorkModeVm({ initialMode: 'chat', toggleWorks: false });
    const disp = await sendCmd('dispatch', { prompt: 'Must not send in wrong chat mode', autoSubmit: true });
    assert.equal(disp.ok, false);
    assert.equal(disp.error, 'gemini_work_mode_switch_failed');
    assert.equal(disp.inserted, false);
    assert.equal(disp.submitted, false);
    assert.equal(sendBtn.clicked, 0, 'Must NOT submit prompt when mechanical Task-mode switch failed');
  }

  // C7e: Existing /app/<id> conversation (toggle hidden by Gemini) -> skips gracefully with zero warning
  {
    const { sendCmd, sendBtn } = buildGeminiWorkModeVm({ pathname: '/app/ec4ceb749cc802e7', includeToggle: false });
    const disp = await sendCmd('dispatch', { prompt: 'Follow-up nudge in active task thread', autoSubmit: true });
    assert.equal(disp.ok, true);
    assert.equal(disp.geminiWorkModeWarning, '');
    assert.equal(sendBtn.clicked, 1);
  }
}

// ---------- Test C8 (ISS-020): AI Studio Build 3-signal quota gate & mechanical grey-button force-click ----------
{
  const runBuildGreyBtnCase = async ({ netSignal = null, backendBuildQuotaExhausted = false, clickClearsDraft = true, mode = 'dispatch' }) => {
    let curDraft = mode === 'rescue' ? 'Stuck draft waiting behind grey false-locked button' : '';
    const sb = makeSandbox({ siteMode: 'aistudio_build', draft: curDraft });
    if (netSignal) {
      if (!sb.sandbox.document.documentElement) sb.sandbox.document.documentElement = { dataset: {} };
      if (!sb.sandbox.document.documentElement.dataset) sb.sandbox.document.documentElement.dataset = {};
      sb.sandbox.document.documentElement.dataset.mcpNetSignal = JSON.stringify(netSignal);
    }
    sb.adapter.captureComposerSnapshot = () => ({ draft: curDraft });
    sb.adapter.insertText = async (txt) => { curDraft = String(txt || ''); return true; };
    sb.adapter.submitForm = async () => false; // Simulate upstream adapter refusing to click aria-disabled button
    const greyBtn = new MockEl('button', { class: 'send-button', 'aria-label': '发送', 'aria-disabled': 'true' }, '发送');
    greyBtn.disabled = false; // Real AI Studio Build ISS-020 state: disabled=false, aria-disabled="true"
    greyBtn.click = () => {
      greyBtn.clicked++;
      if (clickClearsDraft) curDraft = '';
    };
    const origQsa = sb.sandbox.document.querySelectorAll.bind(sb.sandbox.document);
    sb.sandbox.document.querySelectorAll = (sel) => {
      if (sel.includes('button.send-button')) return [greyBtn];
      return origQsa(sel);
    };
    const res = mode === 'rescue'
      ? await sb.handle('intervene', {
          interveneAction: 'rescue',
          desiredModel: 'carbon',
          backendBuildQuotaExhausted,
          backendBuildQuotaReason: backendBuildQuotaExhausted ? 'buildQuotaExhaustedAt=active' : '',
        })
      : await sb.handle('dispatch', {
          prompt: 'Audit ATP repo cleanly',
          desiredModel: 'carbon',
          backendBuildQuotaExhausted,
          backendBuildQuotaReason: backendBuildQuotaExhausted ? 'buildQuotaExhaustedAt=active' : '',
          autoSubmit: true,
        });
    return { res, greyBtn, curDraft: () => curDraft };
  };

  // C8a: Pure ISS-020 false lock (grey button, NO 429, NO backend exhaustion) -> mechanically clicks grey button & succeeds
  {
    const { res, greyBtn } = await runBuildGreyBtnCase({ netSignal: { httpStatus: 200 }, backendBuildQuotaExhausted: false });
    assert.equal(res.ok, true, `ISS-020 false lock must mechanically force-click grey button: ${JSON.stringify(res)}`);
    assert.equal(res.submitted, true);
    assert.equal(greyBtn.clicked, 1);
    assert.equal(res.forceClick?.succeeded, true);
    assert.equal(res.buildQuotaTripleCheck?.confirmedExhausted, false);
    assert.equal(res.buildQuotaTripleCheck?.shouldForceClick, true);
  }

  // C8b-1: Only HTTP 429 + grey button (backend quota NOT exhausted) -> still mechanically force-clicks
  {
    const { res, greyBtn } = await runBuildGreyBtnCase({ netSignal: { httpStatus: 429, quotaKind: 'daily' }, backendBuildQuotaExhausted: false });
    assert.equal(res.ok, true);
    assert.equal(res.submitted, true);
    assert.equal(greyBtn.clicked, 1);
    assert.equal(res.buildQuotaTripleCheck?.http429, true);
    assert.equal(res.buildQuotaTripleCheck?.backendQuotaExhausted, false);
    assert.equal(res.buildQuotaTripleCheck?.confirmedExhausted, false);
  }

  // C8b-2: Only backend quota exhausted + grey button (NO HTTP 429) -> still mechanically force-clicks
  {
    const { res, greyBtn } = await runBuildGreyBtnCase({ netSignal: { httpStatus: 200 }, backendBuildQuotaExhausted: true });
    assert.equal(res.ok, true);
    assert.equal(res.submitted, true);
    assert.equal(greyBtn.clicked, 1);
    assert.equal(res.buildQuotaTripleCheck?.http429, false);
    assert.equal(res.buildQuotaTripleCheck?.backendQuotaExhausted, true);
    assert.equal(res.buildQuotaTripleCheck?.confirmedExhausted, false);
  }

  // C8c: ALL 3 signals true (HTTP 429 + backend quota exhausted + grey button) -> confirmed exhausted, zero clicks
  {
    const { res, greyBtn } = await runBuildGreyBtnCase({ netSignal: { httpStatus: 429, quotaKind: 'daily' }, backendBuildQuotaExhausted: true });
    assert.equal(res.ok, false);
    assert.equal(res.submitted, false);
    assert.equal(res.error, 'build_quota_exhausted_confirmed');
    assert.equal(greyBtn.clicked, 0, 'Must NOT force-click when all 3 exhaustion signals are simultaneously true');
    assert.equal(res.buildQuotaTripleCheck?.confirmedExhausted, true);
    assert.equal(res.buildQuotaTripleCheck?.shouldForceClick, false);
  }

  // C8d: rescue also mechanically force-clicks stuck draft behind grey false-locked button
  {
    const { res, greyBtn } = await runBuildGreyBtnCase({ netSignal: { httpStatus: 200 }, backendBuildQuotaExhausted: false, mode: 'rescue' });
    assert.equal(res.ok, true, `rescue must mechanically force-click ISS-020 grey button: ${JSON.stringify(res)}`);
    assert.equal(res.submitted, true);
    assert.equal(greyBtn.clicked, 1);
    assert.equal(res.forceClick?.succeeded, true);
  }

  // C8e: When synthetic DOM btn.click() is ignored (isTrusted=false), falls back to chrome.debugger trusted_click via background.js
  {
    let curDraft = 'Stuck draft needing isTrusted=true debugger click';
    const sb = makeSandbox({ siteMode: 'aistudio_build', draft: curDraft });
    sb.adapter.captureComposerSnapshot = () => ({ draft: curDraft });
    sb.adapter.insertText = async (txt) => { curDraft = String(txt || ''); return true; };
    sb.adapter.submitForm = async () => false;
    const greyBtn = new MockEl('button', { class: 'send-button', 'aria-label': '发送', 'aria-disabled': 'true' }, '发送');
    greyBtn.disabled = false;
    greyBtn.getBoundingClientRect = () => ({ left: 260, top: 820, width: 36, height: 36, right: 296, bottom: 856 });
    // Synthetic click does nothing (simulates Angular rejecting isTrusted=false)
    greyBtn.click = () => { greyBtn.clicked++; };
    const origQsa = sb.sandbox.document.querySelectorAll.bind(sb.sandbox.document);
    sb.sandbox.document.querySelectorAll = (sel) => {
      if (sel.includes('button.send-button')) return [greyBtn];
      return origQsa(sel);
    };
    const trustedMsgs = [];
    sb.sandbox.chrome = {
      runtime: {
        sendMessage: (msg, cb) => {
          trustedMsgs.push(msg);
          if (msg && msg.type === 'supervisor:trusted_click') {
            curDraft = '';
            const resp = { ok: true, trustedClick: true, x: msg.x, y: msg.y };
            if (typeof cb === 'function') cb(resp);
            return Promise.resolve(resp);
          }
          if (typeof cb === 'function') cb({ ok: true });
          return Promise.resolve({ ok: true });
        },
      },
    };
    const res = await sb.handle('intervene', {
      interveneAction: 'rescue',
      desiredModel: 'carbon',
      backendBuildQuotaExhausted: false,
    });
    assert.equal(res.ok, true, `trusted_click fallback must submit when DOM click fails: ${JSON.stringify(res)}`);
    assert.equal(res.submitted, true);
    assert.equal(res.forceClick?.via, 'chrome_debugger_trusted_click');
    assert.equal(trustedMsgs.length, 1);
    assert.equal(trustedMsgs[0].type, 'supervisor:trusted_click');
    assert.equal(trustedMsgs[0].x, 278);
    assert.equal(trustedMsgs[0].y, 838);
  }
}

// ---------- Test C9 (ISS-021): Gemini Task-mode icon-ligature/Shadow-DOM/dropdown detection, fail-closed unready guard & + menu MCP auto-enable ----------
{
  const runtimeContentSrc = fs.readFileSync(path.join(__TEST_DIR, '..', 'extension', 'runtime', 'supervisor_content.js'), 'utf8');
  const silentAdapterSrc = fs.readFileSync(path.join(__TEST_DIR, '..', 'extension', 'runtime', 'gemini_silent_adapter.js'), 'utf8');
  const buildLiveSilentVm = ({ setupDom, pathname = '/app' }) => {
    const root = new MockEl('div', { id: 'gemini-root' });
    const composer = new MockEl('div', { class: 'input-area-container' });
    const richTa = new MockEl('rich-textarea', { 'data-placeholder': '问问 Gemini' });
    const editor = new MockEl('div', { class: 'ql-editor', contenteditable: 'true', role: 'textbox' });
    editor.innerText = '';
    editor.focus = () => {};
    editor.dispatchEvent = () => true;
    richTa.appendChild(editor);
    composer.appendChild(richTa);
    const sendBtn = new MockEl('button', { class: 'send-button', 'aria-label': '发送', 'aria-disabled': 'false' }, '发送');
    sendBtn.click = () => { sendBtn.clicked++; editor.innerText = ''; editor._text = ''; };
    composer.appendChild(sendBtn);
    root.appendChild(composer);
    const extras = setupDom ? setupDom({ root, composer, richTa, editor, sendBtn }) : {};

    const msgListeners = [];
    const sb = {
      console,
      URL,
      Blob,
      Buffer,
      Uint8Array,
      File: class MockFile { constructor(parts, name, opts = {}) { this.name = name; this.type = opts.type || ''; } },
      location: { hostname: 'gemini.google.com', pathname, href: `https://gemini.google.com${pathname}`, origin: 'https://gemini.google.com' },
      document: {
        title: 'Google Gemini',
        body: root,
        documentElement: { dataset: {} },
        querySelector: (s) => root.querySelector(s),
        querySelectorAll: (s) => root.querySelectorAll(s),
        getElementsByTagName: () => new Array(50),
        createElement: (t) => new MockEl(t),
        addEventListener: () => {},
        dispatchEvent: () => true,
      },
      window: {
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
        addEventListener: () => {},
        dispatchEvent: () => true,
      },
      chrome: {
        runtime: {
          sendMessage: () => Promise.resolve({ ok: true }),
          onMessage: { addListener: (fn) => msgListeners.push(fn) },
        },
      },
      Event: class MockEvent { constructor(t, o) { this.type = t; this.opts = o; } },
      InputEvent: class MockInputEvent { constructor(t, o) { this.type = t; this.data = o?.data; } },
      KeyboardEvent: class MockKeyboardEvent { constructor(t, o) { this.type = t; this.key = o?.key; this.cancelable = !!o?.cancelable; } },
      CustomEvent: class MockCustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
      setTimeout: (fn) => { fn(); return 1; },
      setInterval: () => 1,
      clearInterval: () => {},
    };
    sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(`${silentAdapterSrc}\n${runtimeContentSrc}\nchrome.runtime.onMessage.addListener((m,s,sr)=>{if(!m||m.type!=="supervisor:cmd")return!1;__mcpSupervisorHandleCmd(m.action,m.payload).then(sr);return!0;});`, sb);
    const sendCmd = (action, payload) => new Promise((resolve) => {
      msgListeners[0]({ type: 'supervisor:cmd', action, payload }, {}, resolve);
    });
    return { sendCmd, root, composer, richTa, sendBtn, ...extras };
  };

  // C9a: <mat-icon> ligature + aria-label short-circuit fix + Spark Beta label inside Shadow DOM
  {
    const { sendCmd, taskToggle, sendBtn } = buildLiveSilentVm({
      setupDom: ({ composer, richTa }) => {
        const shadowHost = new MockEl('div', { class: 'mode-shadow-host' });
        const shadowRoot = new MockEl('div', { class: 'shadow-root' });
        shadowHost.shadowRoot = shadowRoot;
        const chatToggle = new MockEl('mat-button-toggle', { 'aria-label': '对话', 'aria-pressed': 'true' }, '', [
          new MockEl('mat-icon', {}, 'chat_bubble'),
        ]);
        const taskToggle = new MockEl('mat-button-toggle', { 'aria-pressed': 'false' }, 'Spark', [
          new MockEl('mat-icon', {}, 'auto_awesome'),
          new MockEl('span', { class: 'beta-badge' }, 'Beta'),
        ]);
        taskToggle.click = () => {
          taskToggle.clicked++;
          chatToggle.setAttribute('aria-pressed', 'false');
          taskToggle.setAttribute('aria-pressed', 'true');
          richTa.setAttribute('data-placeholder', '描述任务');
        };
        shadowRoot.appendChild(chatToggle);
        shadowRoot.appendChild(taskToggle);
        composer.appendChild(shadowHost);
        return { chatToggle, taskToggle };
      },
    });
    const disp = await sendCmd('dispatch', { prompt: 'Audit via Spark Beta shadow toggle', autoSubmit: true });
    assert.equal(disp.ok, true, `Shadow DOM + mat-icon Spark Beta toggle must switch cleanly: ${JSON.stringify(disp)}`);
    assert.equal(disp.geminiWorkMode, 'task');
    assert.equal(disp.geminiWorkModeChanged, true);
    assert.equal(taskToggle.clicked, 1);
    assert.equal(sendBtn.clicked, 1);
  }

  // C9b: Single dropdown work-mode switcher flips Chat -> Task
  {
    const { sendCmd, ddBtn, optTask, sendBtn } = buildLiveSilentVm({
      setupDom: ({ root, composer, richTa }) => {
        const ddBtn = new MockEl('button', { class: 'work-mode-switch', 'aria-haspopup': 'menu', 'aria-label': '工作模式：当前为对话' }, '对话');
        const menu = new MockEl('div', { class: 'gem-menu', role: 'menu' });
        const optChat = new MockEl('button', { role: 'menuitemradio' }, '对话');
        const optTask = new MockEl('button', { role: 'menuitemradio' }, 'Agent');
        menu.appendChild(optChat);
        menu.appendChild(optTask);
        ddBtn.click = () => { ddBtn.clicked++; root.appendChild(menu); };
        optTask.click = () => {
          optTask.clicked++;
          ddBtn._text = 'Agent';
          ddBtn.setAttribute('aria-label', '工作模式：当前为Agent');
          richTa.setAttribute('data-placeholder', '描述任务');
          menu.remove();
        };
        composer.appendChild(ddBtn);
        return { ddBtn, optTask };
      },
    });
    const disp = await sendCmd('dispatch', { prompt: 'Switch via single dropdown', autoSubmit: true });
    assert.equal(disp.ok, true, `Dropdown mode switcher must flip to task: ${JSON.stringify(disp)}`);
    assert.equal(disp.geminiWorkMode, 'task');
    assert.equal(ddBtn.clicked, 1);
    assert.equal(optTask.clicked, 1);
    assert.equal(sendBtn.clicked, 1);
  }

  // C9c: Fail-closed (gemini_task_mode_and_mcp_unready) on 0-turn fresh /app when Task toggle is absent AND native :3008 MCP is unmounted
  {
    const { sendCmd, sendBtn } = buildLiveSilentVm({ pathname: '/app' });
    const disp = await sendCmd('dispatch', { prompt: 'Must refuse tool-less chat submission', autoSubmit: true });
    assert.equal(disp.ok, false);
    assert.equal(disp.error, 'gemini_task_mode_and_mcp_unready');
    assert.equal(disp.inserted, false);
    assert.equal(disp.submitted, false);
    assert.equal(sendBtn.clicked, 0);
    // Explicit geminiMode: 'chat' is still allowed when caller intentionally wants Chat mode
    const chatDisp = await sendCmd('dispatch', { prompt: 'Intentional chat query', geminiMode: 'chat', autoSubmit: true });
    assert.equal(chatDisp.ok, true);
    assert.equal(sendBtn.clicked, 1);
  }

  // C9d: + menu MCP connector auto-enable mounts omniroute/gemigravity connector (when geminiMode='chat' or Task toggle is present)
  {
    const { sendCmd, plusBtn, mcpMenuItem, sendBtn } = buildLiveSilentVm({
      setupDom: ({ root, composer }) => {
        const plusBtn = new MockEl('button', { 'aria-label': '上传和工具' }, '', [new MockEl('mat-icon', {}, 'add')]);
        const menu = new MockEl('div', { class: 'gem-menu', role: 'menu' });
        const mcpMenuItem = new MockEl('button', { role: 'menuitemcheckbox', 'aria-checked': 'false' }, 'gemigravity-omniroute-mcp');
        menu.appendChild(mcpMenuItem);
        plusBtn.click = () => { plusBtn.clicked++; root.appendChild(menu); };
        mcpMenuItem.click = () => {
          mcpMenuItem.clicked++;
          mcpMenuItem.setAttribute('aria-checked', 'true');
          composer.appendChild(new MockEl('button', { class: 'mcp-chip', 'aria-label': 'omniroute-0de92e02' }, 'omniroute'));
          menu.remove();
        };
        composer.appendChild(plusBtn);
        return { plusBtn, mcpMenuItem };
      },
    });
    // Task mode must STILL refuse to silently submit into Chat mode when the Task toggle is absent, even after MCP auto-mounts
    const taskBlocked = await sendCmd('dispatch', { prompt: 'Must not silently fall back to Chat mode', geminiMode: 'task', autoSubmit: true });
    assert.equal(taskBlocked.ok, false, 'Task mode must fail closed when Task toggle is missing even if MCP mounts');
    assert.equal(taskBlocked.error, 'gemini_work_mode_toggle_not_found');
    assert.equal(taskBlocked.nativeStreamableMcpMounted, true);
    assert.equal(plusBtn.clicked, 1);
    assert.equal(mcpMenuItem.clicked, 1);
    assert.equal(sendBtn.clicked, 0);
    // Explicit chat mode proceeds once MCP is mounted
    const disp = await sendCmd('dispatch', { prompt: 'Run via auto-enabled + menu MCP connector', geminiMode: 'chat', autoSubmit: true });
    assert.equal(disp.ok, true, `Expected explicit chat dispatch with auto-enabled MCP to succeed: ${JSON.stringify(disp)}`);
    assert.equal(disp.nativeStreamableMcpMounted, true);
    assert.equal(sendBtn.clicked, 1);
  }

  // C9e: + menu ignores sidebar New-chat '+' decoy, blocks destructive/manage menu items, dismisses stray open menus, and dropdown handles subtitle spans
  {
    let escapeCount = 0;
    const { sendCmd, newChatDecoy, plusBtn, manageItem, disconnectItem, backdrop, sendBtn } = buildLiveSilentVm({
      setupDom: ({ root, composer }) => {
        const sidenav = new MockEl('nav', { role: 'navigation' });
        const newChatDecoy = new MockEl('button', { 'aria-label': '发起新对话' }, '', [new MockEl('mat-icon', {}, 'add')]);
        sidenav.appendChild(newChatDecoy);
        root.appendChild(sidenav);
        const plusBtn = new MockEl('button', { 'aria-label': '上传和工具' }, '', [new MockEl('mat-icon', {}, 'add')]);
        const menu = new MockEl('div', { class: 'gem-menu', role: 'menu' });
        const manageItem = new MockEl('button', { role: 'menuitem' }, '管理已连接的应用');
        const disconnectItem = new MockEl('button', { role: 'menuitem' }, 'Disconnect gemigravity-omniroute');
        const backdrop = new MockEl('div', { class: 'cdk-overlay-backdrop' });
        backdrop.click = () => { backdrop.clicked++; menu.remove(); backdrop.remove(); };
        menu.dispatchEvent = (ev) => { if (ev && ev.key === 'Escape') escapeCount++; return true; };
        menu.appendChild(manageItem);
        menu.appendChild(disconnectItem);
        plusBtn.click = () => { plusBtn.clicked++; root.appendChild(backdrop); root.appendChild(menu); };
        composer.appendChild(plusBtn);
        return { newChatDecoy, plusBtn, manageItem, disconnectItem, backdrop, menu };
      },
    });
    const disp = await sendCmd('dispatch', { prompt: 'Never click destructive or manage items', autoSubmit: true });
    assert.equal(disp.ok, false);
    assert.equal(disp.error, 'gemini_task_mode_and_mcp_unready');
    assert.equal(newChatDecoy.clicked, 0, 'Must never click sidebar New-chat + decoy');
    assert.equal(plusBtn.clicked, 1);
    assert.equal(manageItem.clicked, 0, 'Must never click Manage connected apps');
    assert.equal(disconnectItem.clicked, 0, 'Must never click Disconnect MCP item');
    assert.ok(escapeCount >= 1 && backdrop.clicked >= 1, 'Must dismiss open + menu via Escape/backdrop when no safe MCP item is present');
    assert.equal(sendBtn.clicked, 0);
  }

  // C9f: Detached unchecked + menu MCP item stays fail-closed, and select_gemini_mode respects existing turns on /app
  {
    const { sendCmd, root, mcpMenuItem, sendBtn } = buildLiveSilentVm({
      setupDom: ({ root, composer }) => {
        const plusBtn = new MockEl('button', { 'aria-label': '上传和工具' }, '', [new MockEl('mat-icon', {}, 'add')]);
        const menu = new MockEl('div', { class: 'gem-menu', role: 'menu' });
        const mcpMenuItem = new MockEl('button', { role: 'menuitemcheckbox', 'aria-checked': 'false' }, 'gemigravity-omniroute-mcp');
        menu.appendChild(mcpMenuItem);
        plusBtn.click = () => { plusBtn.clicked++; root.appendChild(menu); };
        // Menu closes on click without flipping aria-checked='true' or mounting any connector chip
        mcpMenuItem.click = () => { mcpMenuItem.clicked++; menu.remove(); };
        composer.appendChild(plusBtn);
        return { mcpMenuItem };
      },
    });
    const disp = await sendCmd('dispatch', { prompt: 'Must stay fail-closed on failed connector click', autoSubmit: true });
    assert.equal(mcpMenuItem.clicked, 1);
    assert.equal(disp.ok, false);
    assert.equal(disp.error, 'gemini_task_mode_and_mcp_unready');
    assert.equal(disp.nativeStreamableMcpMounted, false);
    assert.equal(sendBtn.clicked, 0);

    // Simulate an already-started conversation still at pathname '/app'
    root.appendChild(new MockEl('user-query', {}, 'Existing prompt'));
    root.appendChild(new MockEl('model-response', {}, 'Existing reply'));
    const ivRes = await sendCmd('intervene', { interveneAction: 'select_gemini_mode', geminiMode: 'task' });
    assert.equal(ivRes.ok, true);
    assert.equal(ivRes.skipped, true);
    assert.equal(ivRes.reason, 'conversation_already_started');
  }

  // C9g: Shadow-DOM decoys inside <bard-sidenav> (>4500 nodes) never starve or spoof composer discovery, and shadow-hosted '+' button inside composer matches closestDeep
  {
    const { sendCmd, decoyChip, decoyTaskBtn, plusBtn, mcpMenuItem, sendBtn } = buildLiveSilentVm({
      setupDom: ({ root, composer }) => {
        // Prepend a huge <bard-sidenav> (>4500 nodes + shadow-hosted decoys) BEFORE composer
        const bigNav = new MockEl('bard-sidenav', {});
        for (let i = 0; i < 4600; i++) {
          bigNav.appendChild(new MockEl('span', {}, `hist-${i}`));
        }
        const navShadowHost = new MockEl('div', { class: 'nav-shadow-host' });
        const navShadowRoot = new MockEl('div', { class: 'nav-shadow-root' });
        navShadowHost.shadowRoot = navShadowRoot;
        const decoyChip = new MockEl('button', { class: 'mcp-chip', 'aria-label': 'streamable-3008' }, 'streamable-3008');
        const decoyChatBtn = new MockEl('button', { 'aria-pressed': 'true' }, 'Chat');
        const decoyTaskBtn = new MockEl('button', { 'aria-pressed': 'false' }, 'Task');
        navShadowRoot.appendChild(decoyChip);
        navShadowRoot.appendChild(decoyChatBtn);
        navShadowRoot.appendChild(decoyTaskBtn);
        bigNav.appendChild(navShadowHost);
        // Insert bigNav BEFORE composer in document.body.children
        root.children.unshift(bigNav);
        bigNav.parent = root;

        // Put real '+' button inside a ShadowRoot under composer (.input-area-container)
        const compToolbarHost = new MockEl('div', { class: 'composer-toolbar-host' });
        const compToolbarShadow = new MockEl('div', { class: 'composer-toolbar-shadow' });
        compToolbarHost.shadowRoot = compToolbarShadow;
        const plusBtn = new MockEl('button', { 'aria-label': 'Upload and tools' }, '', [new MockEl('mat-icon', {}, 'add')]);
        const menu = new MockEl('div', { class: 'gem-menu', role: 'menu' });
        const menuItemHost = new MockEl('div', { class: 'gem-menu-shadow-host' });
        const menuItemShadow = new MockEl('div', { class: 'gem-menu-shadow-root' });
        menuItemHost.shadowRoot = menuItemShadow;
        const mcpMenuItem = new MockEl('button', { role: 'menuitemcheckbox', 'aria-checked': 'false' }, 'gemigravity-omniroute-mcp');
        menuItemShadow.appendChild(mcpMenuItem);
        menu.appendChild(menuItemHost);
        plusBtn.click = () => { plusBtn.clicked++; root.appendChild(menu); };
        mcpMenuItem.click = () => {
          mcpMenuItem.clicked++;
          mcpMenuItem.setAttribute('aria-checked', 'true');
          compToolbarShadow.appendChild(new MockEl('button', { class: 'mcp-chip', 'aria-label': 'omniroute-0de92e02' }, 'omniroute'));
          menu.remove();
        };
        compToolbarShadow.appendChild(plusBtn);
        composer.appendChild(compToolbarHost);
        return { decoyChip, decoyTaskBtn, plusBtn, mcpMenuItem };
      },
    });
    const pre = await sendCmd('inspect', { summaryOnly: true });
    assert.equal(pre.nativeStreamableMcpMounted, false, 'Shadow decoy inside <bard-sidenav> must not spoof nativeStreamableMcpMounted');
    assert.equal(pre.geminiWorkMode, 'chat');
    assert.equal(decoyChip.clicked, 0);
    assert.equal(decoyTaskBtn.clicked, 0);

    const disp = await sendCmd('dispatch', { prompt: 'Shadow-DOM composer + >4500 nav nodes test', geminiMode: 'chat', autoSubmit: true });
    assert.equal(disp.ok, true, `Shadow-hosted + button after 4600 nav nodes must succeed: ${JSON.stringify(disp)}`);
    assert.equal(decoyTaskBtn.clicked, 0, 'Must never click shadow-hosted Task decoy inside <bard-sidenav>');
    assert.equal(plusBtn.clicked, 1);
    assert.equal(mcpMenuItem.clicked, 1);
    assert.equal(disp.nativeStreamableMcpMounted, true);
    assert.equal(sendBtn.clicked, 1);
  }

  // C9h: Live Google Gemini DOM shape — <side-navigation-v2> wraps <bard-sidenav-content><chat-window><chat-spark-toggle><gem-segmented-button>, plus #harness-mcp-v6-badge on document.body must NOT spoof nativeStreamableMcpMounted
  {
    const { sendCmd, chatSeg, taskSeg, taskBtn, sendBtn } = buildLiveSilentVm({
      setupDom: ({ root, composer }) => {
        // Wrap composer inside real live <side-navigation-v2> -> <bard-sidenav-container> -> <bard-sidenav-content> -> <chat-window>
        composer.remove();
        const sideNavV2 = new MockEl('side-navigation-v2', { class: 'content enable-mweb-nav-improvements' });
        const sideNavContent = new MockEl('side-navigation-content', { class: 'ia-redesign' });
        const sideDecoy = new MockEl('button', { 'aria-label': '对话' }, '对话');
        sideNavContent.appendChild(sideDecoy);
        const sidenavContainer = new MockEl('bard-sidenav-container', {});
        const sidenavMain = new MockEl('bard-sidenav-content', {});
        const chatWindow = new MockEl('chat-window', {});
        const sparkToggle = new MockEl('chat-spark-toggle', {});
        const segRow = new MockEl('gem-segmented-button-row', { role: 'group' });
        const chatSeg = new MockEl('gem-segmented-button', { class: 'gem-segmented-button gem-segmented-button-selected' });
        const taskSeg = new MockEl('gem-segmented-button', { class: 'gem-segmented-button' });
        const chatBtn = new MockEl('button', { class: 'mat-ripple gem-segmented-button-action' }, '对话');
        const taskBtn = new MockEl('button', { class: 'mat-ripple gem-segmented-button-action' }, '任务');
        taskBtn.click = () => {
          taskBtn.clicked++;
          chatSeg.className = 'gem-segmented-button';
          chatSeg.setAttribute('class', 'gem-segmented-button');
          taskSeg.className = 'gem-segmented-button gem-segmented-button-selected';
          taskSeg.setAttribute('class', 'gem-segmented-button gem-segmented-button-selected');
        };
        chatSeg.appendChild(chatBtn);
        taskSeg.appendChild(taskBtn);
        segRow.appendChild(chatSeg);
        segRow.appendChild(taskSeg);
        sparkToggle.appendChild(segRow);
        composer.appendChild(sparkToggle);
        chatWindow.appendChild(composer);
        sidenavMain.appendChild(chatWindow);
        sidenavContainer.appendChild(sidenavMain);
        sideNavV2.appendChild(sideNavContent);
        sideNavV2.appendChild(sidenavContainer);
        root.appendChild(sideNavV2);

        // Add real Tampermonkey Auto-Allow badge on document.body (must NEVER spoof nativeStreamableMcpMounted)
        const tmBadge = new MockEl('button', {
          id: 'harness-mcp-v6-badge',
          'aria-label': 'Toggle Gemini Harness MCP Auto-Allow v6.4.3',
        }, 'MCP Allow v6.4.3: AllSafe (0)');
        root.appendChild(tmBadge);
        return { chatSeg, taskSeg, taskBtn };
      },
    });
    const pre = await sendCmd('inspect', { summaryOnly: true });
    assert.equal(pre.nativeStreamableMcpMounted, false, '#harness-mcp-v6-badge must NEVER spoof nativeStreamableMcpMounted');
    assert.equal(pre.geminiWorkMode, 'chat', 'Must detect gem-segmented-button-selected on 对话 inside <side-navigation-v2>');

    const disp = await sendCmd('dispatch', { prompt: 'Switch real chat-spark-toggle to 任务 mode', geminiMode: 'task', autoSubmit: true });
    assert.equal(disp.ok, true, `Must find and flip <chat-spark-toggle> inside <side-navigation-v2>: ${JSON.stringify(disp)}`);
    assert.equal(disp.geminiWorkMode, 'task');
    assert.equal(disp.geminiWorkModeChanged, true);
    assert.equal(taskBtn.clicked, 1);
    assert.ok(String(taskSeg.className).includes('gem-segmented-button-selected'));
    assert.ok(!String(chatSeg.className).includes('gem-segmented-button-selected'));
    assert.equal(sendBtn.clicked, 1);
  }

  // C9i: Shadow-DOM model picker button with <mat-icon>auto_awesome</mat-icon> ligature must strip icon ligature cleanly & never false-trigger 'auto' downgrade
  {
    const { sendCmd } = buildLiveSilentVm({
      pathname: '/app',
      setupDom: ({ root }) => {
        const host = new MockEl('bard-mode-switcher');
        const sr = new MockEl('div', { class: 'shadow-root' });
        host.shadowRoot = sr;
        const mBtn = new MockEl('button', { 'aria-label': '打开模式选择器' }, '');
        mBtn.appendChild(new MockEl('mat-icon', {}, 'auto_awesome'));
        mBtn.appendChild(new MockEl('span', {}, '4 Carbon'));
        sr.appendChild(mBtn);
        root.appendChild(host);
      },
    });
    const insp = await sendCmd('inspect', { summaryOnly: true });
    assert.equal(insp.liveDomModelLabel, '4 Carbon');
    assert.equal(insp.modelDowngraded, false);
  }

  // C9j: select_model strips <mat-icon>flash_on</mat-icon> ligatures (never false-matching Hydrogen) and fails fast with model_option_disabled when Carbon is quota-disabled
  {
    const { sendCmd } = buildLiveSilentVm({
      pathname: '/app',
      setupDom: ({ root }) => {
        const mBtn = new MockEl('button', { 'aria-label': '打开模式选择器' }, '');
        mBtn.appendChild(new MockEl('mat-icon', {}, 'flash_on'));
        mBtn.appendChild(new MockEl('span', {}, '基础 4 Helium'));
        root.appendChild(mBtn);

        const menu = new MockEl('div', { id: 'ng-menu-model-picker', role: 'menu' });
        const carbonOpt = new MockEl(
          'button',
          { role: 'menuitemradio', 'aria-disabled': 'true' },
          '4 Carbon 代码和复杂工作'
        );
        const hydOpt = new MockEl('button', { role: 'menuitemradio', 'aria-disabled': 'true' }, '4 Hydrogen 日常帮助');
        menu.appendChild(carbonOpt);
        menu.appendChild(hydOpt);
        root.appendChild(menu);
      },
    });
    const selCarbon = await sendCmd('intervene', { interveneAction: 'select_model', model: 'carbon' });
    assert.equal(selCarbon.ok, false);
    assert.equal(selCarbon.error, 'model_option_disabled');

    const selHyd = await sendCmd('intervene', { interveneAction: 'select_model', model: 'hydrogen' });
    assert.equal(selHyd.ok, false, 'flash_on icon ligature must not spoof Hydrogen selection');
    assert.equal(selHyd.error, 'model_option_disabled');
  }
}
console.log('ALL SUPERVISOR BRIDGE VM TESTS PASSED (47/47, including ISS-021/ISS-022/ISS-024 model-picker ligature & disabled-option guards)!');
