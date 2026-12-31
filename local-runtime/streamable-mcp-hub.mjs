#!/usr/bin/env node
/**
 * streamable-mcp-hub.mjs (v0.5 P1 + Fix 1)
 *
 * Official @modelcontextprotocol/sdk Streamable HTTP MCP Hub on 127.0.0.1:3008 (service: streamable-3008).
 * - Tunnel-agnostic local protocol stack (100% testable offline on 127.0.0.1:3008)
 * - Dual auth: /mcp/<48-char-secret> path key OR /mcp + Authorization: Bearer <secret>
 *   verified with crypto.timingSafeEqual (persisted in streamable-mcp-secret.json)
 * - Unauthenticated GET /healthz readiness probe (includes mounted server statuses & tool counts)
 * - Config-driven core toolset bridging via streamable-servers.json / HARNESS_STREAMABLE_SERVERS_FILE /
 *   HARNESS_STREAMABLE_EXTRA_SERVERS_JSON: smoothly mounts lean-fs + ctx (ctx_execute, ctx_search) +
 *   repo-intel (codebase_map, locate_symbol, inspect_symbol_and_callers) while keeping Gate 3 offline
 *   unit tests 100% zero-external-dependency
 * - Downstream tools wrapped by harness-stdio-shim.mjs (8KB/4KB head+tail spill + blind-read & spin guards)
 * - Built-in 300s SWR in-memory cache for tools/list
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  LATEST_PROTOCOL_VERSION,
  ListToolsRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/sdk/types.js';
import { PEER_SEND_TOOL_DEF, computeBridgeCallTimeoutMs, executeNativePeerSend } from './peer-send-tool.mjs';
import { PORTS, TIMEOUTS } from './harness-policy.mjs';
export { computeBridgeCallTimeoutMs };

const __FILENAME = fileURLToPath(import.meta.url);
const __DIR = path.dirname(__FILENAME);
const STUDIO_ROOT = path.dirname(__DIR);
const isMain = Boolean(process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__FILENAME));

function parseArg(flag, fallback = '') {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const PORT = Number(parseArg('--port') || process.env.HARNESS_STREAMABLE_PORT || PORTS.geminiStreamableHub);
const HOST = String(parseArg('--host') || process.env.HARNESS_STREAMABLE_HOST || '127.0.0.1').trim() || '127.0.0.1';
const DEFAULT_WIN_WS = 'D:\\Agent-Studio';
const WORKSPACE_ROOT = path.resolve(
  parseArg('--workspace-root') ||
    process.env.HARNESS_WORKSPACE_ROOT ||
    (process.platform === 'win32' && fs.existsSync(DEFAULT_WIN_WS) ? DEFAULT_WIN_WS : process.cwd())
);
const SUPER_DIR = path.resolve(
  parseArg('--super-dir') ||
    process.env.MCP_SUPERASSISTANT_DIR ||
    path.join(os.homedir(), 'mcp-superassistant')
);
const SECRET_FILE = path.resolve(
  parseArg('--secret-file') ||
    process.env.HARNESS_STREAMABLE_SECRET_FILE ||
    path.join(SUPER_DIR, 'streamable-mcp-secret.json')
);
const ENABLE_OAUTH_DISCOVERY = process.env.HARNESS_MCP_ENABLE_OAUTH === '1';
export const DEFAULT_SESSION_IDLE_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_SESSIONS_FILE = path.join(STUDIO_ROOT, '.runtime', 'streamable-3008-sessions.json');
const CLI_OR_ENV_SESSIONS_FILE = String(
  parseArg('--sessions-file') || process.env.HARNESS_MCP_SESSIONS_FILE || ''
).trim();
const rawEnvSessionTtlMs = Number(process.env.HARNESS_MCP_SESSION_TTL_MS);
const SESSION_IDLE_TTL_MS =
  Number.isFinite(rawEnvSessionTtlMs) && rawEnvSessionTtlMs > 0
    ? rawEnvSessionTtlMs
    : DEFAULT_SESSION_IDLE_TTL_MS;
const SESSION_ACTIVITY_PERSIST_DEBOUNCE_MS = 2_000;
const SAFE_SESSION_ID_RE = /^[A-Za-z0-9._-]{8,128}$/;
const SAFE_PROTOCOL_VERSION_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ACTIVE_SESSIONS = Math.max(8, Number(process.env.HARNESS_MCP_MAX_SESSIONS || 256));
const SSE_KEEPALIVE_INTERVAL_MS = Number(process.env.HARNESS_MCP_SSE_KEEPALIVE_MS || 20_000);
const TOOLS_CACHE_TTL_MS = Number(process.env.HARNESS_TOOLS_SWR_TTL_MS || 300_000);
const activeResponseStorage = new AsyncLocalStorage();

const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers':
    'Mcp-Session-Id, MCP-Protocol-Version, X-Harness-Tools-Cache',
});

const READ_ONLY_TOOL_NAMES = new Set([
  'read_lines',
  'ctx_search',
  'codebase_map',
  'locate_symbol',
  'inspect_symbol_and_callers',
  'file_skeleton',
  'ast_search',
]);

const DESTRUCTIVE_TOOL_NAMES = new Set(['edit_file', 'write_file']);

export function normalizeToolAnnotations(toolName, rawAnnotations) {
  const raw = rawAnnotations && typeof rawAnnotations === 'object' ? rawAnnotations : {};
  const bare = String(toolName || '').includes('__')
    ? String(toolName).split('__').pop()
    : String(toolName || '');
  const readOnlyHint =
    typeof raw.readOnlyHint === 'boolean' ? raw.readOnlyHint : READ_ONLY_TOOL_NAMES.has(bare);
  const destructiveHint =
    typeof raw.destructiveHint === 'boolean'
      ? raw.destructiveHint
      : readOnlyHint
        ? false
        : DESTRUCTIVE_TOOL_NAMES.has(bare);
  const idempotentHint =
    typeof raw.idempotentHint === 'boolean' ? raw.idempotentHint : readOnlyHint;
  const openWorldHint =
    typeof raw.openWorldHint === 'boolean' ? raw.openWorldHint : false;
  return {
    ...raw,
    readOnlyHint,
    destructiveHint,
    idempotentHint,
    openWorldHint,
  };
}

function safeDecodeUriComponent(raw) {
  try {
    return decodeURIComponent(String(raw || ''));
  } catch {
    return '';
  }
}

function lenientDecodePercentOnce(raw) {
  const str = String(raw || '');
  if (!/%[0-9a-fA-F]{2}/.test(str)) return str;
  const full = safeDecodeUriComponent(str);
  if (full) return full;
  return str.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
    const decodedSeq = safeDecodeUriComponent(seq);
    if (decodedSeq) return decodedSeq;
    return seq.replace(/%([0-9a-fA-F]{2})/g, (m, hex) => {
      const code = Number.parseInt(hex, 16);
      return code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : m;
    });
  });
}

function replaceSecretLiteralCaseInsensitive(input, secretKey) {
  if (!secretKey || secretKey.length < 16) return input;
  const escaped = secretKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return input.replace(new RegExp(escaped, 'gi'), '<secret>');
}

function applyStructuralSecretPatterns(input, secretKey = '') {
  let cur = replaceSecretLiteralCaseInsensitive(input, secretKey);
  cur = cur.replace(/(\/mcp\/)([^/?#\s]+)/gi, '$1<secret>');
  cur = cur.replace(/([?&]key=)([^&#\s]+)/gi, '$1<secret>');
  cur = cur.replace(/\b(Bearer\s+)([^\s,;"']+)/gi, '$1<secret>');
  return cur.replace(/(?<![a-f0-9])[a-f0-9]{32,64}(?![a-f0-9])/gi, '<secret>');
}

export function redactSecrets(text, secretKey = '') {
  let out = String(text ?? '');
  if (!out) return out;
  out = replaceSecretLiteralCaseInsensitive(out, secretKey);
  if (/%[0-9a-fA-F]{2}/.test(out)) {
    const redactEncodedToken = (tok) => {
      let cur = tok;
      let changed = false;
      for (let depth = 0; depth < 8 && /%[0-9a-fA-F]{2}/.test(cur); depth++) {
        const next = lenientDecodePercentOnce(cur);
        if (!next || next === cur) break;
        const redacted = applyStructuralSecretPatterns(next, secretKey);
        if (redacted !== next && redacted.includes('<secret>')) {
          changed = true;
        }
        cur = redacted;
      }
      return changed ? cur : tok;
    };
    out = out.replace(/(?:%[0-9a-fA-F]{2}|[^\s"'<>])+/g, (tok) => {
      return /%[0-9a-fA-F]{2}/.test(tok) ? redactEncodedToken(tok) : tok;
    });
  }
  return applyStructuralSecretPatterns(out, secretKey);
}
const TOOLS_CACHE_MAX_STALE_MS = TOOLS_CACHE_TTL_MS * 3;

function loadOrCreateSecret(secretFilePath, port, host) {
  fs.mkdirSync(path.dirname(secretFilePath), { recursive: true });
  if (fs.existsSync(secretFilePath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(secretFilePath, 'utf8').replace(/^\uFEFF/, ''));
      if (existing && typeof existing.secretKey === 'string' && existing.secretKey.trim().length >= 32) {
        const key = existing.secretKey.trim();
        if (existing.port !== port || existing.host !== host) {
          const updated = {
            ...existing,
            secretKey: key,
            port,
            host,
            updatedAt: new Date().toISOString(),
          };
          fs.writeFileSync(secretFilePath, JSON.stringify(updated, null, 2) + '\n', 'utf8');
        }
        return key;
      }
    } catch {}
  }
  const secretKey = crypto.randomBytes(24).toString('hex'); // 48-char high-entropy hex key
  const record = {
    secretKey,
    port,
    host,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(secretFilePath, JSON.stringify(record, null, 2) + '\n', 'utf8');
  return secretKey;
}

function verifySecretConstantTime(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function expandPathPlaceholders(rawVal, vars) {
  if (typeof rawVal !== 'string') return rawVal;
  return rawVal.replace(/\$\{(HARNESS_DIR|STUDIO_ROOT|WORKSPACE_ROOT|SUPER_DIR)\}/g, (_, key) => {
    return vars[key] !== undefined ? vars[key] : '';
  });
}

function expandConfigTokens(obj, vars) {
  if (typeof obj === 'string') return expandPathPlaceholders(obj, vars);
  if (Array.isArray(obj)) return obj.map((v) => expandConfigTokens(v, vars));
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = expandConfigTokens(v, vars);
    }
    return out;
  }
  return obj;
}

function parseServerDefinitionsPayload(parsed) {
  if (!parsed) return [];
  if (Array.isArray(parsed)) return parsed;
  if (typeof parsed !== 'object') return [];
  if (Array.isArray(parsed.servers)) return parsed.servers;
  if (parsed.mcpServers && typeof parsed.mcpServers === 'object') {
    return Object.entries(parsed.mcpServers).map(([name, cfg]) => ({
      name,
      ...(cfg && typeof cfg === 'object' ? cfg : {}),
    }));
  }
  return [];
}

function resolveCommandExecutable(cmd) {
  const c = String(cmd || '').trim();
  if (!c || c === 'node' || c === 'node.exe') return process.execPath;
  return c;
}

function isScriptArgLike(arg) {
  return typeof arg === 'string' && /\.(?:m?js|cjs|py|ps1)$/i.test(arg.trim());
}

function preflightServerEntry(entry, cwd) {
  const cmd = resolveCommandExecutable(entry.command);
  if ((path.isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) && !fs.existsSync(cmd)) {
    return { ok: false, reason: `command_not_found:${cmd}` };
  }
  const rawArgs = Array.isArray(entry.args) ? entry.args : [];
  const dashDashIdx = rawArgs.indexOf('--');
  const effectiveArgs = dashDashIdx !== -1 ? rawArgs.slice(dashDashIdx + 1) : rawArgs;
  const firstScript = effectiveArgs.find((a) => isScriptArgLike(a) && !a.startsWith('-'));
  if (firstScript) {
    const resolvedScript = path.isAbsolute(firstScript)
      ? firstScript
      : path.resolve(cwd || process.cwd(), firstScript);
    if (!fs.existsSync(resolvedScript)) {
      return { ok: false, reason: `script_not_found:${resolvedScript}` };
    }
  }
  return { ok: true, reason: '' };
}

/**
 * Persistent downstream JSON-RPC stdio client wrapped by harness-stdio-shim.mjs.
 */
class ShimProtectedStdioBridge {
  constructor({ name, command, args, cwd, env = {}, allowedTools = null, optional = false }) {
    this.name = name;
    this.command = command;
    this.args = args;
    this.cwd = cwd;
    this.env = env;
    this.allowedTools = Array.isArray(allowedTools) && allowedTools.length > 0
      ? new Set(allowedTools.map((t) => String(t)))
      : null;
    this.optional = Boolean(optional);
    this.proc = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.initPromise = null;
    this.lastError = null;
  }

  async ensureStarted() {
    if (this.proc && !this.proc.killed && this.initPromise) {
      return this.initPromise;
    }
    this.initPromise = this._spawnAndInit();
    return this.initPromise;
  }

  async _spawnAndInit() {
    const spawnOpts = {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...this.env },
      windowsHide: true,
    };
    if (this.cwd && fs.existsSync(this.cwd)) {
      spawnOpts.cwd = this.cwd;
    }
    const child = spawn(this.command, this.args, spawnOpts);
    this.proc = child;
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl = rl;
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed);
        if (msg && msg.id !== undefined && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            entry.resolve(msg.result);
          }
        }
      } catch {}
    });

    const errRl = readline.createInterface({ input: child.stderr, crlfDelay: Infinity });
    errRl.on('line', (errLine) => {
      const clean = redactSecrets(String(errLine || '').trim(), this.secretKey || '');
      if (clean && (isMain || process.env.HARNESS_HUB_LOG_CHILD_STDERR === '1')) {
        console.error(`[streamable-3008][child:${this.name}] ${clean.slice(0, 500)}`);
      }
    });

    child.on('exit', (code, sig) => {
      const err = new Error(`Downstream MCP child '${this.name}' exited (code=${code}, sig=${sig})`);
      this.lastError = err.message;
      for (const [, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
      this.pending.clear();
      this.proc = null;
      this.initPromise = null;
    });

    await this._rawRequest('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'harness-streamable-mcp-hub', version: '0.5.4' },
    });
    this._rawNotify('notifications/initialized', {});
    this.lastError = null;
  }

  _rawNotify(method, params) {
    if (!this.proc || !this.proc.stdin.writable) return;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  _rawRequest(method, params, timeoutMs = TIMEOUTS.hubDefaultTimeoutMs) {
    return new Promise((resolve, reject) => {
      if (!this.proc || !this.proc.stdin.writable) {
        reject(new Error(`Downstream MCP child '${this.name}' stdin is not writable`));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          this._rawNotify('notifications/cancelled', { requestId: id, reason: `Bridge request '${method}' timed out after ${timeoutMs}ms` });
          reject(new Error(`Downstream MCP '${this.name}' request '${method}' timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async request(method, params, timeoutMs = TIMEOUTS.hubDefaultTimeoutMs) {
    await this.ensureStarted();
    return this._rawRequest(method, params, timeoutMs);
  }

  close() {
    for (const [, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Hub shutting down'));
    }
    this.pending.clear();
    if (this.rl) {
      try {
        this.rl.close();
      } catch {}
      this.rl = null;
    }
    if (this.proc) {
      try {
        this.proc.stdin.end();
      } catch {}
      if (!this.proc.killed) {
        try {
          this.proc.kill('SIGKILL');
        } catch {}
      }
      try {
        this.proc.unref();
      } catch {}
    }
    this.proc = null;
    this.initPromise = null;
  }
}

function resolveServersConfigPath({ workspaceRoot, serversConfigFile }) {
  if (serversConfigFile === false || serversConfigFile === null) return '';
  if (typeof serversConfigFile === 'string' && serversConfigFile.trim()) {
    return path.resolve(serversConfigFile.trim());
  }
  const cliOrEnv = (parseArg('--servers-config') || process.env.HARNESS_STREAMABLE_SERVERS_FILE || '').trim();
  if (cliOrEnv) return path.resolve(cliOrEnv);
  if (process.env.HARNESS_STREAMABLE_DISABLE_CONFIG_FILE === '1') return '';

  const wsCandidate = path.join(workspaceRoot, 'streamable-servers.json');
  if (fs.existsSync(wsCandidate)) return wsCandidate;

  // Load default _harness/streamable-servers.json when running as daemon (isMain) or against default WORKSPACE_ROOT
  if (isMain || path.resolve(workspaceRoot) === path.resolve(WORKSPACE_ROOT)) {
    const defaultHarnessCfg = path.join(__DIR, 'streamable-servers.json');
    if (fs.existsSync(defaultHarnessCfg)) return defaultHarnessCfg;
  }
  return '';
}

function createShimWrappedBridge(rawEntry, { shimPath, telemPath, workspaceRoot, superDir, vars }) {
  const entry = expandConfigTokens(rawEntry, vars);
  if (!entry || entry.enabled === false) return { bridge: null, skippedReason: 'disabled' };
  const name = String(entry.name || '').trim();
  if (!name || !entry.command) return { bridge: null, skippedReason: 'invalid_entry' };

  const cwd = entry.cwd ? path.resolve(String(entry.cwd)) : workspaceRoot;
  const check = preflightServerEntry(entry, cwd);
  if (!check.ok) {
    return { bridge: null, skippedReason: check.reason, name };
  }

  const rawArgs = Array.isArray(entry.args) ? entry.args.map(String) : [];
  const alreadyShimmed = rawArgs.some((a) => a.includes('harness-stdio-shim.mjs'));
  const targetCmd = resolveCommandExecutable(entry.command);

  const finalArgs = alreadyShimmed
    ? rawArgs
    : [
        shimPath,
        '--server-name',
        `streamable-${name}`,
        '--telemetry',
        telemPath,
        '--',
        targetCmd,
        ...rawArgs,
      ];

  const bridge = new ShimProtectedStdioBridge({
    name,
    command: alreadyShimmed ? targetCmd : process.execPath,
    args: finalArgs,
    cwd,
    allowedTools: Array.isArray(entry.tools) ? entry.tools : null,
    optional: entry.optional !== false,
    env: {
      HARNESS_WORKSPACE_ROOT: workspaceRoot,
      MCP_SUPERASSISTANT_DIR: superDir,
      ...(entry.env && typeof entry.env === 'object' ? entry.env : {}),
    },
  });
  return { bridge, skippedReason: '' };
}

function buildDownstreamBridges({ workspaceRoot, superDir = SUPER_DIR, serversConfigFile }) {
  const shimPath = path.join(__DIR, 'harness-stdio-shim.mjs');
  const leanFsPath = path.join(__DIR, 'lean-fs-mcp.mjs');
  const telemPath = path.join(superDir, 'tool-telemetry.jsonl');
  const vars = {
    HARNESS_DIR: __DIR,
    STUDIO_ROOT,
    WORKSPACE_ROOT: workspaceRoot,
    SUPER_DIR: superDir,
  };

  const skippedServers = [];
  const bridges = [
    new ShimProtectedStdioBridge({
      name: 'lean-fs',
      command: process.execPath,
      args: [
        shimPath,
        '--server-name',
        'streamable-lean-fs',
        '--telemetry',
        telemPath,
        '--',
        process.execPath,
        leanFsPath,
        workspaceRoot,
      ],
      cwd: workspaceRoot,
      optional: false,
      env: {
        HARNESS_WORKSPACE_ROOT: workspaceRoot,
        MCP_SUPERASSISTANT_DIR: superDir,
        HARNESS_SPILL_DIR: process.env.HARNESS_SPILL_DIR || path.join(STUDIO_ROOT, '.runtime', 'artifacts'),
        CONTEXT_MODE_DATA_DIR: process.env.CONTEXT_MODE_DATA_DIR || path.join(STUDIO_ROOT, '.runtime', 'data', 'streamable-3008'),
        ...(process.env.HARNESS_ALLOWED_ROOTS ? { HARNESS_ALLOWED_ROOTS: process.env.HARNESS_ALLOWED_ROOTS } : {}),
      },
    }),
  ];
  const seenNames = new Set(['lean-fs', 'fs']);

  const candidateDefs = [];
  const cfgPath = resolveServersConfigPath({ workspaceRoot, serversConfigFile });
  if (cfgPath && fs.existsSync(cfgPath)) {
    try {
      const parsedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
      candidateDefs.push(...parseServerDefinitionsPayload(parsedCfg));
    } catch (err) {
      skippedServers.push({ name: path.basename(cfgPath), reason: `config_parse_error:${err.message}` });
    }
  }

  const extraRaw = (process.env.HARNESS_STREAMABLE_EXTRA_SERVERS_JSON || '').trim();
  if (extraRaw) {
    try {
      const parsedExtra = JSON.parse(extraRaw);
      candidateDefs.push(...parseServerDefinitionsPayload(parsedExtra));
    } catch (err) {
      skippedServers.push({ name: 'HARNESS_STREAMABLE_EXTRA_SERVERS_JSON', reason: `json_parse_error:${err.message}` });
    }
  }

  for (const item of candidateDefs) {
    const itemName = String(item?.name || '').trim();
    if (!itemName || seenNames.has(itemName)) continue;
    const { bridge, skippedReason } = createShimWrappedBridge(item, {
      shimPath,
      telemPath,
      workspaceRoot,
      superDir,
      vars,
    });
    if (bridge) {
      seenNames.add(itemName);
      bridges.push(bridge);
    } else if (skippedReason && skippedReason !== 'disabled') {
      skippedServers.push({ name: itemName, reason: skippedReason });
    }
  }

  return { bridges, skippedServers, configFileUsed: cfgPath || null };
}

class ToolAggregatorWithSwrCache {
  constructor(bridges, skippedServers = [], configFileUsed = null, peerSendOptions = {}) {
    this.bridges = bridges;
    this.skippedServers = skippedServers;
    this.configFileUsed = configFileUsed;
    this.peerSendOptions = peerSendOptions;
    this.cachedTools = null;
    this.toolOwnerMap = new Map();
    this.serverStatuses = [];
    this.cachedAt = 0;
    this.inflightRefresh = null;
    this.cacheHits = 0;
    this.cacheMisses = 0;
  }

  async _refreshToolsNow() {
    const merged = [];
    const ownerMap = new Map();
    const statuses = [];

    const settled = await Promise.allSettled(
      this.bridges.map(async (bridge) => {
        const res = await bridge.request('tools/list', {}, TIMEOUTS.hubToolsListTimeoutMs);
        return { bridge, list: Array.isArray(res && res.tools) ? res.tools : [] };
      })
    );

    for (let i = 0; i < settled.length; i++) {
      const bridge = this.bridges[i];
      const outcome = settled[i];
      if (outcome.status === 'rejected') {
        const errMsg = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        bridge.lastError = errMsg;
        statuses.push({ name: bridge.name, ok: false, toolsCount: 0, error: errMsg });
        if (!bridge.optional) {
          throw outcome.reason;
        }
        continue;
      }
      const { list } = outcome.value;
      let mountedCount = 0;
      for (const tool of list) {
        if (!tool || typeof tool.name !== 'string') continue;
        if (bridge.allowedTools && !bridge.allowedTools.has(tool.name)) continue;
        const exposedName = ownerMap.has(tool.name) ? `${bridge.name}__${tool.name}` : tool.name;
        ownerMap.set(exposedName, { bridge, upstreamName: tool.name });
        merged.push({
          ...tool,
          name: exposedName,
          annotations: normalizeToolAnnotations(exposedName, tool.annotations),
        });
        mountedCount += 1;
      }
      statuses.push({ name: bridge.name, ok: true, toolsCount: mountedCount });
    }

    if (!ownerMap.has(PEER_SEND_TOOL_DEF.name)) {
      merged.push({
        ...PEER_SEND_TOOL_DEF,
        annotations: normalizeToolAnnotations(PEER_SEND_TOOL_DEF.name, PEER_SEND_TOOL_DEF.annotations),
      });
    }
    this.cachedTools = merged;
    this.toolOwnerMap = ownerMap;
    this.serverStatuses = statuses;
    this.cachedAt = Date.now();
    return merged;
  }

  async listTools() {
    const now = Date.now();
    if (this.cachedTools) {
      const age = now - this.cachedAt;
      if (age < TOOLS_CACHE_TTL_MS) {
        this.cacheHits += 1;
        return { tools: this.cachedTools, cacheStatus: 'HIT' };
      }
      if (age < TOOLS_CACHE_MAX_STALE_MS) {
        this.cacheHits += 1;
        if (!this.inflightRefresh) {
          this.inflightRefresh = this._refreshToolsNow().finally(() => {
            this.inflightRefresh = null;
          });
        }
        return { tools: this.cachedTools, cacheStatus: 'SWR_HIT' };
      }
    }
    this.cacheMisses += 1;
    if (!this.inflightRefresh) {
      this.inflightRefresh = this._refreshToolsNow().finally(() => {
        this.inflightRefresh = null;
      });
    }
    const tools = await this.inflightRefresh;
    return { tools, cacheStatus: 'MISS' };
  }

  async callTool(name, args) {
    const safeArgs = args && typeof args === 'object' ? args : {};
    if (name === PEER_SEND_TOOL_DEF.name) {
      return executeNativePeerSend(safeArgs, this.peerSendOptions);
    }
    if (!this.cachedTools) {
      await this.listTools();
    }
    const route = this.toolOwnerMap.get(name);
    if (!route) {
      return {
        content: [{ type: 'text', text: `[HARNESS_STREAMABLE_HUB] Unknown tool: ${name}` }],
        isError: true,
      };
    }
    const callTimeoutMs = computeBridgeCallTimeoutMs(safeArgs);
    return route.bridge.request(
      'tools/call',
      { name: route.upstreamName, arguments: safeArgs },
      callTimeoutMs
    );
  }

  closeAll() {
    for (const b of this.bridges) b.close();
  }
}

function createPerRequestMcpServer(aggregator, onCacheHeader) {
  const server = new Server(
    { name: 'gemigravity-streamable-mcp-hub', version: '0.5.3' },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const { tools, cacheStatus } = await aggregator.listTools();
    if (onCacheHeader) onCacheHeader(cacheStatus);
    return { tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = String(request.params?.name || '');
    const toolArgs = request.params?.arguments && typeof request.params.arguments === 'object'
      ? request.params.arguments
      : {};
    return aggregator.callTool(toolName, toolArgs);
  });

  return server;
}

function applyCorsHeaders(res) {
  if (!res.headersSent) {
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      res.setHeader(k, v);
    }
  }
  if (!res.__harnessCorsWrapped) {
    res.__harnessCorsWrapped = true;
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = function patchedWriteHead(...args) {
      if (!res.headersSent) {
        for (const [k, v] of Object.entries(CORS_HEADERS)) {
          if (!res.hasHeader(k)) res.setHeader(k, v);
        }
      }
      return origWriteHead(...args);
    };
  }
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  applyCorsHeaders(res);
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(raw.length),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(raw);
}

function normalizePostAcceptHeader(req) {
  const cur = String(req.headers.accept || '').toLowerCase();
  if (cur.includes('application/json') && cur.includes('text/event-stream')) return;
  const normalized = 'application/json, text/event-stream';
  req.headers.accept = normalized;
  if (Array.isArray(req.rawHeaders)) {
    const nextRaw = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (String(req.rawHeaders[i] || '').toLowerCase() === 'accept') continue;
      nextRaw.push(req.rawHeaders[i], req.rawHeaders[i + 1]);
    }
    nextRaw.push('Accept', normalized);
    req.rawHeaders = nextRaw;
  }
}

function stripRequestHeader(req, headerLower) {
  delete req.headers[headerLower];
  if (Array.isArray(req.rawHeaders)) {
    const nextRaw = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (String(req.rawHeaders[i] || '').toLowerCase() === headerLower) continue;
      nextRaw.push(req.rawHeaders[i], req.rawHeaders[i + 1]);
    }
    req.rawHeaders = nextRaw;
  }
}

function readRequestBodyBuffer(req, maxBytes = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error(`Request body exceeded ${maxBytes} bytes`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function probeExistingHealthyHub(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    if (!port || port <= 0) {
      resolve(false);
      return;
    }
    const req = http.get(
      { host, port, path: '/healthz', agent: false, timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) {
              resolve(false);
              return;
            }
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve(Boolean(body && body.ok === true && body.serviceName === 'streamable-3008'));
          } catch {
            resolve(false);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

export async function startStreamableMcpHub({
  port = PORT,
  host = HOST,
  workspaceRoot = WORKSPACE_ROOT,
  superDir = SUPER_DIR,
  secretFile = SECRET_FILE,
  serversConfigFile = undefined,
  bridgeUrl = undefined,
  bridgeTokenPath = undefined,
  peerGroupPath = undefined,
  enableOAuthDiscovery = ENABLE_OAUTH_DISCOVERY,
  sessionIdleTtlMs = SESSION_IDLE_TTL_MS,
  maxSessions = MAX_ACTIVE_SESSIONS,
  sseKeepaliveMs = SSE_KEEPALIVE_INTERVAL_MS,
  sessionsFile = undefined,
  onAccessLog = undefined,
} = {}) {
  const secretKey = loadOrCreateSecret(secretFile, port, host);
  const resolvedSessionsFile =
    sessionsFile === false || sessionsFile === null
      ? null
      : typeof sessionsFile === 'string' && sessionsFile.trim()
        ? path.resolve(sessionsFile.trim())
        : CLI_OR_ENV_SESSIONS_FILE
          ? path.resolve(CLI_OR_ENV_SESSIONS_FILE)
          : path.resolve(superDir) !== path.resolve(SUPER_DIR)
            ? path.join(path.resolve(superDir), 'streamable-3008-sessions.json')
            : DEFAULT_SESSIONS_FILE;
  const { bridges, skippedServers, configFileUsed } = buildDownstreamBridges({
    workspaceRoot,
    superDir,
    serversConfigFile,
  });
  for (const bridge of bridges) {
    bridge.secretKey = secretKey;
  }
  const aggregator = new ToolAggregatorWithSwrCache(bridges, skippedServers, configFileUsed, {
    workspaceRoot,
    bridgeUrl,
    bridgeTokenPath,
    defaultGroupPath: peerGroupPath,
  });

  // Warm downstream tool schema cache once at startup so /healthz reports accurate toolsCount immediately
  try {
    await aggregator.listTools();
  } catch {}

  const sessions = new Map();
  const rehydrateInflight = new Map();
  let isShuttingDown = false;
  let persistSeq = 0;
  const effectiveKeepAliveMs = Number.isFinite(sseKeepaliveMs) && sseKeepaliveMs > 0 ? sseKeepaliveMs : 0;
  const effectiveSessionTtlMs =
    sessionIdleTtlMs === 0
      ? 0
      : Number.isFinite(Number(sessionIdleTtlMs)) && Number(sessionIdleTtlMs) > 0
        ? Number(sessionIdleTtlMs)
        : DEFAULT_SESSION_IDLE_TTL_MS;
  const effectiveCap = () => Math.max(1, Number(maxSessions) || MAX_ACTIVE_SESSIONS);
  const isTimestampExpired = (lastSeenAt, now = Date.now()) =>
    effectiveSessionTtlMs > 0 && now - lastSeenAt > effectiveSessionTtlMs;
  const isSessionExpired = (entry, now = Date.now()) => isTimestampExpired(entry.lastSeenAt, now);

  const normalizePersistedProtocolVersion = (rawVer) => {
    const ver = String(rawVer || '').trim();
    if (SUPPORTED_PROTOCOL_VERSIONS.includes(ver)) return ver;
    if (SAFE_PROTOCOL_VERSION_RE.test(ver)) return LATEST_PROTOCOL_VERSION;
    return LATEST_PROTOCOL_VERSION;
  };

  const isSafeSessionId = (sid) => {
    const s = String(sid || '').trim();
    if (!SAFE_SESSION_ID_RE.test(s)) return false;
    if (secretKey && s.toLowerCase().includes(secretKey.toLowerCase())) return false;
    return true;
  };

  const writeSessionsPayloadAtomically = (records) => {
    if (!resolvedSessionsFile) return;
    try {
      fs.mkdirSync(path.dirname(resolvedSessionsFile), { recursive: true });
      const payload = `${JSON.stringify(
        {
          schemaVersion: 1,
          updatedAt: Date.now(),
          sessions: records,
        },
        null,
        2
      )}\n`;
      const tmpPath = `${resolvedSessionsFile}.${process.pid}.${++persistSeq}.tmp`;
      fs.writeFileSync(tmpPath, payload, 'utf8');
      let renamed = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          fs.renameSync(tmpPath, resolvedSessionsFile);
          renamed = true;
          break;
        } catch (err) {
          if (attempt === 2 || (err?.code !== 'EPERM' && err?.code !== 'EACCES')) {
            try {
              fs.writeFileSync(resolvedSessionsFile, payload, 'utf8');
              renamed = true;
            } catch {}
            break;
          }
        }
      }
      if (!renamed || fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {}
      }
    } catch {}
  };

  const persistActiveSessionsToDisk = (now = Date.now()) => {
    if (!resolvedSessionsFile) return;
    const records = [];
    for (const entry of sessions.values()) {
      if (!entry || entry.closingPromise || isSessionExpired(entry, now)) continue;
      if (!isSafeSessionId(entry.sid)) continue;
      entry.lastPersistedAt = now;
      records.push({
        sid: entry.sid,
        createdAt: Math.floor(Number(entry.createdAt) || now),
        lastActivityAt: Math.floor(Number(entry.lastSeenAt) || now),
        protocolVersion: normalizePersistedProtocolVersion(entry.protocolVersion),
      });
    }
    writeSessionsPayloadAtomically(records);
  };

  const readPersistedSessionRecordsFromDisk = (now = Date.now()) => {
    if (!resolvedSessionsFile || !fs.existsSync(resolvedSessionsFile)) {
      return { valid: [], hadDropped: false };
    }
    try {
      const rawText = fs.readFileSync(resolvedSessionsFile, 'utf8').replace(/^\uFEFF/, '').trim();
      if (!rawText) return { valid: [], hadDropped: false };
      const parsed = JSON.parse(rawText);
      const rawList = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.sessions)
          ? parsed.sessions
          : [];
      const dedup = new Map();
      let hadDropped = !Array.isArray(parsed) && !Array.isArray(parsed?.sessions);
      for (const item of rawList) {
        if (!item || typeof item !== 'object') {
          hadDropped = true;
          continue;
        }
        const sid = String(item.sid || '').trim();
        const createdAt = Number(item.createdAt);
        const lastActivityAt = Number(item.lastActivityAt);
        if (
          !isSafeSessionId(sid) ||
          !Number.isFinite(createdAt) ||
          createdAt <= 0 ||
          !Number.isFinite(lastActivityAt) ||
          lastActivityAt <= 0
        ) {
          hadDropped = true;
          continue;
        }
        if (isTimestampExpired(lastActivityAt, now)) {
          hadDropped = true;
          continue;
        }
        const prev = dedup.get(sid);
        if (!prev || lastActivityAt > prev.lastActivityAt) {
          if (prev) hadDropped = true;
          dedup.set(sid, {
            sid,
            createdAt: Math.floor(createdAt),
            lastActivityAt: Math.floor(lastActivityAt),
            protocolVersion: normalizePersistedProtocolVersion(item.protocolVersion),
          });
        } else {
          hadDropped = true;
        }
      }
      const sorted = Array.from(dedup.values()).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
      const cap = effectiveCap();
      if (sorted.length > cap) {
        hadDropped = true;
        sorted.length = cap;
      }
      return { valid: sorted.reverse(), hadDropped };
    } catch {
      return { valid: [], hadDropped: true };
    }
  };

  const closeSessionEntry = (entry, { removePersisted = !isShuttingDown } = {}) => {
    if (!entry) return Promise.resolve();
    if (entry.closingPromise) return entry.closingPromise;
    const wasRegistered = sessions.get(entry.sid) === entry;
    if (wasRegistered) {
      sessions.delete(entry.sid);
    }
    if (removePersisted && entry.persisted) {
      entry.persisted = false;
      persistActiveSessionsToDisk();
    }
    entry.closingPromise = (async () => {
      for (const fn of entry.sseCleanups) {
        try {
          fn();
        } catch {}
      }
      entry.sseCleanups.clear();
      await Promise.resolve(entry.transport.close()).catch(() => {});
      await Promise.resolve(entry.mcpServer.close()).catch(() => {});
    })();
    return entry.closingPromise;
  };

  const closeSession = async (sid, opts = undefined) => {
    const entry = sessions.get(sid);
    if (!entry) return;
    await closeSessionEntry(entry, opts);
  };

  const evictSessionsIfNeeded = () => {
    const now = Date.now();
    for (const [, entry] of Array.from(sessions.entries())) {
      if (isSessionExpired(entry, now)) {
        void closeSessionEntry(entry);
      }
    }
    const cap = effectiveCap();
    while (sessions.size >= cap) {
      let oldest = null;
      for (const entry of sessions.values()) {
        if (!oldest || entry.lastSeenAt < oldest.lastSeenAt) oldest = entry;
      }
      if (!oldest) break;
      sessions.delete(oldest.sid);
      void closeSessionEntry(oldest);
    }
  };

  const createStatefulSessionObjects = (sid, { createdAt, lastSeenAt, protocolVersion, persisted = false }) => {
    let sessionEntry = null;
    let initializedOk = false;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => sid,
      enableJsonResponse: true,
      keepAliveMs: effectiveKeepAliveMs,
      onsessioninitialized: (initializedSid) => {
        initializedOk = true;
        evictSessionsIfNeeded();
        if (sessionEntry) sessions.set(initializedSid, sessionEntry);
      },
      onsessionclosed: (closedSid) => {
        const closingEntry = sessions.get(closedSid) || sessionEntry;
        if (closingEntry) void closeSessionEntry(closingEntry);
      },
    });
    const mcpServer = createPerRequestMcpServer(aggregator, (cacheStatus) => {
      const curRes = activeResponseStorage.getStore();
      if (curRes && !curRes.headersSent) {
        curRes.setHeader('X-Harness-Tools-Cache', cacheStatus);
      }
    });
    sessionEntry = {
      sid,
      transport,
      mcpServer,
      createdAt,
      lastSeenAt,
      lastPersistedAt: persisted ? lastSeenAt : 0,
      protocolVersion: normalizePersistedProtocolVersion(protocolVersion),
      persisted,
      sseCleanups: new Set(),
      closingPromise: null,
    };
    return {
      sessionEntry,
      transport,
      mcpServer,
      wasInitializedOk: () => initializedOk,
    };
  };

  const hydratePersistedSessionRecord = async (record) => {
    if (!record || !isSafeSessionId(record.sid)) return null;
    const existing = sessions.get(record.sid);
    if (existing && !isSessionExpired(existing)) return existing;
    const { sessionEntry, transport, mcpServer, wasInitializedOk } = createStatefulSessionObjects(record.sid, {
      createdAt: record.createdAt,
      lastSeenAt: record.lastActivityAt,
      protocolVersion: record.protocolVersion,
      persisted: true,
    });
    await mcpServer.connect(transport);
    try {
      const ws = transport._webStandardTransport;
      if (!ws || typeof ws.handleRequest !== 'function') {
        await closeSessionEntry(sessionEntry, { removePersisted: false });
        return null;
      }
      const initReq = new Request('http://127.0.0.1/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: '__rehydrate_init__',
          method: 'initialize',
          params: {
            protocolVersion: sessionEntry.protocolVersion,
            capabilities: {},
            clientInfo: { name: 'streamable-session-rehydrate', version: '1.0.0' },
          },
        }),
      });
      const initResp = await ws.handleRequest(initReq);
      await initResp.text().catch(() => '');
      if (!wasInitializedOk() || initResp.status >= 400 || transport.sessionId !== record.sid) {
        await closeSessionEntry(sessionEntry, { removePersisted: false });
        return null;
      }
      const notifyReq = new Request('http://127.0.0.1/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Mcp-Session-Id': record.sid,
          'MCP-Protocol-Version': sessionEntry.protocolVersion,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
          params: {},
        }),
      });
      const notifyResp = await ws.handleRequest(notifyReq);
      await notifyResp.text().catch(() => '');
      sessionEntry.createdAt = record.createdAt;
      sessionEntry.lastSeenAt = record.lastActivityAt;
      sessionEntry.lastPersistedAt = record.lastActivityAt;
      return sessionEntry;
    } catch {
      await closeSessionEntry(sessionEntry, { removePersisted: false });
      return null;
    }
  };

  const tryLazyRehydrateFromDisk = async (sid) => {
    if (!resolvedSessionsFile || !isSafeSessionId(sid)) return null;
    const inflight = rehydrateInflight.get(sid);
    if (inflight) return inflight;
    const task = (async () => {
      const { valid, hadDropped } = readPersistedSessionRecordsFromDisk();
      const hit = valid.find((r) => r.sid === sid) || null;
      if (!hit) {
        if (hadDropped) persistActiveSessionsToDisk();
        return null;
      }
      return hydratePersistedSessionRecord(hit);
    })();
    rehydrateInflight.set(sid, task);
    try {
      return await task;
    } finally {
      rehydrateInflight.delete(sid);
    }
  };

  if (resolvedSessionsFile) {
    const { valid: startupRecords, hadDropped: startupHadDropped } = readPersistedSessionRecordsFromDisk();
    for (const rec of startupRecords) {
      await hydratePersistedSessionRecord(rec);
    }
    if (startupHadDropped) {
      persistActiveSessionsToDisk();
    }
  }

  const sweepBaseMs = effectiveSessionTtlMs > 0 ? effectiveSessionTtlMs : 120_000;
  const sweepIntervalMs = Math.min(60_000, Math.max(50, Math.floor(Math.max(100, sweepBaseMs) / 2)));
  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [, entry] of Array.from(sessions.entries())) {
      if (isSessionExpired(entry, now)) {
        void closeSessionEntry(entry);
      }
    }
  }, sweepIntervalMs);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  const bindSseDisconnectCleanup = (res, transport, cleanupSet = null) => {
    const ws = transport?._webStandardTransport || transport;
    const standaloneId = ws?._standaloneSseStreamId || '_GET_stream';
    const hadStreamMapping = Boolean(ws?._streamMapping && typeof ws._streamMapping.get === 'function');
    const streamBefore = hadStreamMapping ? ws._streamMapping.get(standaloneId) : undefined;
    let ownedStream = null;
    let openedStandaloneSse = false;
    const origWriteHead = typeof res.writeHead === 'function' ? res.writeHead : null;
    if (origWriteHead) {
      res.writeHead = function patchedSseWriteHead(statusCode, ...rest) {
        const ret = origWriteHead.call(this, statusCode, ...rest);
        if (Number(statusCode) === 200 && streamBefore === undefined) {
          let ct = String(this.getHeader?.('content-type') || '');
          if (!ct && rest.length > 0) {
            const hdrArg = typeof rest[0] === 'string' ? rest[1] : rest[0];
            if (hdrArg && typeof hdrArg === 'object') {
              for (const [k, v] of Object.entries(hdrArg)) {
                if (k.toLowerCase() === 'content-type') {
                  ct = String(v || '');
                  break;
                }
              }
            }
          }
          if (ct.toLowerCase().includes('text/event-stream')) {
            openedStandaloneSse = true;
            if (hadStreamMapping) {
              ownedStream = ws._streamMapping.get(standaloneId) || null;
            }
          }
        }
        return ret;
      };
    }
    let cleaned = false;
    const onDisconnect = () => {
      if (cleaned) return;
      cleaned = true;
      if (cleanupSet) cleanupSet.delete(onDisconnect);
      if (!openedStandaloneSse) return;
      try {
        if (hadStreamMapping) {
          if (ownedStream && ws._streamMapping.get(standaloneId) === ownedStream) {
            ownedStream.cleanup();
          }
        } else if (typeof transport.closeStandaloneSSEStream === 'function') {
          transport.closeStandaloneSSEStream();
        } else if (typeof transport._webStandardTransport?.closeStandaloneSSEStream === 'function') {
          transport._webStandardTransport.closeStandaloneSSEStream();
        }
      } catch {}
    };
    if (cleanupSet) cleanupSet.add(onDisconnect);
    res.once('close', onDisconnect);
    res.once('error', onDisconnect);
  };

  const httpServer = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    let rpcMethodLabel = '-';
    let protocolVersionLabel = String(req.headers['mcp-protocol-version'] || '-');
    let logSessionId = String(req.headers['mcp-session-id'] || '').trim();
    applyCorsHeaders(res);

    const emitAccessLog = () => {
      const redactedUrl = redactSecrets(req.url || '/', secretKey);
      const respSid = String(res.getHeader('mcp-session-id') || logSessionId || '-');
      if (respSid && respSid !== '-') logSessionId = respSid;
      const entry = {
        ts: new Date(startedAt).toISOString(),
        method: req.method || 'GET',
        path: redactedUrl,
        status: res.statusCode || 0,
        rpcMethod: rpcMethodLabel,
        protocolVersion: protocolVersionLabel,
        sessionId: logSessionId ? redactSecrets(logSessionId, secretKey).slice(0, 36) : '-',
        durationMs: Math.max(0, Date.now() - startedAt),
      };
      if (typeof onAccessLog === 'function') {
        try {
          onAccessLog(entry);
        } catch {}
      }
      if ((isMain || process.env.HARNESS_HUB_ACCESS_LOG === '1') && entry.path !== '/healthz') {
        console.log(
          `[streamable-3008] ${entry.ts} ${entry.method} ${entry.path} status=${entry.status} rpc=${entry.rpcMethod} proto=${entry.protocolVersion} sid=${entry.sessionId || '-'} dur=${entry.durationMs}ms`
        );
      }
    };
    res.once('finish', emitAccessLog);

    try {
      const rawForwardedProto = String(req.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      const forwardedProto = rawForwardedProto === 'https' ? 'https' : 'http';
      const forwardedHost = String(req.headers['x-forwarded-host'] || '')
        .split(',')[0]
        .trim();
      const effectiveHost = forwardedHost || req.headers.host || `${host}:${httpServer.address()?.port || port}`;
      const baseOrigin = `${forwardedProto}://${effectiveHost}`;
      const reqUrl = new URL(req.url || '/', baseOrigin);
      const pathname = reqUrl.pathname.replace(/\/+$/, '') || '/';

      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }

      if (req.method === 'GET' && pathname === '/healthz') {
        sendJson(res, 200, {
          ok: true,
          serviceName: 'streamable-3008',
          port: httpServer.address()?.port || port,
          host,
          transport: 'streamable-http',
          activeSessions: sessions.size,
          toolsCount: Array.isArray(aggregator.cachedTools) ? aggregator.cachedTools.length : 0,
          tools: Array.isArray(aggregator.cachedTools) ? aggregator.cachedTools.map((t) => t.name) : [],
          servers: aggregator.serverStatuses,
          skippedServers: aggregator.skippedServers,
          configFileUsed: aggregator.configFileUsed,
          toolsCacheHits: aggregator.cacheHits,
          toolsCacheMisses: aggregator.cacheMisses,
          toolsCacheAgeMs: aggregator.cachedAt > 0 ? Date.now() - aggregator.cachedAt : null,
          oauthDiscoveryEnabled: enableOAuthDiscovery,
        });
        return;
      }

      if (enableOAuthDiscovery && req.method === 'GET') {
        if (
          pathname === '/.well-known/oauth-protected-resource' ||
          pathname.startsWith('/.well-known/oauth-protected-resource/')
        ) {
          const rawSubpath = pathname.slice('/.well-known/oauth-protected-resource'.length);
          const safeSubpath = redactSecrets(rawSubpath || '/mcp', secretKey);
          sendJson(res, 200, {
            resource: `${baseOrigin}${safeSubpath.startsWith('/') ? safeSubpath : `/${safeSubpath}`}`,
            authorization_servers: [baseOrigin],
            bearer_methods_supported: ['header'],
            scopes_supported: ['mcp:tools'],
          });
          return;
        }
        if (pathname === '/.well-known/oauth-authorization-server') {
          sendJson(res, 200, {
            issuer: baseOrigin,
            authorization_endpoint: `${baseOrigin}/oauth/authorize`,
            token_endpoint: `${baseOrigin}/oauth/token`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
          });
          return;
        }
      }

      if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
        const pathKey = pathname.startsWith('/mcp/') ? safeDecodeUriComponent(pathname.slice('/mcp/'.length)) : '';
        const queryKey = String(reqUrl.searchParams.get('key') || '').trim();
        const authHeader = String(req.headers.authorization || '').trim();
        const bearerKey = /^Bearer\s+(.+)$/i.test(authHeader)
          ? authHeader.replace(/^Bearer\s+/i, '').trim()
          : '';

        const authorized =
          (pathKey && verifySecretConstantTime(pathKey, secretKey)) ||
          (queryKey && verifySecretConstantTime(queryKey, secretKey)) ||
          (bearerKey && verifySecretConstantTime(bearerKey, secretKey));

        if (!authorized) {
          const authHdrs = enableOAuthDiscovery
            ? {
                'WWW-Authenticate': `Bearer realm="gemigravity-mcp", resource_metadata="${baseOrigin}/.well-known/oauth-protected-resource/mcp"`,
              }
            : {};
          sendJson(res, 401, { ok: false, error: 'unauthorized' }, authHdrs);
          return;
        }

        if (!['POST', 'GET', 'DELETE'].includes(req.method || '')) {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
          return;
        }

        let parsedBody = undefined;
        let isInitialize = false;
        if (req.method === 'POST') {
          normalizePostAcceptHeader(req);
          const bodyBuf = await readRequestBodyBuffer(req);
          const bodyText = bodyBuf.toString('utf8').trim();
          if (bodyText) {
            try {
              parsedBody = JSON.parse(bodyText);
            } catch {
              sendJson(res, 400, {
                jsonrpc: '2.0',
                error: { code: -32700, message: 'Parse error: Invalid JSON' },
                id: null,
              });
              return;
            }
            const msgs = Array.isArray(parsedBody) ? parsedBody : [parsedBody];
            const methods = msgs
              .map((m) => (m && typeof m.method === 'string' ? m.method : ''))
              .filter(Boolean);
            if (methods.length > 0) rpcMethodLabel = methods.join(',');
            isInitialize = methods.includes('initialize');
            const initMsg = msgs.find((m) => m && m.params && typeof m.params.protocolVersion === 'string');
            if (initMsg) protocolVersionLabel = initMsg.params.protocolVersion;
          }
        } else {
          rpcMethodLabel = req.method;
        }

        const reqSessionId = String(req.headers['mcp-session-id'] || '').trim();

        // Case A: Stateful session initialization
        if (req.method === 'POST' && isInitialize) {
          stripRequestHeader(req, 'mcp-session-id');
          const newSid = crypto.randomUUID();
          const nowInit = Date.now();
          const requestedProto =
            protocolVersionLabel && protocolVersionLabel !== '-'
              ? protocolVersionLabel
              : LATEST_PROTOCOL_VERSION;
          const { sessionEntry, transport, mcpServer, wasInitializedOk } = createStatefulSessionObjects(newSid, {
            createdAt: nowInit,
            lastSeenAt: nowInit,
            protocolVersion: requestedProto,
            persisted: false,
          });
          await mcpServer.connect(transport);
          try {
            await activeResponseStorage.run(res, () => transport.handleRequest(req, res, parsedBody));
          } finally {
            if (!wasInitializedOk() || !transport.sessionId || res.statusCode >= 400) {
              await closeSessionEntry(sessionEntry, { removePersisted: false });
            } else {
              logSessionId = transport.sessionId;
              sessionEntry.persisted = true;
              persistActiveSessionsToDisk();
            }
          }
          return;
        }

        // Case B: Stateful session lookup & MCP Streamable HTTP spec 404 on unknown/expired Mcp-Session-Id
        if (reqSessionId) {
          const candidateEntry = sessions.get(reqSessionId);
          if (candidateEntry && isSessionExpired(candidateEntry)) {
            await closeSessionEntry(candidateEntry);
          }
          let sessionEntry = sessions.get(reqSessionId);
          if (!sessionEntry) {
            sessionEntry = await tryLazyRehydrateFromDisk(reqSessionId);
          }
          if (!sessionEntry) {
            const singleRpcId =
              !Array.isArray(parsedBody) &&
              parsedBody &&
              (typeof parsedBody.id === 'string' || typeof parsedBody.id === 'number')
                ? parsedBody.id
                : null;
            sendJson(res, 404, {
              jsonrpc: '2.0',
              error: { code: -32001, message: 'Session not found' },
              id: singleRpcId,
            });
            return;
          }
          const nowTouch = Date.now();
          sessionEntry.lastSeenAt = nowTouch;
          if (req.method === 'DELETE') {
            try {
              await sessionEntry.transport.handleRequest(req, res);
            } finally {
              await closeSessionEntry(sessionEntry, { removePersisted: true });
            }
            return;
          }
          if (
            sessionEntry.persisted &&
            nowTouch - (sessionEntry.lastPersistedAt || 0) >= SESSION_ACTIVITY_PERSIST_DEBOUNCE_MS
          ) {
            persistActiveSessionsToDisk(nowTouch);
          }
          if (req.method === 'GET') {
            bindSseDisconnectCleanup(res, sessionEntry.transport, sessionEntry.sseCleanups);
            await sessionEntry.transport.handleRequest(req, res);
            return;
          }
          await activeResponseStorage.run(res, () =>
            sessionEntry.transport.handleRequest(req, res, parsedBody)
          );
          return;
        }

        // Case C: Stateless fallback when no Mcp-Session-Id header is supplied
        if (req.method === 'DELETE') {
          res.writeHead(204, CORS_HEADERS);
          res.end();
          return;
        }
        const statelessTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
          keepAliveMs: effectiveKeepAliveMs,
        });
        const statelessServer = createPerRequestMcpServer(aggregator, (cacheStatus) => {
          if (!res.headersSent) {
            res.setHeader('X-Harness-Tools-Cache', cacheStatus);
          }
        });
        if (req.method === 'GET') {
          bindSseDisconnectCleanup(res, statelessTransport);
        }
        let statelessClosed = false;
        const closeStateless = () => {
          if (statelessClosed) return;
          statelessClosed = true;
          Promise.resolve(statelessTransport.close()).catch(() => {});
          Promise.resolve(statelessServer.close()).catch(() => {});
        };
        res.once('close', closeStateless);
        await statelessServer.connect(statelessTransport);
        await statelessTransport.handleRequest(req, res, parsedBody);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: redactSecrets(err instanceof Error ? err.message : String(err), secretKey),
        });
      } else {
        try {
          res.end();
        } catch {}
      }
    }
  });

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, resolve);
  });

  const actualPort = httpServer.address()?.port || port;
  if (actualPort !== port) {
    loadOrCreateSecret(secretFile, actualPort, host);
  }

  const close = async () => {
    clearInterval(sweepTimer);
    persistActiveSessionsToDisk();
    isShuttingDown = true;
    for (const sid of Array.from(sessions.keys())) {
      await closeSession(sid, { removePersisted: false });
    }
    aggregator.closeAll();
    if (typeof httpServer.closeAllConnections === 'function') {
      httpServer.closeAllConnections();
    }
    await new Promise((resolve) => httpServer.close(() => resolve()));
  };

  return {
    httpServer,
    port: actualPort,
    host,
    secretKey,
    secretFile,
    sessionsFile: resolvedSessionsFile,
    aggregator,
    sessions,
    close,
  };
}

if (isMain) {
  (async () => {
    if (await probeExistingHealthyHub(HOST, PORT)) {
      console.log(
        `[streamable-3008] Existing healthy instance already listening on http://${HOST}:${PORT}/healthz; exiting duplicate spawner cleanly.`
      );
      process.exit(0);
    }
    try {
      const hub = await startStreamableMcpHub();
      const toolNames = Array.isArray(hub.aggregator.cachedTools)
        ? hub.aggregator.cachedTools.map((t) => t.name).join(', ')
        : '';
      console.log(
        `[streamable-3008] Listening on http://${hub.host}:${hub.port}/mcp/<secret> (healthz: http://${hub.host}:${hub.port}/healthz, tools=${hub.aggregator.cachedTools?.length || 0}: [${toolNames}])`
      );
      const shutdown = () => {
        hub.close().finally(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    } catch (err) {
      if (
        err &&
        (err.code === 'EADDRINUSE' || err.code === 'EACCES') &&
        (await probeExistingHealthyHub(HOST, PORT))
      ) {
        console.log(
          `[streamable-3008] Concurrent healthy instance won port ${HOST}:${PORT}; exiting duplicate spawner cleanly.`
        );
        process.exit(0);
      }
      console.error(
        '[streamable-3008] Fatal startup error:',
        redactSecrets(
          err instanceof Error ? err.stack || err.message : String(err),
          String(process.env.STREAMABLE_MCP_SECRET || '').trim()
        )
      );
      process.exit(1);
    }
  })();
}
