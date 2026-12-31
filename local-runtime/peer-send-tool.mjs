import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORTS, TIMEOUTS } from './harness-policy.mjs';

const __DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.dirname(__DIR);
const SUPER_DIR = process.env.MCP_SUPERASSISTANT_DIR || path.join(os.homedir(), 'mcp-superassistant');
const DEFAULT_BRIDGE_BASE = process.env.SUPERVISOR_BRIDGE_BASE || `http://127.0.0.1:${PORTS.supervisorBridge}`;
const DEFAULT_BRIDGE_TOKEN_PATH =
  process.env.SUPERVISOR_BRIDGE_TOKEN_PATH || path.join(SUPER_DIR, 'supervisor-bridge.token');
const DEFAULT_GROUP_PATH = path.join(REPO_ROOT, '.runtime', 'blackboard', 'mission-group.json');
const DEFAULT_LOG_PATH = path.join(REPO_ROOT, '.runtime', 'blackboard', 'peer-chat-log.jsonl');
const MAX_SUMMARY_CHARS = 600;

export function computeBridgeCallTimeoutMs(args) {
  const defaultMs = TIMEOUTS.hubDefaultTimeoutMs;
  const maxMs = TIMEOUTS.hubDynamicMaxTimeoutMs;
  const raw = args && typeof args === 'object' ? Number(args.timeoutMs) : NaN;
  if (!Number.isFinite(raw) || raw <= 0) return defaultMs;
  return Math.max(defaultMs, Math.min(maxMs, Math.floor(raw) + 10_000));
}

export const PEER_SEND_TOOL_DEF = {
  name: 'peer_send',
  description:
    'Send a zero-relay pointer envelope directly to a peer worker tab (e.g. build or gemini) via local :17755 Supervisor Bridge.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  inputSchema: {
    type: 'object',
    properties: {
      to: { type: 'string', description: 'Target peer key (e.g. "build" or "gemini").' },
      summary: { type: 'string', description: 'Concise message summary (<=600 chars); put details in artifactPath.' },
      artifactPath: { type: 'string', description: 'Optional shared blackboard or artifact file pointer.' },
      from: { type: 'string', description: 'Optional sender peer key (defaults to gemini/build opposite of to).' },
      tabId: { type: 'integer', description: 'Optional explicit target browser tabId override.' },
      groupPath: { type: 'string', description: 'Optional mission-group.json path override.' },
      dryRun: { type: 'boolean', description: 'If true, preview pointer envelope without dispatching.' },
    },
    required: ['to', 'summary'],
    additionalProperties: false,
  },
};

function fileDigestMeta(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  const buf = fs.readFileSync(filePath);
  const lines = buf.toString('utf8').split(/\r?\n/).length;
  const sha8 = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
  return ` (${buf.length} B, ${lines}L, sha256=${sha8})`;
}

function toolResult(obj, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(obj) }], ...(isError ? { isError: true } : {}) };
}

export async function executeNativePeerSend(rawArgs, opts = {}) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const workspaceRoot = opts.workspaceRoot || REPO_ROOT;
  const bridgeBase = String(opts.bridgeUrl || DEFAULT_BRIDGE_BASE).replace(/\/+$/, '');
  const tokenPath = opts.bridgeTokenPath || DEFAULT_BRIDGE_TOKEN_PATH;
  const to = String(args.to || '').trim();
  const summary = String(args.summary || '').trim();
  const from = String(args.from || (to.toLowerCase() === 'build' ? 'gemini' : 'build')).trim();
  const dryRun = Boolean(args.dryRun);

  if (!to) return toolResult({ ok: false, error: 'to is required (e.g. build or gemini)' }, true);
  if (from === to) return toolResult({ ok: false, error: 'Cannot send message to self' }, true);
  if (!summary || summary.length > MAX_SUMMARY_CHARS) {
    return toolResult({ ok: false, error: `summary required and must be <= ${MAX_SUMMARY_CHARS} chars (got ${summary.length})` }, true);
  }

  const groupPath = args.groupPath
    ? path.resolve(workspaceRoot, String(args.groupPath))
    : (opts.defaultGroupPath || DEFAULT_GROUP_PATH);
  const hasGroup = Boolean(groupPath && fs.existsSync(groupPath));
  const group = hasGroup ? JSON.parse(fs.readFileSync(groupPath, 'utf8')) : null;

  if (group && group.peers && !group.peers[to] && typeof args.tabId !== 'number') {
    return toolResult({ ok: false, error: `Unknown peer '${to}'; allowed: ${Object.keys(group.peers).join(', ')}` }, true);
  }
  const maxHops = Number(group?.maxHops || 6);
  const hopCount = Number(group?.hopCount || 0);
  if (group && hopCount >= maxHops) {
    return toolResult({ ok: false, error: `HOP_LIMIT_REACHED (${hopCount}/${maxHops})` }, true);
  }

  const rawFile = String(args.artifactPath || group?.blackboard || '').trim();
  const file = rawFile ? path.resolve(workspaceRoot, rawFile) : '';
  if (file && !fs.existsSync(file)) {
    return toolResult({ ok: false, error: `Pointer file does not exist: ${file}` }, true);
  }

  let token = '';
  try { if (tokenPath && fs.existsSync(tokenPath)) token = fs.readFileSync(tokenPath, 'utf8').trim(); } catch {}
  const rpc = async (action, tabId, payload = {}, timeoutSec = 25) => {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (token) headers['X-Supervisor-Token'] = token;
    const body = typeof tabId === 'number' ? { action, tabId, payload, timeoutSec } : { action, payload, timeoutSec };
    const res = await fetch(`${bridgeBase}/supervisor/rpc`, { method: 'POST', headers, body: JSON.stringify(body) });
    const txt = await res.text();
    try { return JSON.parse(txt); } catch { return { ok: false, status: res.status, raw: txt.slice(0, 300) }; }
  };

  let targetTabId = typeof args.tabId === 'number' ? args.tabId : Number(group?.peers?.[to]?.tabId || 0);
  if (!targetTabId && !dryRun) {
    const lw = await rpc('list_workers', undefined, {}, 12);
    const workers = Array.isArray(lw?.workers) ? lw.workers : [];
    const wantGemini = to.toLowerCase().includes('gemini');
    const hit = workers.find((w) => w && w.responsive !== false && (wantGemini ? w.site === 'Gemini' : w.site === 'AI Studio'));
    if (hit && typeof hit.tabId === 'number') targetTabId = hit.tabId;
  }
  if (!targetTabId && !dryRun) {
    return toolResult({ ok: false, error: `No target tabId resolved for peer '${to}'` }, true);
  }

  const missionId = group?.missionId || 'direct-peer';
  const nextHop = hopCount + 1;
  const msg = [
    `[PEER_MSG mission=${missionId} runtime=local-mcp hop=${nextHop}/${maxHops} from=${from} -> to=${to}]`,
    file ? `共享黑板/产物指针：\`${file}\`${fileDigestMeta(file)}` : '',
    `对方摘要：${summary}`,
    '协作指令：直接通过本机 MCP 工具读取指针文件并以 peer_send 或 peer-msg.mjs 回传指针摘要，聊天框严禁复述落盘正文。',
  ].filter(Boolean).join('\n');

  if (dryRun) {
    return toolResult({ ok: true, dryRun: true, targetTabId: targetTabId || null, nextHop, maxHops, messageChars: msg.length, preview: msg });
  }

  const insp = await rpc('inspect', targetTabId, {}, 15);
  if (insp?.ok && (insp.state === 'generating' || insp.state === 'tool_running' || insp.busy)) {
    return toolResult({ ok: false, error: `Target peer '${to}' (tabId=${targetTabId}) is busy (${insp.state})` }, true);
  }
  await rpc('focus_worker', targetTabId, {}, 10).catch(() => {});
  const needAlways = Number(insp?.turnCount || 0) === 0 || Number(insp?.toolResultCount || 0) === 0 || String(insp?.sentinel || '') === 'BLOCKED';
  const disp = await rpc('dispatch', targetTabId, {
    prompt: msg,
    injectInstructions: needAlways ? 'always' : 'auto',
    autoSubmit: true,
    forceOverwriteDraft: false,
  }, 28);
  if (!disp?.ok || !disp?.submitted) {
    return toolResult({ ok: false, error: 'Bridge dispatch failed', dispatch: disp }, true);
  }
  if (group && groupPath) {
    group.hopCount = nextHop;
    group.lastHopAt = new Date().toISOString();
    group.lastSender = from;
    group.lastRecipient = to;
    fs.writeFileSync(groupPath, JSON.stringify(group, null, 2) + '\n', 'utf8');
    const logPath = opts.chatLogPath || path.join(path.dirname(groupPath), 'peer-chat-log.jsonl') || DEFAULT_LOG_PATH;
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, JSON.stringify({ ts: group.lastHopAt, event: 'peer_send', missionId, hop: nextHop, from, to, tabId: targetTabId, file, summary }) + '\n', 'utf8');
  }
  return toolResult({ ok: true, delivered: true, hop: nextHop, maxHops, from, to, tabId: targetTabId, artifactPath: file || null });
}
