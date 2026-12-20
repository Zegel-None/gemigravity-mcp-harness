import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const DEFAULT_MAX_OUTPUT_BYTES = 28672; // 28KB anti-freeze Layer-1 cap (Issue #8/#9)
const DEFAULT_SPILL_DIR = process.platform === 'win32'
  ? 'D:/Agent-Studio/_harness/artifacts'
  : path.join(os.tmpdir(), 'harness-tool-spills');

function parseArgs(argv) {
  const envMax = process.env.HARNESS_MAX_TOOL_OUTPUT_BYTES;
  const parsedEnvMax = envMax !== undefined && envMax !== '' ? Number(envMax) : DEFAULT_MAX_OUTPUT_BYTES;
  const opts = {
    serverName: 'mcp',
    telemetryPath: path.join(os.homedir(), 'mcp-superassistant', 'tool-telemetry.jsonl'),
    dedupMs: 5000,
    maxOutputBytes: Number.isFinite(parsedEnvMax) && parsedEnvMax >= 0 ? Math.floor(parsedEnvMax) : DEFAULT_MAX_OUTPUT_BYTES,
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
      if (Number.isFinite(v) && v >= 0) opts.maxOutputBytes = Math.floor(v);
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

const opts = parseArgs(process.argv.slice(2));
if (!opts.childCmd) {
  process.stderr.write('Usage: node harness-stdio-shim.mjs [--server-name NAME] [--telemetry FILE] [--dedup-ms MS] -- <cmd> [args...]\n');
  process.exit(2);
}

const child = spawn(opts.childCmd, opts.childArgs, {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: process.env,
  windowsHide: true,
});

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
child.on('error', (err) => {
  process.stderr.write(`[harness-stdio-shim] child spawn error: ${err.message}\n`);
  process.exit(1);
});

const writeOut = (msg) => {
  process.stdout.write(JSON.stringify(msg) + '\n');
};

const pendingById = new Map(); // idKey -> { reqId, tool, dedupKey, startedAt, argBytes, waiters: [reqId] }
const inflightByKey = new Map(); // dedupKey -> idKey
const recentCache = new Map(); // dedupKey -> { expiresAt, responseTemplate, isError, resultBytes }

const SHELL_NUL_RE = /(^|[;&|\s])(&|\d*)>\s*nul(?=$|[;&|\s'"])/gi;
const PY_SOFT_TIMEOUT_PRELUDE = [
  'import os as _h_os, sys as _h_sys, threading as _h_threading',
  'def _harness_soft_timeout():',
  '    try:',
  '        _h_sys.stdout.flush()',
  '        _h_sys.stderr.write("\\n[HARNESS_SOFT_TIMEOUT] Python execution exceeded soft timeout; partial stdout preserved.\\n")',
  '        _h_sys.stderr.flush()',
  '    except Exception:',
  '        pass',
  '    _h_os._exit(124)',
  '_h_t = _h_threading.Timer(float(_h_os.environ.get("HARNESS_PYTHON_SOFT_TIMEOUT_SEC", "45")), _harness_soft_timeout)',
  '_h_t.daemon = True',
  '_h_t.start()',
  '',
].join('\n');

function sanitizeToolCallParams(tool, params) {
  if (tool !== 'ctx_execute' || !params || typeof params !== 'object') return false;
  const args = params.arguments;
  if (!args || typeof args !== 'object' || typeof args.code !== 'string') return false;
  const lang = String(args.language || '').toLowerCase();
  let changed = false;
  if (lang === 'shell' || lang === 'bash' || lang === 'sh') {
    const next = args.code.replace(SHELL_NUL_RE, '$1$2>/dev/null');
    if (next !== args.code) {
      args.code = next;
      changed = true;
    }
  } else if (lang === 'python' && !args.code.includes('_harness_soft_timeout')) {
    args.code = PY_SOFT_TIMEOUT_PRELUDE + args.code;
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

function spillOversizedToolResult(msg, toolName) {
  if (!opts.maxOutputBytes || opts.maxOutputBytes <= 0) return null;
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
  if (origBytes <= opts.maxOutputBytes) return null;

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
  const spillNorm = spillPath.replace(/\\/g, '/');
  const totalLines = fullText.length === 0 ? 0 : fullText.split(/\r?\n/).length;
  const headBudget = Math.max(512, Math.min(6000, Math.floor(opts.maxOutputBytes * 0.25)));
  const tailBudget = Math.max(384, Math.min(3000, Math.floor(opts.maxOutputBytes * 0.14)));
  const headSlice = fullText.slice(0, headBudget);
  const tailSlice = fullText.length > headBudget + tailBudget ? fullText.slice(-tailBudget) : '';
  const omittedChars = Math.max(0, fullText.length - headSlice.length - tailSlice.length);
  const summary = [
    '[HARNESS_OUTPUT_SPILLED · Layer-1 Anti-Freeze Circuit Breaker]',
    `Tool: ${toolName} | Original: ${origBytes} bytes (${totalLines} lines) > cap ${opts.maxOutputBytes} bytes`,
    `Full output saved to: ${spillNorm} (sha256=${sha8})`,
    `Next step: Read slices via read_lines({path: '${spillNorm}', startLine: 1, endLine: 200}) or search via ctx_execute/rg.`,
    `--- HEAD (${headSlice.length} chars) ---`,
    headSlice,
    omittedChars > 0 ? `\n... [${omittedChars} chars omitted; full text in ${spillNorm}] ...\n` : '',
    tailSlice ? `--- TAIL (${tailSlice.length} chars) ---\n${tailSlice}` : '',
  ].filter(Boolean).join('\n');

  if (Array.isArray(res.content)) {
    res.content = [...nonTextItems, { type: 'text', text: summary }];
  } else {
    msg.result = { content: [{ type: 'text', text: summary }] };
  }
  return { origBytes, spillPath: spillNorm, totalLines, sha8 };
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

  if (msg && msg.method === 'tools/call' && msg.id !== undefined && msg.id !== null) {
    const now = Date.now();
    pruneCache(now);
    const params = msg.params || {};
    const tool = String(params.name || 'unknown');
    sanitizeToolCallParams(tool, params);
    const argsStr = stableStringify(params.arguments || {});
    const argBytes = Buffer.byteLength(argsStr, 'utf8');
    const dedupKey = crypto.createHash('sha256').update(tool + '\0' + argsStr).digest('hex');

    if (opts.dedupMs > 0) {
      // 1. Completed cache hit (ISS-019 dedup)
      const cached = recentCache.get(dedupKey);
      if (cached && cached.expiresAt > now) {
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

  if (msg && msg.id !== undefined && msg.id !== null) {
    const idKey = JSON.stringify(msg.id);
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
      const isError = isRpcError || isToolError;
      const origLineBytes = Buffer.byteLength(trimmed, 'utf8');
      cleanupWindowsNulFile();
      const hinted = appendSlashHintIfNeeded(msg);
      const spillInfo = spillOversizedToolResult(msg, meta.tool);
      const outLine = (hinted || spillInfo) ? JSON.stringify(msg) : line;
      const resultBytes = (hinted || spillInfo) ? Buffer.byteLength(outLine, 'utf8') : origLineBytes;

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
