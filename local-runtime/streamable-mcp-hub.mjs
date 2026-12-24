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
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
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
const TOOLS_CACHE_TTL_MS = Number(process.env.HARNESS_TOOLS_SWR_TTL_MS || 300_000);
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

    child.stderr.on('data', () => {
      // Drain child stderr silently to prevent pipe backpressure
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
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'harness-streamable-mcp-hub', version: '0.5.3' },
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
        merged.push({ ...tool, name: exposedName });
        mountedCount += 1;
      }
      statuses.push({ name: bridge.name, ok: true, toolsCount: mountedCount });
    }

    if (!ownerMap.has(PEER_SEND_TOOL_DEF.name)) {
      merged.push({ ...PEER_SEND_TOOL_DEF });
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

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(raw.length),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(raw);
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
} = {}) {
  const secretKey = loadOrCreateSecret(secretFile, port, host);
  const { bridges, skippedServers, configFileUsed } = buildDownstreamBridges({
    workspaceRoot,
    superDir,
    serversConfigFile,
  });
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

  const httpServer = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || `${host}:${port}`}`);
      const pathname = reqUrl.pathname.replace(/\/+$/, '') || '/';

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
          'Access-Control-Expose-Headers': 'Mcp-Session-Id, X-Harness-Tools-Cache',
        });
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
          toolsCount: Array.isArray(aggregator.cachedTools) ? aggregator.cachedTools.length : 0,
          tools: Array.isArray(aggregator.cachedTools) ? aggregator.cachedTools.map((t) => t.name) : [],
          servers: aggregator.serverStatuses,
          skippedServers: aggregator.skippedServers,
          configFileUsed: aggregator.configFileUsed,
          toolsCacheHits: aggregator.cacheHits,
          toolsCacheMisses: aggregator.cacheMisses,
          toolsCacheAgeMs: aggregator.cachedAt > 0 ? Date.now() - aggregator.cachedAt : null,
          oauthDiscoveryEnabled: ENABLE_OAUTH_DISCOVERY,
        });
        return;
      }

      if (
        ENABLE_OAUTH_DISCOVERY &&
        req.method === 'GET' &&
        (pathname === '/.well-known/oauth-authorization-server' ||
          pathname === '/.well-known/oauth-protected-resource')
      ) {
        const issuer = `http://${req.headers.host || `${host}:${port}`}`;
        sendJson(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/oauth/authorize`,
          token_endpoint: `${issuer}/oauth/token`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        });
        return;
      }

      if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
        const pathKey = pathname.startsWith('/mcp/') ? decodeURIComponent(pathname.slice('/mcp/'.length)) : '';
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
          const authHdrs = ENABLE_OAUTH_DISCOVERY
            ? { 'WWW-Authenticate': 'Bearer realm="gemigravity-mcp"' }
            : {};
          sendJson(res, 401, { ok: false, error: 'unauthorized' }, authHdrs);
          return;
        }

        if (!['POST', 'GET', 'DELETE'].includes(req.method || '')) {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
          return;
        }

        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        const mcpServer = createPerRequestMcpServer(aggregator, (cacheStatus) => {
          if (!res.headersSent) {
            res.setHeader('X-Harness-Tools-Cache', cacheStatus);
          }
        });

        res.on('close', () => {
          Promise.resolve(transport.close()).catch(() => {});
          Promise.resolve(mcpServer.close()).catch(() => {});
        });

        await mcpServer.connect(transport);
        await transport.handleRequest(req, res);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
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
    aggregator,
    close,
  };
}

if (isMain) {
  startStreamableMcpHub()
    .then((hub) => {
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
    })
    .catch((err) => {
      console.error('[streamable-3008] Fatal startup error:', err);
      process.exit(1);
    });
}
