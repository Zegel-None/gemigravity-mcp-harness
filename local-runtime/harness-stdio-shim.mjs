import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

function parseArgs(argv) {
  const opts = {
    serverName: 'mcp',
    telemetryPath: path.join(os.homedir(), 'mcp-superassistant', 'tool-telemetry.jsonl'),
    dedupMs: 5000,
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

  child.stdin.write(line + '\n');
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
      const resultBytes = Buffer.byteLength(trimmed, 'utf8');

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

      // Emit original response first, then fulfill any coalesced duplicate waiters
      process.stdout.write(line + '\n');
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
