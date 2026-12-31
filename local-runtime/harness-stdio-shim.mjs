import { buildFileSkeletonFromDisk, isSkeletonCodeFile } from './ast-skeleton.mjs';
import { OUTPUT_CAPS, TIMEOUTS } from './harness-policy.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export const V05_DEFAULT_GENERAL_CAP_BYTES = OUTPUT_CAPS.shimGeneralCapBytes;
export const V05_DEFAULT_EXEC_CAP_BYTES = OUTPUT_CAPS.shimExecDefaultCapBytes;
export const V05_STRUCTURED_EXEC_CAP_BYTES = OUTPUT_CAPS.shimExecStructuredCapBytes;

const EXEC_TOOLS = new Set(['ctx_execute', 'run_shell', 'run_script', 'run_process']);
const WRITE_MUTATION_TOOLS = new Set(['edit_file', 'write_file', 'edit_project_files']);
const BLIND_READ_TOOLS = new Set(['read_lines', 'read_files']);
const INDEX_SEARCH_TOOLS = new Set([
  'ctx_search',
  'locate_symbol',
  'inspect_symbol_and_callers',
  'codebase_map',
  'file_skeleton',
  'ast_search',
  'read_code_outline',
  'search_project_texts',
  'search_file_context',
]);
const BLIND_READ_EXEMPT_EXT_RE = /\.(?:md|markdown|json|txt|rst|csv|tsv)$/i;
const SPILL_FILENAME_RE = /^tool_spill_[A-Za-z0-9_.-]+\.txt$/i;

const DEFAULT_SPILL_DIR = process.platform === 'win32'
  ? 'D:/Agent-Studio/gemigravity-mcp-harness/.runtime/artifacts'
  : path.join(os.tmpdir(), 'harness-tool-spills');

function parseExplicitNonNegInt(rawVal) {
  if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') return null;
  const n = Number(String(rawVal).trim());
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * Output byte cap resolution priority (v0.5 Fix 1):
 * 1. Explicit CLI flags (--max-output-bytes / --exec-max-output-bytes) win unconditionally.
 * 2. Explicit v0.5 env vars (HARNESS_MAX_OUTPUT_BYTES / HARNESS_EXEC_MAX_OUTPUT_BYTES) set the ceiling
 *    directly, allowing emergency rollback (e.g. HARNESS_MAX_OUTPUT_BYTES=28672).
 * 3. Legacy v0.4 env var (HARNESS_MAX_TOOL_OUTPUT_BYTES, e.g. "28672" left in gateway-edge3006.json)
 *    is CLAMPED by v0.5 hard ceilings (Math.min(legacy, 8192) general / Math.min(legacy, 4096) exec):
 *    it may tighten caps below 8192/4096, but NEVER widens or overrides v0.5's 8KB/4KB bleed gate!
 */
export function resolveOutputCaps(env = process.env) {
  const explicitGeneral = parseExplicitNonNegInt(env.HARNESS_MAX_OUTPUT_BYTES);
  const explicitExec = parseExplicitNonNegInt(env.HARNESS_EXEC_MAX_OUTPUT_BYTES);
  const legacyCap = parseExplicitNonNegInt(env.HARNESS_MAX_TOOL_OUTPUT_BYTES);

  let maxOutputBytes = V05_DEFAULT_GENERAL_CAP_BYTES;
  if (explicitGeneral !== null) {
    maxOutputBytes = explicitGeneral;
  } else if (legacyCap !== null) {
    maxOutputBytes = Math.min(legacyCap, V05_DEFAULT_GENERAL_CAP_BYTES);
  }

  let execMaxOutputBytes = V05_DEFAULT_EXEC_CAP_BYTES;
  if (explicitExec !== null) {
    execMaxOutputBytes = explicitExec;
  } else if (explicitGeneral !== null && explicitGeneral < V05_DEFAULT_EXEC_CAP_BYTES) {
    execMaxOutputBytes = explicitGeneral;
  } else if (legacyCap !== null) {
    execMaxOutputBytes = Math.min(legacyCap, V05_DEFAULT_EXEC_CAP_BYTES);
  }

  return { maxOutputBytes, execMaxOutputBytes };
}

function parseArgs(argv) {
  const resolvedCaps = resolveOutputCaps(process.env);
  const opts = {
    serverName: 'mcp',
    telemetryPath: path.join(os.homedir(), 'mcp-superassistant', 'tool-telemetry.jsonl'),
    dedupMs: 5000,
    maxOutputBytes: resolvedCaps.maxOutputBytes,
    execMaxOutputBytes: resolvedCaps.execMaxOutputBytes,
    cliMaxOutputBytes: null,
    cliExecMaxOutputBytes: null,
    spillDir: (process.env.HARNESS_SPILL_DIR || DEFAULT_SPILL_DIR).trim(),
    childCmd: '',
    childArgs: [],
  };
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--') {
      opts.childCmd = argv[i + 1] || '';
      opts.childArgs = argv.slice(i + 2);
      break;
    } else if (a === '--server-name' && i + 1 < argv.length) {
      opts.serverName = argv[++i];
    } else if (a === '--telemetry' && i + 1 < argv.length) {
      opts.telemetryPath = argv[++i];
    } else if (a === '--dedup-ms' && i + 1 < argv.length) {
      opts.dedupMs = Math.max(0, Number(argv[++i]) || 0);
    } else if (a === '--max-output-bytes' && i + 1 < argv.length) {
      const v = Number(argv[++i]);
      if (Number.isFinite(v) && v >= 0) {
        opts.cliMaxOutputBytes = Math.floor(v);
        opts.maxOutputBytes = Math.floor(v);
      }
    } else if (a === '--exec-max-output-bytes' && i + 1 < argv.length) {
      const v = Number(argv[++i]);
      if (Number.isFinite(v) && v >= 0) {
        opts.cliExecMaxOutputBytes = Math.floor(v);
        opts.execMaxOutputBytes = Math.floor(v);
      }
    } else if (a === '--spill-dir' && i + 1 < argv.length) {
      opts.spillDir = argv[++i];
    }
    i++;
  }
  return opts;
}

function stableStringify(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(stableStringify).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(val[k])).join(',') + '}';
}

function extractTextPreview(resultObj, maxChars = 500) {
  if (!resultObj || typeof resultObj !== 'object') return '';
  if (Array.isArray(resultObj.content)) {
    const joined = resultObj.content
      .map((c) => (c && typeof c.text === 'string' ? c.text : ''))
      .filter(Boolean)
      .join('\n');
    if (joined) return joined.slice(0, maxChars);
  }
  try {
    return JSON.stringify(resultObj).slice(0, maxChars);
  } catch {
    return '';
  }
}

function appendTelemetry(filePath, row) {
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, JSON.stringify(row) + '\n', 'utf8');
  } catch {
    // Telemetry must never break MCP framing
  }
}

const isMainModule = Boolean(
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
);

let opts = parseArgs(isMainModule ? process.argv.slice(2) : []);
if (isMainModule && !opts.childCmd) {
  process.stderr.write('Usage: node harness-stdio-shim.mjs [--server-name NAME] [--telemetry FILE] [--dedup-ms MS] -- <cmd> [args...]\n');
  process.exit(2);
}

const rawCandidateRoots = [];
if (process.env.HARNESS_WORKSPACE_ROOT) {
  rawCandidateRoots.push(path.resolve(process.env.HARNESS_WORKSPACE_ROOT));
}
for (const extra of String(process.env.HARNESS_ALLOWED_ROOTS || '').split(/[;,]/)) {
  const trimmed = extra.trim();
  if (trimmed) {
    try {
      const resolved = path.resolve(trimmed);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) rawCandidateRoots.push(resolved);
    } catch {}
  }
}
for (const arg of opts.childArgs) {
  if (typeof arg === 'string' && arg && !arg.startsWith('-') && !/\.(?:m?js|cjs|py|ts)$/i.test(arg)) {
    try {
      const resolved = path.resolve(arg);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        rawCandidateRoots.push(resolved);
      }
    } catch {
      // ignore non-directory args
    }
  }
}
rawCandidateRoots.push(process.cwd());
const candidateRoots = Array.from(new Set(rawCandidateRoots));

const coherenceDir = path.join(path.resolve(opts.spillDir || process.env.HARNESS_SPILL_DIR || DEFAULT_SPILL_DIR), '.coherence');
function readCoherenceStampMs(stampName) {
  try {
    return Math.round(fs.statSync(path.join(coherenceDir, stampName)).mtimeMs);
  } catch {
    return 0;
  }
}
function touchCoherenceStamp(stampName) {
  try {
    fs.mkdirSync(coherenceDir, { recursive: true });
    const fp = path.join(coherenceDir, stampName);
    const nextMs = Math.max(Date.now(), readCoherenceStampMs(stampName) + 1);
    fs.writeFileSync(fp, String(nextMs), 'utf8');
    const sec = nextMs / 1000;
    fs.utimesSync(fp, sec, sec);
    return nextMs;
  } catch {
    return Date.now();
  }
}

const child = isMainModule
  ? spawn(opts.childCmd, opts.childArgs, {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: process.env,
      windowsHide: true,
    })
  : null;

if (child) {
  child.on('exit', (code, signal) => {
    process.exit(code ?? (signal ? 1 : 0));
  });
  child.on('error', (err) => {
    process.stderr.write(`[harness-stdio-shim] child spawn error: ${err.message}\n`);
    process.exit(1);
  });
}

const writeOut = (msg) => {
  process.stdout.write(JSON.stringify(msg) + '\n');
};

const pendingById = new Map(); // idKey -> { reqId, tool, dedupKey, execSig, startedAt, argBytes, waiters: [] }
const inflightByKey = new Map(); // dedupKey -> idKey
const recentCache = new Map(); // dedupKey -> { expiresAt, responseTemplate, isError, resultBytes }

// v0.5 P0 deterministic 0-token local guards + cross-process coherence cursors
const blindReadStreakByFile = new Map(); // normalizedPath -> consecutiveCount
let spinLoopState = { sig: '', count: 0, lastErrorAnchor: '' };
let lastSeenIndexStampMs = readCoherenceStampMs('index_search.stamp');
let spinLoopLastWriteStampMs = readCoherenceStampMs('write_mutation.stamp');

// v0.5 P1 tools/list 60s SWR cache + 1/50 ping noise sampling
const TOOLS_LIST_SWR_MS = Math.max(0, Number(process.env.HARNESS_SHIM_TOOLS_CACHE_MS || 60_000));
let cachedToolsListResult = null;
let cachedToolsListAt = 0;
let pingCounter = 0;

const SHELL_NUL_RE = /(^|[;&|\s])(&|\d*)>\s*nul(?=$|[;&|\s'"])/gi;

export function resolveGatewayExecCeilingMs(serverName = '') {
  const name = String(serverName || '');
  if (name.startsWith('edge3006-')) {
    return (TIMEOUTS.gatewayEdge3006TimeoutSec - TIMEOUTS.pythonSoftSafetyMarginSec) * 1000;
  }
  if (name.startsWith('slot1-')) {
    return (TIMEOUTS.gatewaySlot1TimeoutSec - TIMEOUTS.pythonSoftSafetyMarginSec) * 1000;
  }
  return null;
}

export function computePythonSoftTimeoutSec(rawArgs, serverName = '') {
  if (!rawArgs || typeof rawArgs !== 'object') return null;
  const raw = rawArgs.timeoutMs;
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const ceilingMs = resolveGatewayExecCeilingMs(serverName);
  const margin = TIMEOUTS.pythonSoftSafetyMarginSec;
  const maxSoftSec = ceilingMs !== null
    ? Math.max(margin, Math.floor(ceilingMs / 1000) - margin)
    : TIMEOUTS.pythonSoftMaxSec;
  return Math.min(maxSoftSec, Math.max(margin, Math.floor(ms / 1000) - margin));
}

function buildPySoftTimeoutPrelude(softTimeoutSec = null) {
  const timerExpr = softTimeoutSec !== null
    ? `float(${softTimeoutSec})`
    : `float(_h_os.environ.get("HARNESS_PYTHON_SOFT_TIMEOUT_SEC", "${TIMEOUTS.pythonSoftDefaultSec}"))`;
  return [
    'import os as _h_os, sys as _h_sys, threading as _h_threading',
    'def _harness_soft_timeout():',
    '    try:',
    '        _h_sys.stdout.flush()',
    '        _h_sys.stderr.write("\\n[HARNESS_SOFT_TIMEOUT] Python execution exceeded soft timeout; partial stdout preserved.\\n")',
    '        _h_sys.stderr.flush()',
    '    except Exception:',
    '        pass',
    '    _h_os._exit(124)',
    `_h_t = _h_threading.Timer(${timerExpr}, _harness_soft_timeout)`,
    '_h_t.daemon = True',
    '_h_t.start()',
    '',
  ].join('\n');
}

function sanitizeToolCallParams(tool, params, serverName = opts.serverName) {
  if (tool !== 'ctx_execute' || !params || typeof params !== 'object') return false;
  const args = params.arguments;
  if (!args || typeof args !== 'object' || typeof args.code !== 'string') return false;
  const lang = String(args.language || '').toLowerCase();
  const ceilingMs = resolveGatewayExecCeilingMs(serverName);
  let changed = false;
  if (ceilingMs !== null) {
    if (
      args.timeoutMs !== undefined &&
      args.timeoutMs !== null &&
      Number.isFinite(Number(args.timeoutMs)) &&
      Number(args.timeoutMs) > ceilingMs
    ) {
      args.timeoutMs = ceilingMs;
      changed = true;
    } else if ((args.timeoutMs === undefined || args.timeoutMs === null) && lang !== 'python') {
      args.timeoutMs = ceilingMs;
      changed = true;
    }
  }
  if (lang === 'shell' || lang === 'bash' || lang === 'sh') {
    const next = args.code.replace(SHELL_NUL_RE, '$1$2>/dev/null');
    if (next !== args.code) {
      args.code = next;
      changed = true;
    }
  } else if (lang === 'python' && !args.code.includes('_harness_soft_timeout')) {
    const softTimeoutSec = computePythonSoftTimeoutSec(args, serverName);
    args.code = buildPySoftTimeoutPrelude(softTimeoutSec) + args.code;
    changed = true;
  }
  return changed;
}

function cleanupWindowsNulFile() {
  if (process.platform !== 'win32') return;
  try {
    const nulPath = '\\\\?\\' + path.join(process.cwd(), 'nul');
    if (fs.existsSync(nulPath)) fs.unlinkSync(nulPath);
  } catch {
    // ignore
  }
}

function resolveExistingFileForGuard(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  const trimmed = rawPath.trim();
  if (path.isAbsolute(trimmed)) {
    try {
      if (fs.existsSync(trimmed) && fs.statSync(trimmed).isFile()) return path.resolve(trimmed);
    } catch {
      return null;
    }
  }
  for (const root of candidateRoots) {
    try {
      const cand = path.resolve(root, trimmed);
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    } catch {
      // continue
    }
  }
  return null;
}

function isSpillFilePath(filePath) {
  const base = path.basename(filePath);
  if (SPILL_FILENAME_RE.test(base)) return true;
  const normFile = path.resolve(filePath).toLowerCase();
  const spillResolved = path.resolve(opts.spillDir || DEFAULT_SPILL_DIR).toLowerCase();
  const spillPrefix = spillResolved.endsWith(path.sep) ? spillResolved : spillResolved + path.sep;
  return normFile.startsWith(spillPrefix) && SPILL_FILENAME_RE.test(base);
}

function countFileLinesFast(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length === 0) return 0;
    let newlines = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 10) newlines++;
    }
    return buf[buf.length - 1] === 10 ? newlines : newlines + 1;
  } catch {
    return 0;
  }
}

function evaluateBlindReadGuard(tool, rawArgs) {
  if (process.env.HARNESS_DISABLE_BLIND_READ_GUARD === '1') return null;
  const remoteIdxMs = readCoherenceStampMs('index_search.stamp');
  if (remoteIdxMs > lastSeenIndexStampMs) {
    blindReadStreakByFile.clear();
    lastSeenIndexStampMs = remoteIdxMs;
  }
  const isSkeletonRead =
    tool === 'read_lines' &&
    rawArgs &&
    (rawArgs.skeletonOnly === true || rawArgs.skeleton_only === true);
  const isPatternRead =
    tool === 'read_lines' &&
    rawArgs &&
    typeof (rawArgs.pattern ?? rawArgs.regex) === 'string' &&
    String(rawArgs.pattern ?? rawArgs.regex).trim().length > 0;
  if (INDEX_SEARCH_TOOLS.has(tool) || isSkeletonRead) {
    blindReadStreakByFile.clear();
    lastSeenIndexStampMs = touchCoherenceStamp('index_search.stamp');
    return null;
  }
  if (isPatternRead) return null;
  if (!BLIND_READ_TOOLS.has(tool) || !rawArgs || typeof rawArgs !== 'object') return null;

  const rawPaths = [];
  if (typeof rawArgs.path === 'string') rawPaths.push(rawArgs.path);
  if (Array.isArray(rawArgs.paths)) {
    for (const p of rawArgs.paths) {
      if (typeof p === 'string') rawPaths.push(p);
    }
  }

  for (const rp of rawPaths) {
    if (BLIND_READ_EXEMPT_EXT_RE.test(rp.trim())) continue;
    const resolved = resolveExistingFileForGuard(rp);
    if (!resolved) continue;
    if (BLIND_READ_EXEMPT_EXT_RE.test(resolved) || isSpillFilePath(resolved)) continue;

    const lineCount = countFileLinesFast(resolved);
    if (lineCount <= 200) continue;

    const fileKey = resolved.replace(/\\/g, '/').toLowerCase();
    const nextCount = (blindReadStreakByFile.get(fileKey) || 0) + 1;
    blindReadStreakByFile.set(fileKey, nextCount);

    if (nextCount > 3) {
      const displayPath = rp.replace(/\\/g, '/');
      let inlineSkeleton = '';
      if (process.env.HARNESS_DISABLE_AST_SKELETON !== '1' && isSkeletonCodeFile(resolved)) {
        try {
          const sk = buildFileSkeletonFromDisk(resolved, displayPath, { maxBytes: 1400, compactHeader: true });
          if (sk) inlineSkeleton = '\n\n' + sk;
        } catch {}
      }
      return (
        `[HARNESS_GUARD:BLIND_READ_BLOCKED] Blocked consecutive unindexed ${tool} #${nextCount} on '${displayPath}' ` +
        `(${lineCount} lines > 200-line threshold).\n` +
        `Stop sequential paging! Call one search/index tool first (` +
        `ctx_search, ast_search, file_skeleton, locate_symbol, inspect_symbol_and_callers, codebase_map, or read_lines({path, skeletonOnly:true})) ` +
        `to locate exact symbol lines; calling any search/index tool automatically resets this guard across all MCP processes.` +
        inlineSkeleton
      );
    }
  }
  return null;
}

function extractKeyErrorAnchors(lines, tailCount = 60) {
  const slice = lines.slice(-tailCount).join('\n');
  const anchors = [];
  const seen = new Set();
  const pushAnchor = (val) => {
    const clean = String(val || '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    anchors.push(clean);
  };

  // 1) Python: File "...", line N
  const pyRe = /File "([^"\r\n]+)", line (\d+)/g;
  for (const m of slice.matchAll(pyRe)) {
    if (anchors.length >= 6) break;
    pushAnchor(`${m[1]}:${m[2]}`);
  }
  // 2) JS/TS stack: (path:line:col) or at path:line:col
  const jsRe = /(?:\(|at\s+)([A-Za-z]:[\\/][^\s():]+|[A-Za-z0-9_./\\-]+\.(?:m?js|cjs|tsx?|jsx?|py|go|rs|ps1)):(\d+)(?::(\d+))?\)?/g;
  for (const m of slice.matchAll(jsRe)) {
    if (anchors.length >= 6) break;
    pushAnchor(`${m[1]}:${m[2]}${m[3] ? ':' + m[3] : ''}`);
  }
  // 3) Generic compiler/grep: path:line:
  const genRe = /(?:^|\s)([A-Za-z]:[\\/][^\s:]+|[A-Za-z0-9_./\\-]+\.[A-Za-z0-9]{1,8}):(\d+):/gm;
  for (const m of slice.matchAll(genRe)) {
    if (anchors.length >= 6) break;
    pushAnchor(`${m[1]}:${m[2]}`);
  }
  return anchors;
}

function extractSpillErrorLineNumbers(lines, maxScan = 120) {
  const hitLines = [];
  const startIdx = Math.max(0, lines.length - maxScan);
  const errLineRe = /(?:Traceback \(most recent call last\)|^\s*File ".+", line \d+|\b(?:AssertionError|ValueError|TypeError|SyntaxError|RuntimeError|KeyError|ImportError|Exception|ERROR|FAILED)\b)/;
  for (let i = startIdx; i < lines.length; i++) {
    if (errLineRe.test(lines[i])) {
      hitLines.push(`L${i + 1}`);
      if (hitLines.length >= 5) break;
    }
  }
  return hitLines;
}

export function dualWriteSpillToContextMode({ fullText, toolName, sha8, env = process.env }) {
  if (env.HARNESS_DISABLE_SPILL_DUAL_WRITE === '1') return null;
  const cmDataDir = String(env.CONTEXT_MODE_DATA_DIR || '').trim();
  if (!cmDataDir) return null;
  const projectsDir = path.join(path.resolve(cmDataDir), 'projects');
  if (!fs.existsSync(projectsDir)) return null;

  const dbCandidates = [];
  try {
    for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dbFile = path.join(projectsDir, entry.name, 'context.db');
      if (fs.existsSync(dbFile)) {
        dbCandidates.push({ dbFile, mtimeMs: fs.statSync(dbFile).mtimeMs });
      }
    }
  } catch {
    return null;
  }
  if (dbCandidates.length === 0) return null;
  dbCandidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const normText = String(fullText || '').replace(/\r\n/g, '\n');
  if (!normText.trim()) return null;

  const primaryRoot = (candidateRoots[0] || process.cwd()).toLowerCase();
  let targetDbFile = dbCandidates[0].dbFile;
  if (dbCandidates.length > 1) {
    for (const cand of dbCandidates) {
      let probeDb = null;
      try {
        probeDb = new DatabaseSync(cand.dbFile);
        probeDb.exec('PRAGMA busy_timeout = 500;');
        const row =
          (probeDb.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='events'").get()
            ? probeDb.prepare('SELECT worktree FROM events ORDER BY seq DESC LIMIT 1').get()
            : null) ||
          probeDb.prepare('SELECT worktree FROM sources ORDER BY id DESC LIMIT 1').get();
        if (row && typeof row.worktree === 'string' && row.worktree.toLowerCase() === primaryRoot) {
          targetDbFile = cand.dbFile;
          break;
        }
      } catch {} finally {
        try { probeDb?.close(); } catch {}
      }
    }
  }

  let db = null;
  try {
    db = new DatabaseSync(targetDbFile);
    db.exec('PRAGMA busy_timeout = 1500;');
    const hasSources = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='sources'").get();
    const hasChunks = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE name='chunks'").get();
    if (!hasSources || !hasChunks) return null;
    const hasChunksTri = Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE name='chunks_tri'").get());
    const hasEvents = Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='events'").get());

    const ctxRow =
      (hasEvents ? db.prepare('SELECT session_id, worktree, agent FROM events ORDER BY seq DESC LIMIT 1').get() : null) ||
      db.prepare('SELECT session_id, worktree, agent FROM sources ORDER BY id DESC LIMIT 1').get();

    const sessionId = String(ctxRow?.session_id || 'mcp:harness-shim');
    const worktree = String(ctxRow?.worktree || candidateRoots[0] || process.cwd());
    const agent = String(ctxRow?.agent || 'codex');
    const label = `spill:${toolName}:${sha8}`.slice(0, 80);

    const existing = db
      .prepare('SELECT id FROM sources WHERE session_id = ? AND worktree = ? AND label = ? LIMIT 1')
      .get(sessionId, worktree, label);
    if (existing && existing.id !== undefined) {
      return { sourceId: Number(existing.id), label };
    }

    const srcLines = normText.split('\n');
    const chunks = [];
    let buf = [];
    let bufBytes = 0;
    const TARGET_CHUNK_BYTES = 1800;
    for (const ln of srcLines) {
      const b = Buffer.byteLength(ln, 'utf8') + (buf.length > 0 ? 1 : 0);
      if (buf.length > 0 && bufBytes + b > TARGET_CHUNK_BYTES) {
        const text = buf.join('\n');
        chunks.push({ ord: chunks.length, text, bytes: Buffer.byteLength(text, 'utf8'), title: label });
        buf = [ln];
        bufBytes = Buffer.byteLength(ln, 'utf8');
      } else {
        buf.push(ln);
        bufBytes += b;
      }
    }
    if (buf.length > 0) {
      const text = buf.join('\n');
      chunks.push({ ord: chunks.length, text, bytes: Buffer.byteLength(text, 'utf8'), title: label });
    }
    if (chunks.length === 0) return null;

    const totalBytes = chunks.reduce((acc, c) => acc + c.bytes, 0);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      const insSrc = db.prepare(
        `INSERT INTO sources(session_id, worktree, agent, kind, label, bytes_total, chunk_count, created_ts, created_at, accessed_ts)
         VALUES (?, ?, ?, 'content', ?, ?, ?, ?, ?, ?) RETURNING id`
      );
      const srcRow = insSrc.get(sessionId, worktree, agent, label, totalBytes, chunks.length, nowMs, nowIso, nowMs);
      const sourceId = Number(srcRow.id);
      const insChunk = db.prepare(
        'INSERT INTO chunks(source_id, session_id, worktree, agent, ord, body, title) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      const insTri = hasChunksTri
        ? db.prepare('INSERT INTO chunks_tri(rowid, body, title) VALUES (?, ?, ?)')
        : null;
      for (const c of chunks) {
        const r = insChunk.run(sourceId, sessionId, worktree, agent, c.ord, c.text, c.title);
        if (insTri) insTri.run(r.lastInsertRowid, c.text, c.title);
      }
      db.exec('COMMIT');
      return { sourceId, label };
    } catch {
      try { db.exec('ROLLBACK'); } catch {}
      return null;
    }
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}

function isExecutionOutcomeError(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.error) return true;
  const res = msg.result;
  if (!res || typeof res !== 'object') return false;
  if (res.isError === true) return true;
  const text = extractTextPreview(res, 4096).trim();
  if (!text) return false;
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text);
      for (const k of ['status', 'exitCode', 'exit_code', 'returncode', 'code']) {
        if (typeof parsed[k] === 'number' && parsed[k] !== 0) return true;
      }
    } catch {
      // fall through
    }
  }
  if (/(?:^|\n)(?:exit[ _]?code|returncode|status)\s*[:=]\s*[1-9]\d*/i.test(text)) return true;
  return false;
}

const ANSI_ESCAPE_GLOBAL_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g');
const STACK_FRAME_LINE_RE = /^\s*(?:Traceback \(most recent call last\):|File "[^"]+", line \d+|at\s+[^\s()]+\s*\(|at\s+[A-Za-z0-9_./\\:-]+:\d+)/;
const STRUCTURED_LINE_RE = /^(?:\s*#{1,6}\s+\S|\s*\|.+\|\s*$|\s*(?:\d+[.)]|[-*])\s+\S|\s*(?:L?\d+(?:-\d+)?|\S+\.[A-Za-z0-9]{1,8}:\d+):\s|\s*["']?[A-Za-z0-9_./-]+["']?\s*[:=]\s+\S)/;

export function classifyExecOutput(fullText, preSplitLines = null) {
  const raw = typeof fullText === 'string' ? fullText : '';
  const origBytes = Buffer.byteLength(raw, 'utf8');
  const crlfStripped = raw.replace(/\r\n/g, '\n');
  let bareCrCount = 0;
  for (let i = 0; i < crlfStripped.length; i++) {
    if (crlfStripped.charCodeAt(i) === 13) bareCrCount++;
  }
  const lines = Array.isArray(preSplitLines)
    ? preSplitLines
    : (crlfStripped.length === 0 ? [''] : crlfStripped.split('\n'));
  const totalLines = lines.length;

  if (totalLines > 140) {
    return { tier: 'noise', reason: 'TOO_MANY_LINES', effectiveCap: V05_DEFAULT_EXEC_CAP_BYTES, totalLines };
  }
  if (totalLines > 0 && bareCrCount / totalLines > 0.05) {
    return { tier: 'noise', reason: 'PROGRESS_CR_NOISE', effectiveCap: V05_DEFAULT_EXEC_CAP_BYTES, totalLines };
  }
  const ansiMatches = raw.match(ANSI_ESCAPE_GLOBAL_RE);
  if (ansiMatches && ansiMatches.length > 10) {
    return { tier: 'noise', reason: 'ANSI_CONTROL_NOISE', effectiveCap: V05_DEFAULT_EXEC_CAP_BYTES, totalLines };
  }

  let maxLineBytes = 0;
  let consecutiveStackLines = 0;
  let maxConsecutiveStackLines = 0;
  let inPyFileFrame = false;
  let comparablePairs = 0;
  let repeatedPrefixPairs = 0;
  let prevPrefix = null;
  let structuredLineHits = 0;

  for (let i = 0; i < totalLines; i++) {
    const ln = lines[i];
    const b = Buffer.byteLength(ln, 'utf8');
    if (b > maxLineBytes) maxLineBytes = b;
    if (maxLineBytes > 320) {
      return { tier: 'noise', reason: 'MAX_LINE_BYTES_EXCEEDED', effectiveCap: V05_DEFAULT_EXEC_CAP_BYTES, totalLines };
    }

    if (STACK_FRAME_LINE_RE.test(ln)) {
      consecutiveStackLines += 1;
      inPyFileFrame = /^\s*File "[^"]+", line \d+/.test(ln);
      if (consecutiveStackLines > maxConsecutiveStackLines) {
        maxConsecutiveStackLines = consecutiveStackLines;
      }
    } else if (inPyFileFrame && /^\s{4,}\S/.test(ln)) {
      consecutiveStackLines += 1;
      inPyFileFrame = false;
      if (consecutiveStackLines > maxConsecutiveStackLines) {
        maxConsecutiveStackLines = consecutiveStackLines;
      }
    } else if (!(consecutiveStackLines > 0 && /^\s*\^+\s*$/.test(ln))) {
      consecutiveStackLines = 0;
      inPyFileFrame = false;
    }

    const trimmedStart = ln.trimStart();
    if (trimmedStart.length > 0) {
      const collapsedPrefix = trimmedStart.replace(/[ \t]+/g, ' ').slice(0, 16);
      if (prevPrefix !== null && collapsedPrefix.length >= 8) {
        comparablePairs += 1;
        if (collapsedPrefix === prevPrefix) repeatedPrefixPairs += 1;
      }
      prevPrefix = collapsedPrefix.length >= 8 ? collapsedPrefix : null;

      if (STRUCTURED_LINE_RE.test(ln)) {
        structuredLineHits += 1;
      }
    }
  }

  if (maxConsecutiveStackLines >= 8) {
    return { tier: 'noise', reason: 'STACK_TRACE_FLOOD', effectiveCap: V05_DEFAULT_EXEC_CAP_BYTES, totalLines };
  }
  const prefixRepeatRatio = comparablePairs >= 6 ? repeatedPrefixPairs / comparablePairs : 0;
  if (prefixRepeatRatio >= 0.45) {
    return { tier: 'noise', reason: 'LOG_PREFIX_REPEAT', effectiveCap: V05_DEFAULT_EXEC_CAP_BYTES, totalLines, prefixRepeatRatio };
  }

  const avgBytesPerLine = origBytes / Math.max(1, totalLines);
  const trimmedFull = crlfStripped.trim();
  let isFormattedJson = false;
  if (
    totalLines >= 3 &&
    ((trimmedFull.startsWith('{') && trimmedFull.endsWith('}')) ||
      (trimmedFull.startsWith('[') && trimmedFull.endsWith(']')))
  ) {
    try {
      JSON.parse(trimmedFull);
      isFormattedJson = true;
    } catch {
      isFormattedJson = false;
    }
  }

  if (
    avgBytesPerLine >= 12 &&
    avgBytesPerLine <= 160 &&
    (structuredLineHits >= 3 || isFormattedJson)
  ) {
    return {
      tier: 'structured',
      reason: isFormattedJson ? 'FORMATTED_JSON_SUMMARY' : 'STRUCTURED_DENSE_SUMMARY',
      effectiveCap: V05_STRUCTURED_EXEC_CAP_BYTES,
      totalLines,
      avgBytesPerLine,
      prefixRepeatRatio,
    };
  }

  return { tier: 'noise', reason: 'UNSTRUCTURED_OUTPUT', effectiveCap: V05_DEFAULT_EXEC_CAP_BYTES, totalLines };
}

function getLimitBytesForTool(toolName) {
  if (EXEC_TOOLS.has(toolName)) {
    if (opts.cliExecMaxOutputBytes !== null) return opts.cliExecMaxOutputBytes;
    if (opts.cliMaxOutputBytes !== null) return opts.cliMaxOutputBytes;
    return opts.execMaxOutputBytes;
  }
  if (opts.cliMaxOutputBytes !== null) return opts.cliMaxOutputBytes;
  return opts.maxOutputBytes;
}

function resolveStructuredExecCap() {
  if (opts.cliExecMaxOutputBytes !== null) return opts.cliExecMaxOutputBytes;
  const explicitExec = parseExplicitNonNegInt(process.env.HARNESS_EXEC_MAX_OUTPUT_BYTES);
  if (explicitExec !== null) return explicitExec;
  let cap = V05_STRUCTURED_EXEC_CAP_BYTES;
  if (opts.cliMaxOutputBytes !== null) cap = Math.min(cap, opts.cliMaxOutputBytes);
  const explicitGeneral = parseExplicitNonNegInt(process.env.HARNESS_MAX_OUTPUT_BYTES);
  if (explicitGeneral !== null) cap = Math.min(cap, explicitGeneral);
  const legacyCap = parseExplicitNonNegInt(process.env.HARNESS_MAX_TOOL_OUTPUT_BYTES);
  if (legacyCap !== null) cap = Math.min(cap, legacyCap);
  return cap;
}

function utf8Prefix(str, maxBytes) {
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  return Buffer.from(str, 'utf8').subarray(0, Math.max(16, maxBytes)).toString('utf8');
}

function utf8Suffix(str, maxBytes) {
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  return buf.subarray(Math.max(0, buf.length - Math.max(16, maxBytes))).toString('utf8');
}

function spillOversizedToolResult(msg, toolName) {
  const baseLimitBytes = getLimitBytesForTool(toolName);
  if (!baseLimitBytes || baseLimitBytes <= 0) return null;
  if (!msg || typeof msg !== 'object' || !msg.result || typeof msg.result !== 'object') return null;
  const res = msg.result;
  let fullText = '';
  const nonTextItems = [];
  if (Array.isArray(res.content)) {
    const textParts = [];
    for (const item of res.content) {
      if (item && item.type === 'text' && typeof item.text === 'string') {
        textParts.push(item.text);
      } else {
        nonTextItems.push(item);
      }
    }
    if (textParts.length === 0) return null;
    fullText = textParts.join('\n');
  } else {
    try {
      fullText = JSON.stringify(res, null, 2);
    } catch {
      return null;
    }
  }

  const origBytes = Buffer.byteLength(fullText, 'utf8');
  const crlfNormalized = fullText.replace(/\r\n/g, '\n');
  const lines = fullText.length === 0 ? [''] : crlfNormalized.split('\n');
  const totalLines = lines.length;

  let effectiveCap = baseLimitBytes;
  let execClassification = null;
  if (EXEC_TOOLS.has(toolName) && origBytes > baseLimitBytes) {
    execClassification = classifyExecOutput(fullText, lines);
    if (execClassification.tier === 'structured') {
      effectiveCap = Math.max(baseLimitBytes, resolveStructuredExecCap());
    }
  }

  // Layer 2: Minimum Net-Savings Hysteresis (must save >= max(netSavingsMinBytes, netSavingsMinRatio * effectiveCap))
  const minNetSavings = Math.max(
    OUTPUT_CAPS.netSavingsMinBytes,
    Math.floor(effectiveCap * OUTPUT_CAPS.netSavingsMinRatio)
  );
  if (origBytes <= effectiveCap + minNetSavings) return null;

  const sha8 = crypto.createHash('sha256').update(fullText, 'utf8').digest('hex').slice(0, 8);
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  let spillDir = opts.spillDir || DEFAULT_SPILL_DIR;
  let spillPath = '';
  try {
    fs.mkdirSync(spillDir, { recursive: true });
    spillPath = path.join(spillDir, `tool_spill_${ts}_${sha8}.txt`);
    fs.writeFileSync(spillPath, fullText, 'utf8');
  } catch {
    spillDir = path.join(os.tmpdir(), 'harness-tool-spills');
    fs.mkdirSync(spillDir, { recursive: true });
    spillPath = path.join(spillDir, `tool_spill_${ts}_${sha8}.txt`);
    fs.writeFileSync(spillPath, fullText, 'utf8');
  }
  const spillNorm = path.resolve(spillPath).replace(/\\/g, '/');
  const dualIndexed = dualWriteSpillToContextMode({ fullText, toolName, sha8 });

  const anchors = extractKeyErrorAnchors(lines, 60);
  const spillErrLines = extractSpillErrorLineNumbers(lines, 120);
  // Adaptive split ratio: 25% HEAD + 75% TAIL when error anchors exist; 55% HEAD + 45% TAIL for pure data
  const headRatio = anchors.length > 0 ? 0.25 : 0.55;
  const metadataReserve = Math.min(640, Math.floor(effectiveCap * 0.45));
  const bodyBudget = Math.max(128, effectiveCap - metadataReserve);
  const headBudget = Math.floor(bodyBudget * headRatio);
  const tailBudget = bodyBudget - headBudget;

  const headLines = [];
  let headBytes = 0;
  let headEndLine = 0;
  for (let i = 0; i < totalLines; i++) {
    const lnBytes = Buffer.byteLength(lines[i], 'utf8') + (headLines.length > 0 ? 1 : 0);
    if (headBytes + lnBytes <= headBudget) {
      headLines.push(lines[i]);
      headBytes += lnBytes;
      headEndLine = i + 1;
    } else {
      if (headLines.length === 0) {
        headLines.push(utf8Prefix(lines[i], Math.max(32, headBudget - 20)) + '...[cut]');
        headBytes = Buffer.byteLength(headLines[0], 'utf8');
        headEndLine = 1;
      }
      break;
    }
  }

  const tailLines = [];
  let tailBytes = 0;
  let tailStartLine = totalLines + 1;
  for (let j = totalLines - 1; j >= headEndLine; j--) {
    const lnBytes = Buffer.byteLength(lines[j], 'utf8') + (tailLines.length > 0 ? 1 : 0);
    if (tailBytes + lnBytes <= tailBudget) {
      tailLines.unshift(lines[j]);
      tailBytes += lnBytes;
      tailStartLine = j + 1;
    } else {
      if (tailLines.length === 0) {
        tailLines.unshift('...[cut]' + utf8Suffix(lines[j], Math.max(32, tailBudget - 20)));
        tailBytes = Buffer.byteLength(tailLines[0], 'utf8');
        tailStartLine = j + 1;
      }
      break;
    }
  }

  const buildSummaryText = (hLines, hEnd, tLines, tStart) => {
    const suggestStart = Math.max(1, hEnd + 1);
    const suggestEnd = Math.min(totalLines, suggestStart + 199);
    const omittedLines = Math.max(0, tStart - hEnd - 1);
    const anchorLineSuffix = spillErrLines.length ? ` [spillLines=${spillErrLines.join(',')}]` : '';
    const anchorText = anchors.length ? `${anchors.join(' | ')}${anchorLineSuffix}` : (spillErrLines.length ? `spillLines=${spillErrLines.join(',')}` : 'none');
    const dualTag = dualIndexed ? ` | ctxSource=${dualIndexed.label}` : '';
    const parts = [
      `[HARNESS_OUTPUT_SPILLED] Tool=${toolName} | ${origBytes}B (${totalLines}L) > cap ${effectiveCap}B | spillPath=${spillNorm} (sha256=${sha8})${dualTag}`,
      `[KEY_ERROR_ANCHORS] ${anchorText}`,
      `[HEAD lines 1..${Math.max(1, hEnd)}]`,
      hLines.join('\n'),
    ];
    if (omittedLines > 0) {
      parts.push(`... [${omittedLines} lines omitted; inspect via read_lines({path: '${spillNorm}', startLine: ${suggestStart}, endLine: ${suggestEnd}}) or pattern filter] ...`);
    }
    if (tLines.length > 0) {
      parts.push(`[TAIL lines ${tStart}..${totalLines}]`);
      parts.push(tLines.join('\n'));
    }
    const ctxHint = dualIndexed ? ` | ctx_search({queries: ['<term>']})` : '';
    parts.push(`[SPILL_POINTER] read_lines({path: '${spillNorm}', startLine: ${Math.max(1, totalLines - 80)}, endLine: ${totalLines}}) | read_lines({path: '${spillNorm}', pattern: '<regex>'})${ctxHint}`);
    return parts.join('\n');
  };

  let summary = buildSummaryText(headLines, headEndLine, tailLines, tailStartLine);
  const hardCeiling = effectiveCap;
  while (Buffer.byteLength(summary, 'utf8') > hardCeiling && (headLines.length > 1 || tailLines.length > 1)) {
    if (headLines.length >= tailLines.length && headLines.length > 1) {
      headLines.pop();
      headEndLine = Math.max(1, headEndLine - 1);
    } else if (tailLines.length > 1) {
      tailLines.shift();
      tailStartLine = Math.min(totalLines, tailStartLine + 1);
    } else {
      break;
    }
    summary = buildSummaryText(headLines, headEndLine, tailLines, tailStartLine);
  }
  if (Buffer.byteLength(summary, 'utf8') > hardCeiling && (headLines.length > 0 || tailLines.length > 0)) {
    const excess = Buffer.byteLength(summary, 'utf8') - hardCeiling;
    if (tailLines.length === 1 && Buffer.byteLength(tailLines[0], 'utf8') > excess + 24) {
      tailLines[0] = '...[cut]' + utf8Suffix(tailLines[0], Buffer.byteLength(tailLines[0], 'utf8') - excess - 16);
      summary = buildSummaryText(headLines, headEndLine, tailLines, tailStartLine);
    }
    if (Buffer.byteLength(summary, 'utf8') > hardCeiling && headLines.length === 1) {
      const remExcess = Buffer.byteLength(summary, 'utf8') - hardCeiling;
      if (Buffer.byteLength(headLines[0], 'utf8') > remExcess + 24) {
        headLines[0] = utf8Prefix(headLines[0], Buffer.byteLength(headLines[0], 'utf8') - remExcess - 16) + '...[cut]';
        summary = buildSummaryText(headLines, headEndLine, headLines.length ? tailLines : [], tailStartLine);
      }
    }
  }

  if (Array.isArray(res.content)) {
    res.content = [...nonTextItems, { type: 'text', text: summary }];
  } else {
    msg.result = { content: [{ type: 'text', text: summary }] };
  }
  return { origBytes, limitBytes: effectiveCap, spillPath: spillNorm, totalLines, sha8, anchors, execClassification };
}

function appendSlashHintIfNeeded(msg) {
  if (!msg || typeof msg !== 'object' || !msg.result || !Array.isArray(msg.result.content)) return false;
  let touched = false;
  for (const item of msg.result.content) {
    if (item && typeof item.text === 'string' && /unicodeescape|SyntaxWarning/i.test(item.text)) {
      if (!item.text.includes('forward slashes')) {
        item.text += '\n[Harness hint] Use raw strings (r"...") or forward slashes (D:/...) for Windows paths in Python.';
        touched = true;
      }
    }
  }
  return touched;
}

function pruneCache(now) {
  for (const [k, v] of recentCache.entries()) {
    if (v.expiresAt <= now) recentCache.delete(k);
  }
  while (recentCache.size > 64) {
    const firstKey = recentCache.keys().next().value;
    recentCache.delete(firstKey);
  }
}

const pendingToolsListIds = new Set();

if (isMainModule && child) {
const inRl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
inRl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    child.stdin.write(line + '\n');
    return;
  }

  // P1 SSE Noise Reduction: answer ping locally and sample telemetry at 1/50
  if (msg && msg.method === 'ping' && msg.id !== undefined && msg.id !== null) {
    pingCounter += 1;
    writeOut({ jsonrpc: '2.0', id: msg.id, result: {} });
    if (pingCounter % 50 === 1) {
      appendTelemetry(opts.telemetryPath, {
        ts: new Date().toISOString(),
        server: opts.serverName,
        tool: '__ping_sampled__',
        status: 'ok',
        isError: false,
        sampledCount: pingCounter,
        durationMs: 0,
      });
    }
    return;
  }

  // P1 tools/list 60s SWR cache
  if (msg && msg.method === 'tools/list' && msg.id !== undefined && msg.id !== null && TOOLS_LIST_SWR_MS > 0) {
    const now = Date.now();
    if (cachedToolsListResult && now - cachedToolsListAt < TOOLS_LIST_SWR_MS) {
      writeOut({ jsonrpc: '2.0', id: msg.id, result: cachedToolsListResult });
      return;
    }
    pendingToolsListIds.add(JSON.stringify(msg.id));
  }

  if (msg && msg.method === 'tools/call' && msg.id !== undefined && msg.id !== null) {
    const now = Date.now();
    pruneCache(now);
    const params = msg.params || {};
    const tool = String(params.name || 'unknown');
    const rawArgs = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const rawArgsStr = stableStringify(rawArgs);
    const rawArgBytes = Buffer.byteLength(rawArgsStr, 'utf8');

    // Guard 1: 0-Token Blind-Read Guard (<2ms deterministic local block)
    const blindBlockMsg = evaluateBlindReadGuard(tool, rawArgs);
    if (blindBlockMsg) {
      const blockedReply = {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: blindBlockMsg }],
        },
      };
      writeOut(blockedReply);
      appendTelemetry(opts.telemetryPath, {
        ts: new Date(now).toISOString(),
        server: opts.serverName,
        tool,
        status: 'error',
        isError: true,
        guardBlocked: 'BLIND_READ_BLOCKED',
        errorPreview: blindBlockMsg.slice(0, 500),
        deduplicated: false,
        durationMs: Math.max(0, Date.now() - now),
        argBytes: rawArgBytes,
        resultBytes: Buffer.byteLength(blindBlockMsg, 'utf8'),
      });
      return;
    }

    // Guard 2: 0-Token Spin-Loop Guard (<2ms deterministic local block on 3rd identical failing command; auto-reset on cross-process write)
    let execSig = '';
    if (EXEC_TOOLS.has(tool)) {
      const remoteWriteMs = readCoherenceStampMs('write_mutation.stamp');
      if (remoteWriteMs > spinLoopLastWriteStampMs) {
        spinLoopState = { sig: '', count: 0, lastErrorAnchor: '' };
        spinLoopLastWriteStampMs = remoteWriteMs;
      }
      execSig = tool + ':' + crypto.createHash('sha256').update(rawArgsStr, 'utf8').digest('hex');
      if (
        process.env.HARNESS_DISABLE_SPIN_GUARD !== '1' &&
        spinLoopState.sig === execSig &&
        spinLoopState.count >= 2
      ) {
        spinLoopState.count += 1;
        const anchorHint = spinLoopState.lastErrorAnchor
          ? ` Last error anchor: ${spinLoopState.lastErrorAnchor}.`
          : '';
        const spinMsg =
          `[HARNESS_GUARD:SPIN_LOOP_BLOCKED] Blocked identical failing ${tool} submission #${spinLoopState.count}.${anchorHint}\n` +
          `Do NOT re-run the exact same failing command unchanged. Inspect the error traceback / anchor lines via read_lines and modify your code or command arguments before retrying.`;
        writeOut({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            isError: true,
            content: [{ type: 'text', text: spinMsg }],
          },
        });
        appendTelemetry(opts.telemetryPath, {
          ts: new Date(now).toISOString(),
          server: opts.serverName,
          tool,
          status: 'error',
          isError: true,
          guardBlocked: 'SPIN_LOOP_BLOCKED',
          errorPreview: spinMsg.slice(0, 500),
          deduplicated: false,
          durationMs: Math.max(0, Date.now() - now),
          argBytes: rawArgBytes,
          resultBytes: Buffer.byteLength(spinMsg, 'utf8'),
        });
        return;
      }
    }

    sanitizeToolCallParams(tool, params, opts.serverName);
    const argsStr = stableStringify(params.arguments || {});
    const argBytes = Buffer.byteLength(argsStr, 'utf8');
    const dedupKey = crypto.createHash('sha256').update(tool + '\0' + argsStr).digest('hex');

    // I-04: Write-after-read cache coherence — invalidate prior cached read/tool snapshots on mutation or exec across sibling processes
    if (WRITE_MUTATION_TOOLS.has(tool) || EXEC_TOOLS.has(tool)) {
      for (const k of recentCache.keys()) {
        if (k !== dedupKey) recentCache.delete(k);
      }
      touchCoherenceStamp('cache_invalidation.stamp');
    }

    if (opts.dedupMs > 0) {
      // 1. Completed cache hit (ISS-019 dedup, invalidated if sibling process mutated workspace after snapshot)
      const curInvalidationMs = readCoherenceStampMs('cache_invalidation.stamp');
      const cached = recentCache.get(dedupKey);
      if (cached && (cached.cachedStampMs || 0) < curInvalidationMs) {
        recentCache.delete(dedupKey);
      } else if (cached && cached.expiresAt > now) {
        const reply = { ...cached.responseTemplate, id: msg.id };
        writeOut(reply);
        appendTelemetry(opts.telemetryPath, {
          ts: new Date(now).toISOString(),
          server: opts.serverName,
          tool,
          status: cached.isError ? 'error' : 'ok',
          isError: cached.isError,
          deduplicated: true,
          durationMs: 0,
          argBytes,
          resultBytes: cached.resultBytes,
        });
        return;
      }
      // 2. Coalesce identical in-flight call
      const existingIdKey = inflightByKey.get(dedupKey);
      if (existingIdKey && pendingById.has(existingIdKey)) {
        pendingById.get(existingIdKey).waiters.push({ id: msg.id, startedAt: now, argBytes });
        return;
      }
    }

    const idKey = JSON.stringify(msg.id);
    pendingById.set(idKey, {
      reqId: msg.id,
      tool,
      dedupKey,
      execSig,
      startedAt: now,
      argBytes,
      waiters: [],
    });
    if (opts.dedupMs > 0) inflightByKey.set(dedupKey, idKey);
  }

  child.stdin.write((msg && msg.method === 'tools/call' ? JSON.stringify(msg) : line) + '\n');
});

inRl.on('close', () => {
  try {
    child.stdin.end();
  } catch {
    // ignore
  }
});

const childRl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
childRl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    process.stdout.write(line + '\n');
    return;
  }

  if (msg && msg.method === 'notifications/tools/list_changed') {
    cachedToolsListResult = null;
    cachedToolsListAt = 0;
  }

  if (msg && msg.id !== undefined && msg.id !== null) {
    const idKey = JSON.stringify(msg.id);
    if (pendingToolsListIds.has(idKey)) {
      pendingToolsListIds.delete(idKey);
      if (msg.result && typeof msg.result === 'object') {
        cachedToolsListResult = msg.result;
        cachedToolsListAt = Date.now();
      }
    }
    const meta = pendingById.get(idKey);
    if (meta) {
      pendingById.delete(idKey);
      if (inflightByKey.get(meta.dedupKey) === idKey) {
        inflightByKey.delete(meta.dedupKey);
      }
      const now = Date.now();
      const durationMs = Math.max(0, now - meta.startedAt);
      const isRpcError = Boolean(msg.error);
      const isToolError = Boolean(msg.result && msg.result.isError === true);
      const isExecFail = EXEC_TOOLS.has(meta.tool) && isExecutionOutcomeError(msg);
      const isError = isRpcError || isToolError || isExecFail;
      const origLineBytes = Buffer.byteLength(trimmed, 'utf8');
      cleanupWindowsNulFile();
      const hinted = appendSlashHintIfNeeded(msg);
      const spillInfo = spillOversizedToolResult(msg, meta.tool);
      const outLine = (hinted || spillInfo) ? JSON.stringify(msg) : line;
      const resultBytes = (hinted || spillInfo) ? Buffer.byteLength(outLine, 'utf8') : origLineBytes;

      if (WRITE_MUTATION_TOOLS.has(meta.tool) || EXEC_TOOLS.has(meta.tool)) {
        for (const k of recentCache.keys()) {
          if (k !== meta.dedupKey) recentCache.delete(k);
        }
        touchCoherenceStamp('cache_invalidation.stamp');
      }
      if (WRITE_MUTATION_TOOLS.has(meta.tool) && !isError) {
        spinLoopState = { sig: '', count: 0, lastErrorAnchor: '' };
        spinLoopLastWriteStampMs = touchCoherenceStamp('write_mutation.stamp');
      }

      if (meta.execSig) {
        if (isError) {
          spinLoopLastWriteStampMs = Math.max(spinLoopLastWriteStampMs, readCoherenceStampMs('write_mutation.stamp'));
          const previewLines = extractTextPreview(msg.result, 3000).replace(/\r\n/g, '\n').split('\n');
          const anchors = spillInfo?.anchors?.length ? spillInfo.anchors : extractKeyErrorAnchors(previewLines, 40);
          if (spinLoopState.sig === meta.execSig) {
            spinLoopState.count += 1;
          } else {
            spinLoopState = { sig: meta.execSig, count: 1, lastErrorAnchor: '' };
          }
          if (anchors.length > 0) {
            spinLoopState.lastErrorAnchor = anchors.join(' | ');
          }
        } else {
          spinLoopState = { sig: '', count: 0, lastErrorAnchor: '' };
        }
      }

      const row = {
        ts: new Date(now).toISOString(),
        server: opts.serverName,
        tool: meta.tool,
        status: isError ? 'error' : 'ok',
        isError,
        deduplicated: false,
        durationMs,
        argBytes: meta.argBytes,
        resultBytes,
      };
      if (spillInfo) {
        row.spilled = true;
        row.origResultBytes = spillInfo.origBytes;
        row.spillLimitBytes = spillInfo.limitBytes;
        row.spillPath = spillInfo.spillPath;
      }
      if (isError) {
        row.errorPreview = isRpcError
          ? String(msg.error?.message || JSON.stringify(msg.error)).slice(0, 500)
          : extractTextPreview(msg.result, 500);
      }
      appendTelemetry(opts.telemetryPath, row);

      // Cache successful responses for dedupMs to block ISS-019 extension double-fire
      if (opts.dedupMs > 0 && !isError) {
        const template = { ...msg };
        delete template.id;
        recentCache.set(meta.dedupKey, {
          expiresAt: now + opts.dedupMs,
          cachedStampMs: readCoherenceStampMs('cache_invalidation.stamp'),
          responseTemplate: template,
          isError: false,
          resultBytes,
        });
      }

      // Emit (possibly spilled/hinted) response first, then fulfill any coalesced duplicate waiters
      process.stdout.write(outLine + '\n');
      for (const w of meta.waiters) {
        const dupReply = { ...msg, id: w.id };
        writeOut(dupReply);
        appendTelemetry(opts.telemetryPath, {
          ts: new Date(now).toISOString(),
          server: opts.serverName,
          tool: meta.tool,
          status: isError ? 'error' : 'ok',
          isError,
          deduplicated: true,
          durationMs: Math.max(0, now - w.startedAt),
          argBytes: w.argBytes,
          resultBytes,
        });
      }
      return;
    }
  }

  process.stdout.write(line + '\n');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try {
      child.kill(sig);
    } catch {
      // ignore
    }
    process.exit(0);
  });
}
}
