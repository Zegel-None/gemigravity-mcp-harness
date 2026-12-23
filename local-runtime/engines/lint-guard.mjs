import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_TIMEOUT_MS = 2500;
const MAX_GUARD_BYTES = 900;

const CODE_EXT_RE = /\.(?:py|js|mjs|cjs|ts|tsx|jsx|json|sql)$/i;
const JS_EXT_RE = /\.(?:js|mjs|cjs)$/i;
const TS_JS_EXT_RE = /\.(?:js|mjs|cjs|ts|tsx|jsx)$/i;

// Inspired by DoneGate/skill/lint-edit.mjs (SWE-agent ACI instant feedback guardrail)
const ELIDE_RE =
  /(?:\/\/|#|\/\*)\s*(?:\.\.\.|…)?\s*(?:(?:existing|unchanged|remaining|rest\s+of(?:\s+(?:the|existing|remaining|unchanged|other))*)\s+(?:code|implementation|logic|methods?|functions?)|(?:其余|剩余|原有)(?:代码|逻辑|实现)\s*(?:保持不变|不变|省略|略))/i;

const binCache = new Map();

function resolveBinary(names) {
  const key = names.join('|');
  if (binCache.has(key)) return binCache.get(key);
  const isWin = process.platform === 'win32';
  const probeCmd = isWin ? 'where.exe' : 'which';
  for (const name of names) {
    try {
      const out = execFileSync(probeCmd, [name], {
        encoding: 'utf8',
        timeout: 1500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const first = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
      if (first) {
        binCache.set(key, first);
        return first;
      }
    } catch {}
  }
  binCache.set(key, null);
  return null;
}

function runTool(binPath, args, { cwd, timeout = DEFAULT_TIMEOUT_MS } = {}) {
  const isWin = process.platform === 'win32';
  const ext = path.extname(binPath).toLowerCase();
  try {
    let stdout;
    if (isWin && (ext === '.cmd' || ext === '.bat')) {
      stdout = execFileSync('cmd.exe', ['/d', '/s', '/c', binPath, ...args], {
        cwd,
        encoding: 'utf8',
        timeout,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } else if (isWin && ext === '.ps1') {
      const cmdSibling = binPath.slice(0, -4) + '.cmd';
      if (fs.existsSync(cmdSibling)) {
        stdout = execFileSync('cmd.exe', ['/d', '/s', '/c', cmdSibling, ...args], {
          cwd,
          encoding: 'utf8',
          timeout,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } else {
        stdout = execFileSync('pwsh', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', binPath, ...args], {
          cwd,
          encoding: 'utf8',
          timeout,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
    } else {
      stdout = execFileSync(binPath, args, {
        cwd,
        encoding: 'utf8',
        timeout,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
    return { status: 0, stdout: String(stdout || ''), stderr: '' };
  } catch (err) {
    return {
      status: typeof err?.status === 'number' ? err.status : 1,
      stdout: String(err?.stdout || ''),
      stderr: String(err?.stderr || ''),
      timedOut: Boolean(err?.killed || err?.code === 'ETIMEDOUT'),
    };
  }
}

function clampBytes(text, maxBytes = MAX_GUARD_BYTES) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const suffix = ' ...[clipped]';
  const budget = Math.max(64, maxBytes - Buffer.byteLength(suffix, 'utf8'));
  const slice = Buffer.from(text, 'utf8').subarray(0, budget).toString('utf8').replace(/\uFFFD+$/g, '');
  return slice.trimEnd() + suffix;
}

function checkElidePlaceholders(content) {
  const hits = [];
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (ELIDE_RE.test(lines[i])) {
      hits.push(`L${i + 1}: AI elide placeholder (${lines[i].trim().slice(0, 64)})`);
      if (hits.length >= 3) break;
    }
  }
  return hits;
}

function checkJsonSyntax(content) {
  try {
    JSON.parse(content);
    return [];
  } catch (err) {
    return [`json: ${err instanceof Error ? err.message : String(err)}`];
  }
}

function checkSqlSyntax(content) {
  let db = null;
  try {
    db = new DatabaseSync(':memory:');
    db.exec(content);
    return [];
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err);
    // Only flag hard SQLite syntax errors; ignore cross-file dependency errors like "no such table"
    if (/syntax error|incomplete input|unrecognized token|near\s+"/i.test(msg)) {
      return [`sqlite-syntax: ${msg.split(/\r?\n/)[0].slice(0, 180)}`];
    }
    return [];
  } finally {
    try { if (db) db.close(); } catch {}
  }
}

function checkPythonRuff(absPath) {
  const ruff = resolveBinary(['ruff.exe', 'ruff']);
  if (!ruff) return [];
  const res = runTool(
    ruff,
    ['check', '--select', 'E9,F63,F7,F82', '--no-cache', '--output-format', 'concise', absPath],
    { cwd: path.dirname(absPath), timeout: 2200 },
  );
  if (res.status === 0 || res.timedOut) return [];
  const lines = `${res.stdout}\n${res.stderr}`
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('Found ') && !l.startsWith('[*]') && !l.startsWith('='));
  return lines.slice(0, 5).map((l) => {
    const idx = l.toLowerCase().indexOf(absPath.toLowerCase());
    return `ruff: ${idx >= 0 ? path.basename(absPath) + l.slice(idx + absPath.length) : l}`;
  });
}

function checkJsTs(absPath) {
  const findings = [];
  if (JS_EXT_RE.test(absPath)) {
    const res = runTool(process.execPath, ['--check', absPath], { cwd: path.dirname(absPath), timeout: 1500 });
    if (res.status !== 0 && !res.timedOut) {
      const errLines = `${res.stderr}\n${res.stdout}`
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('Node.js v') && !l.startsWith('at '))
        .slice(0, 3);
      if (errLines.length > 0) findings.push(`node-syntax: ${errLines.join(' | ')}`);
      return findings;
    }
  }
  const biome = resolveBinary(['biome.cmd', 'biome.exe', 'biome']);
  if (!biome) return findings;
  const res = runTool(
    biome,
    ['lint', '--diagnostic-level=error', '--no-errors-on-unmatched', '--reporter=github', absPath],
    { cwd: path.dirname(absPath), timeout: 2500 },
  );
  if (res.status === 0 || res.timedOut) return findings;
  const errLines = `${res.stdout}\n${res.stderr}`
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('::error') || /\b(parse|lint)\//i.test(l) || /×/.test(l))
    .slice(0, 4);
  for (const l of errLines) {
    findings.push(`biome: ${l.replace(/^::error\s+/, '').slice(0, 180)}`);
  }
  return findings;
}

/**
 * Run fast post-edit / post-write guardrail checks.
 * Returns "" on clean files (zero token overhead), or a compact <=900B [LINT-GUARD] block on issues.
 */
export function runPostEditLintGuard(absPath, contentText, env = process.env) {
  if (env.HARNESS_DISABLE_LINT_GUARD === '1') return '';
  if (!absPath || !CODE_EXT_RE.test(absPath)) return '';

  const ext = path.extname(absPath).toLowerCase();
  const findings = [];

  if (ext !== '.json') {
    findings.push(...checkElidePlaceholders(contentText));
  }
  if (ext === '.json') {
    findings.push(...checkJsonSyntax(contentText));
  } else if (ext === '.sql') {
    findings.push(...checkSqlSyntax(contentText));
  } else if (ext === '.py') {
    findings.push(...checkPythonRuff(absPath));
  } else if (TS_JS_EXT_RE.test(absPath)) {
    findings.push(...checkJsTs(absPath));
  }

  if (findings.length === 0) return '';
  const body = findings.slice(0, 6).map((f) => `- ${f}`).join('\n');
  return clampBytes(`\n[LINT-GUARD] Immediate issues detected (fix before moving on):\n${body}`);
}
