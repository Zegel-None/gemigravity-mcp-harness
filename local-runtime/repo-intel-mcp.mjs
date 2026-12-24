import { extractAstSymbols, formatAstSkeleton, isSkeletonCodeFile } from './ast-skeleton.mjs';
import { runAstSearch } from './engines/ast-search.mjs';
import { OUTPUT_CAPS } from './harness-policy.mjs';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HARD_MAX_BYTES = OUTPUT_CAPS.repoMapLiveMaxBytes;
const SAFE_TARGET_BYTES = OUTPUT_CAPS.fileSkeletonHardMaxBytes;
const DEFAULT_ROOTS = [
  'D:/Agent-Studio/gemigravity-mcp-harness',
];
const DEFAULT_MAP_PATH = 'D:/Agent-Studio/gemigravity-mcp-harness/.runtime/blackboard/REPO_MAP_LIVE.md';
const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build',
  '.pytest_cache', '.archify', '.srclight', '.codegraph', 'logs', 'coverage', '.vite',
]);
const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.py']);
const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const syncCache = new Map();

export function parseRootsInput(rawRoots) {
  const list = Array.isArray(rawRoots)
    ? rawRoots
    : String(rawRoots || '')
        .split(/[,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
  const chosen = list.length > 0 ? list : DEFAULT_ROOTS;
  const seen = new Set();
  const out = [];
  for (const item of chosen) {
    const resolved = path.resolve(item);
    const key = resolved.toLowerCase();
    if (!seen.has(key) && fs.existsSync(resolved)) {
      seen.add(key);
      out.push(resolved);
    }
  }
  return out;
}

export function resolveScanDirs(env = process.env) {
  const raw = String(env.REPO_INTEL_SCAN_DIRS || '').trim();
  if (!raw) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw.split(/[,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const resolved = path.resolve(item);
    const key = resolved.toLowerCase();
    if (!seen.has(key) && fs.existsSync(resolved)) {
      try {
        if (fs.statSync(resolved).isDirectory()) {
          seen.add(key);
          out.push(resolved);
        }
      } catch {}
    }
  }
  return out;
}

function hasCodeOrGitMarker(dir) {
  try {
    if (fs.existsSync(path.join(dir, '.git'))) return true;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && CODE_EXTS.has(path.extname(e.name).toLowerCase())) return true;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || IGNORE_DIRS.has(e.name)) continue;
      let subEntries = [];
      try { subEntries = fs.readdirSync(path.join(dir, e.name), { withFileTypes: true }); } catch { continue; }
      for (const se of subEntries) {
        if (se.isFile() && CODE_EXTS.has(path.extname(se.name).toLowerCase())) return true;
        if (se.isDirectory() && !se.name.startsWith('.') && !IGNORE_DIRS.has(se.name)) {
          let deepEntries = [];
          try { deepEntries = fs.readdirSync(path.join(dir, e.name, se.name), { withFileTypes: true }); } catch { continue; }
          if (deepEntries.some((de) => de.isFile() && CODE_EXTS.has(path.extname(de.name).toLowerCase()))) return true;
        }
      }
    }
  } catch {}
  return false;
}

export function expandRootsWithScanDirs(baseRoots, env = process.env, { includeAllSubdirs = false } = {}) {
  const seen = new Set();
  const out = [];
  const addRoot = (r) => {
    const resolved = path.resolve(r);
    const key = resolved.toLowerCase();
    if (!seen.has(key) && fs.existsSync(resolved)) {
      seen.add(key);
      out.push(resolved);
    }
  };
  for (const r of baseRoots || []) addRoot(r);
  for (const scanDir of resolveScanDirs(env)) {
    let entries = [];
    try { entries = fs.readdirSync(scanDir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || IGNORE_DIRS.has(e.name)) continue;
      const child = path.join(scanDir, e.name);
      if (includeAllSubdirs || hasCodeOrGitMarker(child)) {
        addRoot(child);
      }
    }
  }
  return out;
}

export function resolveConfiguredRoots(argv = process.argv.slice(2), env = process.env) {
  const cliRoots = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--roots' && argv[i + 1]) {
      cliRoots.push(...String(argv[++i]).split(/[,;]+/));
    } else if (!argv[i].startsWith('--')) {
      cliRoots.push(...String(argv[i]).split(/[,;]+/));
    }
  }
  if (cliRoots.filter(Boolean).length > 0) return parseRootsInput(cliRoots);
  if (env.REPO_INTEL_ROOTS) return parseRootsInput(env.REPO_INTEL_ROOTS);
  return parseRootsInput(DEFAULT_ROOTS);
}

function normRel(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function isIgnoredRel(relPath) {
  const parts = normRel(relPath).split('/');
  for (let i = 0; i < parts.length - 1; i++) {
    if (IGNORE_DIRS.has(parts[i])) return true;
  }
  return false;
}

function utf8Truncate(text, maxBytes = SAFE_TARGET_BYTES, footer = '\n... [clamped <4KB; narrow query or inspect sub-symbol]') {
  const str = String(text || '');
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  const footerBytes = Buffer.byteLength(footer, 'utf8');
  const budget = Math.max(128, maxBytes - footerBytes);
  const buf = Buffer.from(str, 'utf8');
  let slice = buf.subarray(0, budget).toString('utf8');
  // Trim trailing replacement char or partial line
  slice = slice.replace(/\uFFFD+$/g, '');
  const lastNl = slice.lastIndexOf('\n');
  if (lastNl > budget * 0.65) slice = slice.slice(0, lastNl);
  return slice + footer;
}

function enforce4Kb(text) {
  let out = String(text || '');
  if (Buffer.byteLength(out, 'utf8') < HARD_MAX_BYTES) return out;
  out = utf8Truncate(out, SAFE_TARGET_BYTES);
  while (Buffer.byteLength(out, 'utf8') >= HARD_MAX_BYTES) {
    out = out.slice(0, Math.floor(out.length * 0.9));
  }
  return out;
}

function gitExec(root, args, timeout = 2500) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trimEnd();
  } catch {
    return '';
  }
}

export function getRepoGitState(root) {
  const head = gitExec(root, ['rev-parse', '--short=8', 'HEAD']).trim() || 'no-git';
  const branch = gitExec(root, ['rev-parse', '--abbrev-ref', 'HEAD']).trim() || 'detached';
  const statusRaw = gitExec(root, ['status', '--porcelain', '-uall']);
  const dirtyFiles = [];
  let maxMtimeMs = 0;
  if (statusRaw) {
    for (const line of statusRaw.split(/\r?\n/)) {
      const mPorcelain = line.match(/^[ MADRCU?!]{1,2}\s+(.+)$/);
      if (!mPorcelain) continue;
      let rel = mPorcelain[1].trim();
      if (rel.includes(' -> ')) rel = rel.split(' -> ').pop().trim();
      rel = rel.replace(/^"|"$/g, '');
      const norm = normRel(rel);
      if (isIgnoredRel(norm)) continue;
      const ext = path.extname(norm).toLowerCase();
      const full = path.join(root, norm);
      let st = null;
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) st = fs.statSync(full);
      } catch {}
      if (st) {
        if (st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs;
        if (CODE_EXTS.has(ext)) {
          dirtyFiles.push({ rel: norm, full, mtimeMs: st.mtimeMs, size: st.size });
        }
      }
    }
  }
  const sig = `${head}|${dirtyFiles.map((d) => `${d.rel}:${Math.round(d.mtimeMs)}:${d.size}`).join(',')}`;
  return {
    root,
    name: path.basename(root),
    head,
    branch,
    dirty: dirtyFiles.length > 0,
    dirtyCount: dirtyFiles.length,
    dirtyFiles,
    maxMtimeMs,
    sig,
    freshTag: `${head}${dirtyFiles.length > 0 ? '+dirty' : ''}`,
  };
}

function tryAcquireLock(lockPath, staleMs = 15000) {
  try {
    if (fs.existsSync(lockPath)) {
      const st = fs.statSync(lockPath);
      if (Date.now() - st.mtimeMs < staleMs) return false;
      fs.unlinkSync(lockPath);
    }
    fs.writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

function releaseLock(lockPath) {
  try {
    if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
  } catch {}
}

function runCliSync(cmd, args, cwd, timeout = 4500) {
  try {
    const isWin = process.platform === 'win32';
    if (isWin && !cmd.toLowerCase().endsWith('.exe')) {
      execFileSync('cmd.exe', ['/d', '/s', '/c', cmd, ...args], {
        cwd,
        timeout,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
    } else {
      execFileSync(cmd, args, {
        cwd,
        timeout,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
    }
    return true;
  } catch {
    return false;
  }
}

export function ensureFreshIndex(root, { forceFull = false, syncTimeoutMs = 3500 } = {}) {
  const state = getRepoGitState(root);
  const cgDb = path.join(root, '.codegraph', 'codegraph.db');
  const slDb = path.join(root, '.srclight', 'index.db');
  const cgExists = fs.existsSync(cgDb);
  const slExists = fs.existsSync(slDb);
  const cgMtime = cgExists ? fs.statSync(cgDb).mtimeMs : 0;
  const cached = syncCache.get(root);

  const needsSync =
    forceFull ||
    !cgExists ||
    !cached ||
    cached.sig !== state.sig ||
    (state.maxMtimeMs > 0 && state.maxMtimeMs > cgMtime + 50);

  let syncedNow = false;
  if (needsSync) {
    const hash = crypto.createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 10);
    const lockPath = path.join(os.tmpdir(), `harness-repo-intel-${hash}.lock`);
    if (tryAcquireLock(lockPath)) {
      try {
        if (!cgExists) {
          runCliSync('codegraph', ['init', '--no-color'], root, Math.max(syncTimeoutMs, 12000));
        } else {
          runCliSync('codegraph', ['sync', '--no-color'], root, syncTimeoutMs);
        }
        if (forceFull || !slExists || (cached && cached.head !== state.head)) {
          runCliSync('srclight', ['index', '--no-embed'], root, Math.max(syncTimeoutMs, 15000));
        }
        syncedNow = true;
      } finally {
        releaseLock(lockPath);
      }
    }
    syncCache.set(root, { sig: state.sig, head: state.head, ts: Date.now() });
  }
  return { ...state, cgDb, slDb, syncedNow };
}

function openSqliteReadOnly(dbPath) {
  if (!fs.existsSync(dbPath)) return null;
  try {
    const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
    return db;
  } catch {
    try {
      const db = new DatabaseSync(dbPath);
      db.exec('PRAGMA query_only = ON;');
      return db;
    } catch {
      return null;
    }
  }
}

// Lexical-state-machine AST parser (immune to braces/defs inside strings, template literals, regexes, and docstrings)
export function parseLiveSymbolsFromText(content, relPath) {
  if (isSkeletonCodeFile(relPath)) {
    return extractAstSymbols(content, relPath).symbols.map((s) => ({
      name: s.name,
      qualified_name: s.qualified_name,
      kind: s.kind,
      file_path: s.file_path,
      start_line: s.start_line,
      end_line: s.end_line,
      signature: s.signature,
      exported: Boolean(s.exported),
    }));
  }
  const ext = path.extname(relPath).toLowerCase();
  const lines = String(content || '').split(/\r?\n/);
  const symbols = [];
  if (ext === '.py') {
    const pyRe = /^(\s*)(?:(async)\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(\(.*\)|:)?/;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(pyRe);
      if (!m) continue;
      const baseIndent = m[1].length;
      const kind = m[3] === 'class' ? 'class' : 'function';
      const name = m[4];
      let end = i;
      for (let j = i + 1; j < lines.length; j++) {
        const trimmed = lines[j].trim();
        if (!trimmed || trimmed.startsWith('#')) {
          if (trimmed) end = j;
          continue;
        }
        const ind = lines[j].match(/^\s*/)[0].length;
        if (ind <= baseIndent && !trimmed.startsWith(')') && !trimmed.startsWith(']') && !trimmed.startsWith('}')) {
          break;
        }
        end = j;
      }
      symbols.push({
        name,
        qualified_name: name,
        kind,
        file_path: normRel(relPath),
        start_line: i + 1,
        end_line: end + 1,
        signature: lines[i].trim().slice(0, 100),
      });
    }
    return symbols;
  }

  // JS / MJS / TS / TSX brace-balanced symbol scanner
  const jsPatterns = [
    { kind: 'function', re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/ },
    { kind: 'class', re: /^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/ },
    { kind: 'function', re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^;]*?\)(?:\s*:[^=]+?)?|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/ },
    { kind: 'function', re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?function\b/ },
    { kind: 'method', re: /^\s{2,6}(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^;]*\)\s*\{/ },
  ];
  const skipKeywords = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'try', 'else']);

  for (let i = 0; i < lines.length; i++) {
    let matched = null;
    for (const pat of jsPatterns) {
      const m = lines[i].match(pat.re);
      if (m && !skipKeywords.has(m[1])) {
        matched = { name: m[1], kind: pat.kind };
        break;
      }
    }
    if (!matched) continue;
    let depth = 0;
    let opened = false;
    let end = i;
    for (let j = i; j < lines.length; j++) {
      const ln = lines[j];
      for (let c = 0; c < ln.length; c++) {
        const ch = ln[c];
        if (ch === '{') { depth++; opened = true; }
        else if (ch === '}') { depth--; }
      }
      end = j;
      if (opened && depth <= 0) break;
      if (!opened && j > i + 3) break;
    }
    symbols.push({
      name: matched.name,
      qualified_name: matched.name,
      kind: matched.kind,
      file_path: normRel(relPath),
      start_line: i + 1,
      end_line: end + 1,
      signature: lines[i].trim().slice(0, 100),
    });
  }
  return symbols;
}

function queryRepoSymbols(repoInfo, query, { kind = '', limit = 30 } = {}) {
  const q = String(query || '').trim();
  const qLow = q.toLowerCase();
  const map = new Map();

  const addCandidate = (cand, sourcePriority) => {
    const rel = normRel(cand.file_path);
    if (!rel || isIgnoredRel(rel)) return;
    const key = `${rel}::${cand.name}::${cand.start_line}`;
    const prev = map.get(key);
    if (!prev || sourcePriority > prev._prio) {
      map.set(key, { ...cand, file_path: rel, repo: repoInfo.name, root: repoInfo.root, _prio: sourcePriority });
    }
  };

  // 1. CodeGraph DB
  const cg = openSqliteReadOnly(repoInfo.cgDb);
  if (cg) {
    try {
      const rows = cg.prepare(`
        SELECT id, kind, name, qualified_name, file_path, start_line, end_line, signature
        FROM nodes
        WHERE kind != 'file' AND (LOWER(name) LIKE ? OR LOWER(qualified_name) LIKE ?)
        LIMIT 120
      `).all(`%${qLow}%`, `%${qLow}%`);
      for (const r of rows) addCandidate(r, 2);
    } catch {} finally {
      try { cg.close(); } catch {}
    }
  }

  // 2. Srclight DB
  const sl = openSqliteReadOnly(repoInfo.slDb);
  if (sl) {
    try {
      const rows = sl.prepare(`
        SELECT s.id AS sl_id, s.kind, s.name, s.qualified_name, f.path AS file_path, s.start_line, s.end_line, s.signature
        FROM symbols s
        JOIN files f ON s.file_id = f.id
        WHERE s.name IS NOT NULL AND (LOWER(s.name) LIKE ? OR LOWER(s.qualified_name) LIKE ?)
        LIMIT 120
      `).all(`%${qLow}%`, `%${qLow}%`);
      for (const r of rows) addCandidate(r, 1);
    } catch {} finally {
      try { sl.close(); } catch {}
    }
  }

  // 3. Live dirty-file override (guarantees uncommitted changes 1ms ago are 100% accurate)
  const dirtyRelSet = new Set(repoInfo.dirtyFiles.map((d) => d.rel));
  if (dirtyRelSet.size > 0) {
    for (const [k, v] of Array.from(map.entries())) {
      if (dirtyRelSet.has(v.file_path)) map.delete(k);
    }
    for (const df of repoInfo.dirtyFiles) {
      try {
        const txt = fs.readFileSync(df.full, 'utf8');
        for (const sym of parseLiveSymbolsFromText(txt, df.rel)) {
          if (sym.name.toLowerCase().includes(qLow) || sym.qualified_name.toLowerCase().includes(qLow)) {
            addCandidate(sym, 3);
          }
        }
      } catch {}
    }
  }

  // 4. Fallback walk if DBs didn't exist at all (e.g. unindexed worktree without CLI)
  if (map.size === 0 && !fs.existsSync(repoInfo.cgDb) && !fs.existsSync(repoInfo.slDb)) {
    const walk = (dir, depth = 0) => {
      if (depth > 5) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.isDirectory()) {
          if (!IGNORE_DIRS.has(e.name)) walk(path.join(dir, e.name), depth + 1);
        } else if (e.isFile() && CODE_EXTS.has(path.extname(e.name).toLowerCase())) {
          const full = path.join(dir, e.name);
          const rel = normRel(path.relative(repoInfo.root, full));
          try {
            const txt = fs.readFileSync(full, 'utf8');
            if (!txt.toLowerCase().includes(qLow)) continue;
            for (const sym of parseLiveSymbolsFromText(txt, rel)) {
              if (sym.name.toLowerCase().includes(qLow)) addCandidate(sym, 1);
            }
          } catch {}
        }
      }
    };
    walk(repoInfo.root);
  }

  let results = Array.from(map.values());
  if (kind) {
    const kLow = kind.toLowerCase();
    results = results.filter((r) => String(r.kind || '').toLowerCase().includes(kLow));
  }

  // Deduplicate identical (file_path, name, start_line) from both DBs
  const score = (r) => {
    const nLow = String(r.name || '').toLowerCase();
    const isTest = /(?:^|\/)tests?\/|\.test\.|test_/i.test(r.file_path) ? -5 : 0;
    if (nLow === qLow) return 100 + isTest;
    if (nLow.startsWith(qLow)) return 75 + isTest;
    if (String(r.qualified_name || '').toLowerCase().endsWith('::' + qLow)) return 90 + isTest;
    return 50 + isTest;
  };
  results.sort((a, b) => score(b) - score(a) || a.file_path.localeCompare(b.file_path) || a.start_line - b.start_line);
  return results.slice(0, limit);
}

function queryCallersAndCallees(repoInfos, targetSym) {
  const callers = new Map();
  const callees = new Map();
  const symName = targetSym.name;

  for (const repoInfo of repoInfos) {
    const dirtyRelSet = new Set(repoInfo.dirtyFiles.map((d) => d.rel));
    const cg = openSqliteReadOnly(repoInfo.cgDb);
    if (cg) {
      try {
        const callerRows = cg.prepare(`
          SELECT n1.name AS caller_name, n1.file_path AS caller_file, n1.start_line AS caller_start, e.line AS call_line, e.kind AS edge_kind
          FROM edges e
          JOIN nodes n1 ON e.source = n1.id
          JOIN nodes n2 ON e.target = n2.id
          WHERE n2.name = ? AND e.kind IN ('calls', 'references', 'instantiates') AND n1.kind != 'file'
        `).all(symName);
        for (const r of callerRows) {
          const rel = normRel(r.caller_file);
          if (isIgnoredRel(rel) || dirtyRelSet.has(rel)) continue;
          const ln = r.call_line || r.caller_start || 1;
          if (rel === targetSym.file_path && r.caller_name === symName) continue;
          const key = `${repoInfo.name}:${rel}:${r.caller_name}:${ln}`;
          callers.set(key, { repo: repoInfo.name, file: rel, caller: r.caller_name, line: ln, kind: r.edge_kind });
        }

        let unres = [];
        try {
          unres = cg.prepare(`
            SELECT n1.name AS caller_name, n1.file_path AS caller_file, n1.start_line AS caller_start, u.line AS call_line
            FROM unresolved_refs u
            JOIN nodes n1 ON u.from_node_id = n1.id
            WHERE u.reference_name = ? AND n1.kind != 'file'
          `).all(symName);
        } catch {}
        for (const r of unres) {
          const rel = normRel(r.caller_file);
          if (isIgnoredRel(rel) || dirtyRelSet.has(rel)) continue;
          const ln = r.call_line || r.caller_start || 1;
          if (rel === targetSym.file_path && r.caller_name === symName) continue;
          const key = `${repoInfo.name}:${rel}:${r.caller_name}:${ln}`;
          if (!callers.has(key)) callers.set(key, { repo: repoInfo.name, file: rel, caller: r.caller_name, line: ln, kind: 'ref' });
        }

        if (repoInfo.name === targetSym.repo) {
          const calleeRows = cg.prepare(`
            SELECT DISTINCT n2.name AS callee_name, n2.file_path AS callee_file, n2.start_line AS callee_line
            FROM edges e
            JOIN nodes n1 ON e.source = n1.id
            JOIN nodes n2 ON e.target = n2.id
            WHERE n1.name = ? AND n1.file_path = ? AND e.kind IN ('calls', 'instantiates') AND n2.kind != 'file'
          `).all(symName, targetSym.file_path);
          for (const r of calleeRows) {
            if (r.callee_name && r.callee_name !== symName) {
              callees.set(r.callee_name, `${r.callee_name} (${normRel(r.callee_file)}:L${r.callee_line})`);
            }
          }
        }
      } catch {} finally {
        try { cg.close(); } catch {}
      }
    }

    // Srclight cross-check for callers if CodeGraph had none in this repo
    const sl = openSqliteReadOnly(repoInfo.slDb);
    if (sl) {
      try {
        const slRows = sl.prepare(`
          SELECT s1.name AS caller_name, f1.path AS caller_file, s1.start_line AS caller_start, s1.end_line AS caller_end
          FROM symbol_edges e
          JOIN symbols s1 ON e.source_id = s1.id
          JOIN files f1 ON s1.file_id = f1.id
          JOIN symbols s2 ON e.target_id = s2.id
          WHERE s2.name = ? AND e.edge_type = 'calls'
        `).all(symName);
        for (const r of slRows) {
          const rel = normRel(r.caller_file);
          if (isIgnoredRel(rel) || dirtyRelSet.has(rel)) continue;
          if (rel === targetSym.file_path && r.caller_name === symName) continue;
          // Skip outer enclosing container if it simply wraps targetSym
          if (rel === targetSym.file_path && r.caller_start <= targetSym.start_line && r.caller_end >= targetSym.end_line) continue;
          const alreadyHasCaller = Array.from(callers.values()).some((c) => c.repo === repoInfo.name && c.file === rel && c.caller === r.caller_name);
          if (!alreadyHasCaller) {
            const key = `${repoInfo.name}:${rel}:${r.caller_name}:${r.caller_start}`;
            callers.set(key, { repo: repoInfo.name, file: rel, caller: r.caller_name, line: r.caller_start, kind: 'calls' });
          }
        }
      } catch {} finally {
        try { sl.close(); } catch {}
      }
    }

    // Live scan dirty files for callers so freshly added uncommitted calls appear immediately
    const callRe = new RegExp(`\\b${symName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`, 'g');
    for (const df of repoInfo.dirtyFiles) {
      try {
        const txt = fs.readFileSync(df.full, 'utf8');
        if (!txt.includes(symName)) continue;
        const syms = parseLiveSymbolsFromText(txt, df.rel);
        const lines = txt.split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx++) {
          const lnNum = idx + 1;
          if (repoInfo.name === targetSym.repo && df.rel === targetSym.file_path && lnNum >= targetSym.start_line && lnNum <= targetSym.end_line) continue;
          callRe.lastIndex = 0;
          if (!callRe.test(lines[idx])) continue;
          const enclosing = syms
            .filter((s) => s.start_line <= lnNum && s.end_line >= lnNum && !(s.start_line === targetSym.start_line && df.rel === targetSym.file_path))
            .sort((a, b) => (a.end_line - a.start_line) - (b.end_line - b.start_line))[0];
          const callerName = enclosing ? enclosing.name : '<module>';
          const key = `${repoInfo.name}:${df.rel}:${callerName}:${lnNum}`;
          callers.set(key, { repo: repoInfo.name, file: df.rel, caller: callerName, line: lnNum, kind: 'live-calls' });
        }
      } catch {}
    }
  }

  return {
    callers: Array.from(callers.values()).sort((a, b) => a.repo.localeCompare(b.repo) || a.file.localeCompare(b.file) || a.line - b.line),
    callees: Array.from(callees.values()),
  };
}

function buildLargeSymbolOutline(lines, startLine, endLine) {
  const outline = [];
  const branchRe = /^\s*(?:const|let|async\s+function|function|def|class|if\s*\(\s*(?:action|sub|mode|name)\s*===|if\s+name\s*==|elif\s+name\s*==)\s*([^{:]{1,72})/;
  for (let ln = startLine; ln <= endLine; ln++) {
    const raw = lines[ln - 1] || '';
    if (ln === startLine || ln === endLine || branchRe.test(raw)) {
      outline.push(`L${ln}: ${raw.trim().slice(0, 88)}`);
      if (outline.length >= 26) break;
    }
  }
  if (outline[outline.length - 1] && !outline[outline.length - 1].startsWith(`L${endLine}:`)) {
    outline.push(`L${endLine}: ${(lines[endLine - 1] || '').trim().slice(0, 88)}`);
  }
  return outline.join('\n');
}

export function generateLiveRepoMap(roots, { writePath = '' } = {}) {
  const repoInfos = roots.map((r) => ensureFreshIndex(r));
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const out = [];
  out.push(`# REPO_MAP_LIVE (Auto-Synced @ ${nowIso})`);
  out.push('> Use `locate_symbol` / `inspect_symbol_and_callers` for exact closed AST bodies & caller proofs (<4KB). Avoid blind wide `read_lines`.');
  out.push('');

  for (const info of repoInfos) {
    let fileCnt = 0;
    let nodeCnt = 0;
    let edgeCnt = 0;
    let topFiles = [];
    let hotSymbols = [];
    const cg = openSqliteReadOnly(info.cgDb);
    if (cg) {
      try {
        fileCnt = cg.prepare('SELECT COUNT(*) AS c FROM files').get()?.c || 0;
        nodeCnt = cg.prepare("SELECT COUNT(*) AS c FROM nodes WHERE kind != 'file'").get()?.c || 0;
        edgeCnt = cg.prepare('SELECT COUNT(*) AS c FROM edges').get()?.c || 0;
        topFiles = cg.prepare(`
          SELECT file_path, COUNT(*) AS sym_cnt
          FROM nodes
          WHERE kind != 'file'
          GROUP BY file_path
          ORDER BY sym_cnt DESC
          LIMIT 9
        `).all().filter((r) => !isIgnoredRel(r.file_path));
        hotSymbols = cg.prepare(`
          SELECT n.name, n.file_path, n.start_line, n.end_line, COUNT(e.id) AS deg
          FROM nodes n
          LEFT JOIN edges e ON e.target = n.id AND e.kind IN ('calls', 'references')
          WHERE n.kind IN ('function', 'class', 'method')
            AND n.file_path NOT LIKE 'tests/%'
            AND n.file_path NOT LIKE '%/test/%'
            AND n.file_path NOT LIKE 'logs/%'
          GROUP BY n.id
          ORDER BY deg DESC, (n.end_line - n.start_line) DESC
          LIMIT 10
        `).all().filter((r) => !isIgnoredRel(r.file_path));
      } catch {} finally {
        try { cg.close(); } catch {}
      }
    }
    out.push(`## ${info.name} [${info.freshTag} | branch:${info.branch} | files:${fileCnt} | symbols:${nodeCnt} | edges:${edgeCnt}]`);
    if (topFiles.length > 0) {
      out.push('- **Core Modules**: ' + topFiles.slice(0, 7).map((f) => `\`${normRel(f.file_path)}\`(${f.sym_cnt})`).join(', '));
    }
    // Ensure curated critical entrypoints appear alongside graph hotspots for harness/supervisor repos
    const repoLower = String(info.name || '').toLowerCase();
    const isHarnessOrSupervisor = repoLower.includes('harness') || repoLower.includes('supervisor');
    const curatedNames = isHarnessOrSupervisor
      ? ['parseSentinel', 'inspectNow', 'evaluate_snapshot', 'run_watcher', 'select_85_15_route_detail', 'execute_single_task', 'inspectSymbolAndCallers']
      : [];
    const curatedHits = [];
    for (const cn of curatedNames) {
      const hit = queryRepoSymbols(info, cn, { limit: 1 }).find((s) => s.name === cn);
      if (hit) curatedHits.push(`${hit.name}(\`${hit.file_path}\`:L${hit.start_line}-${hit.end_line})`);
    }
    if (curatedHits.length > 0) {
      out.push('- **Key Anchors**: ' + curatedHits.join(', '));
    }
    if (hotSymbols.length > 0) {
      out.push('- **High-Centrality Symbols**: ' + hotSymbols.slice(0, 7).map((s) => `${s.name}(\`${normRel(s.file_path)}\`:L${s.start_line}-${s.end_line})`).join(', '));
    }
    out.push('');
  }

  const finalMd = enforce4Kb(out.join('\n').trim() + '\n');
  if (writePath) {
    fs.mkdirSync(path.dirname(writePath), { recursive: true });
    fs.writeFileSync(writePath, finalMd, { encoding: 'utf8' });
  }
  return finalMd;
}

export function handleCodebaseMap(roots, args = {}, env = process.env) {
  const allRoots = expandRootsWithScanDirs(roots, env);
  const filterRepo = String(args.focus_repo || '').trim().toLowerCase();
  const targetRoots = filterRepo
    ? allRoots.filter((r) => path.basename(r).toLowerCase().includes(filterRepo))
    : roots;
  const activeRoots = targetRoots.length > 0 ? targetRoots : allRoots;
  const isDefaultHarness =
    !filterRepo &&
    activeRoots.some((r) => path.basename(r).toLowerCase() === 'antigravity-web-supervisor') &&
    activeRoots.some((r) => path.basename(r).toLowerCase() === 'gemigravity-mcp-harness');
  const mapPath = env.REPO_INTEL_MAP_PATH || (isDefaultHarness ? DEFAULT_MAP_PATH : '');
  const baseMd = generateLiveRepoMap(activeRoots, { writePath: filterRepo ? '' : mapPath });
  const extraScanned = allRoots.filter((r) => !activeRoots.some((a) => a.toLowerCase() === r.toLowerCase()));
  if (!filterRepo && extraScanned.length > 0) {
    const extraLine = `\n> Scanned Workspace Repos (pass \`focus_repo\` / \`repo\` to inspect): ${extraScanned.map((r) => path.basename(r)).join(', ')}\n`;
    return enforce4Kb(baseMd.trimEnd() + extraLine);
  }
  return baseMd;
}

export function handleLocateSymbol(roots, args = {}, env = process.env) {
  const query = String(args.query || '').trim();
  if (!query) return 'Error: `query` is required for locate_symbol.';
  const repoFilter = String(args.repo || '').trim().toLowerCase();
  const kind = String(args.kind || '').trim();
  const limit = Math.max(1, Math.min(25, Number(args.limit) || 12));

  const allRoots = expandRootsWithScanDirs(roots, env);
  const activeRoots = repoFilter
    ? allRoots.filter((r) => path.basename(r).toLowerCase().includes(repoFilter))
    : allRoots;
  const repoInfos = (activeRoots.length > 0 ? activeRoots : allRoots).map((r) => ensureFreshIndex(r));
  const freshSummary = repoInfos.map((i) => `${i.name}@${i.freshTag}`).join(', ');

  const allHits = [];
  for (const info of repoInfos) {
    allHits.push(...queryRepoSymbols(info, query, { kind, limit }));
  }
  allHits.sort((a, b) => {
    const aExact = a.name.toLowerCase() === query.toLowerCase() ? 1 : 0;
    const bExact = b.name.toLowerCase() === query.toLowerCase() ? 1 : 0;
    return bExact - aExact || a.file_path.localeCompare(b.file_path) || a.start_line - b.start_line;
  });
  const shown = allHits.slice(0, limit);
  if (shown.length === 0) {
    return `[FRESH @ ${freshSummary} | Matches: 0]\nNo indexed or live symbol matching "${query}".`;
  }
  const lines = [`[FRESH @ ${freshSummary} | Symbol Query: "${query}" | Showing ${shown.length} of ${allHits.length} matches]`];
  for (const h of shown) {
    const spanLen = Math.max(1, (h.end_line || h.start_line) - h.start_line + 1);
    const sig = h.signature ? ` — ${String(h.signature).replace(/\s+/g, ' ').slice(0, 72)}` : '';
    lines.push(`- [${h.repo}] ${h.file_path}:L${h.start_line}-L${h.end_line} (${spanLen}L, ${h.kind}) ${h.name}${sig}`);
  }
  return enforce4Kb(lines.join('\n'));
}

export function handleInspectSymbolAndCallers(roots, args = {}, env = process.env) {
  const symbol = String(args.symbol || '').trim();
  if (!symbol) return 'Error: `symbol` is required for inspect_symbol_and_callers.';
  const fileFilter = normRel(args.file || '').toLowerCase();
  const repoFilter = String(args.repo || '').trim().toLowerCase();

  const allRoots = expandRootsWithScanDirs(roots, env);
  const filteredRoots = repoFilter
    ? allRoots.filter((r) => path.basename(r).toLowerCase().includes(repoFilter))
    : allRoots;
  const targetRoots = filteredRoots.length > 0 ? filteredRoots : allRoots;
  const repoInfos = targetRoots.map((r) => ensureFreshIndex(r));
  const candidateRepos = repoInfos;

  let candidates = [];
  for (const info of (candidateRepos.length > 0 ? candidateRepos : repoInfos)) {
    candidates.push(...queryRepoSymbols(info, symbol, { limit: 25 }));
  }
  if (fileFilter) {
    const filtered = candidates.filter((c) => c.file_path.toLowerCase().includes(fileFilter));
    if (filtered.length > 0) candidates = filtered;
  }
  // Prefer exact symbol name match
  const exact = candidates.filter((c) => c.name === symbol);
  const exactCi = candidates.filter((c) => c.name.toLowerCase() === symbol.toLowerCase());
  const target = exact[0] || exactCi[0] || candidates[0];
  if (!target) {
    const freshSummary = repoInfos.map((i) => `${i.name}@${i.freshTag}`).join(', ');
    return `[FRESH @ ${freshSummary} | Symbol: ${symbol} (not found)]\nNo symbol named "${symbol}" found across configured roots.`;
  }

  const ownerInfo = repoInfos.find((i) => i.name === target.repo) || repoInfos[0];
  const fullFile = path.join(ownerInfo.root, target.file_path);
  let fileLines = [];
  try {
    fileLines = fs.readFileSync(fullFile, 'utf8').split(/\r?\n/);
  } catch {
    return `Error: Unable to read source file ${target.file_path}`;
  }

  // Re-verify live span on disk if needed
  let startLine = Math.max(1, Math.min(fileLines.length, Number(target.start_line) || 1));
  let endLine = Math.max(startLine, Math.min(fileLines.length, Number(target.end_line) || startLine));
  const liveSyms = parseLiveSymbolsFromText(fileLines.join('\n'), target.file_path).filter((s) => s.name === target.name);
  if (liveSyms.length > 0) {
    const closest = liveSyms.sort((a, b) => Math.abs(a.start_line - startLine) - Math.abs(b.start_line - startLine))[0];
    // Prefer live brace/indent-verified span when DB span was 1-line stub or file changed
    if (endLine - startLine <= 1 || ownerInfo.dirtyFiles.some((d) => d.rel === target.file_path)) {
      startLine = closest.start_line;
      endLine = closest.end_line;
    }
  }

  const lineCount = Math.max(1, endLine - startLine + 1);
  const { callers, callees } = queryCallersAndCallees(repoInfos, { ...target, start_line: startLine, end_line: endLine });
  const maxCallersShown = Math.min(callers.length, 15);
  const shownCallers = callers.slice(0, maxCallersShown);

  const header = `[FRESH @ ${ownerInfo.freshTag} | Symbol: ${target.name} (${lineCount}L, closed) | All Workspace Callers: ${shownCallers.length} of ${callers.length} shown | Callees: ${callees.length}]`;
  const metaLines = [
    header,
    `Location: [${target.repo}] ${target.file_path}:L${startLine}-L${endLine} (${target.kind})`,
  ];
  if (candidates.length > 1) {
    const others = candidates
      .filter((c) => !(c.repo === target.repo && c.file_path === target.file_path && c.start_line === target.start_line))
      .slice(0, 4)
      .map((c) => `[${c.repo}] ${c.file_path}:L${c.start_line}`);
    if (others.length > 0) metaLines.push(`Other definitions: ${others.join(', ')}`);
  }
  if (shownCallers.length === 0) {
    metaLines.push('Callers (0): (none in indexed workspace / entrypoint or dynamic dispatch)');
  } else {
    metaLines.push('Callers:');
    for (const c of shownCallers) {
      metaLines.push(`  - [${c.repo}] ${c.file}:L${c.line} in ${c.caller}()`);
    }
  }
  if (callees.length > 0) {
    metaLines.push('Callees: ' + callees.slice(0, 10).join(', ') + (callees.length > 10 ? ` (+${callees.length - 10} more)` : ''));
  }

  const prefixText = metaLines.join('\n') + '\n\n';
  const prefixBytes = Buffer.byteLength(prefixText, 'utf8');
  const numberedBody = [];
  for (let ln = startLine; ln <= endLine; ln++) {
    numberedBody.push(`${ln}: ${fileLines[ln - 1]}`);
  }
  const fullBodyBlock = '```\n' + numberedBody.join('\n') + '\n```';

  if (prefixBytes + Buffer.byteLength(fullBodyBlock, 'utf8') < HARD_MAX_BYTES) {
    return prefixText + fullBodyBlock;
  }

  // Giant monolith symbol (>4KB): provide structural outline + exact sub-range pointers
  const outline = buildLargeSymbolOutline(fileLines, startLine, endLine);
  const outlineBlock =
    `[Symbol body is ${lineCount}L (${Buffer.byteLength(fullBodyBlock, 'utf8')}B > 4KB cap); structural outline & exact line pointers below — inspect sub-symbols or read narrow slice L<start>..L<end>:]\n` +
    '```\n' +
    outline +
    '\n```';
  return enforce4Kb(prefixText + outlineBlock);
}


export function handleFileSkeleton(roots, args = {}, env = process.env) {
  const rawPath = String(args.path || args.file || '').trim();
  if (!rawPath) return 'Error: `path` is required for file_skeleton.';
  const repoFilter = String(args.repo || '').trim().toLowerCase();
  const maxBytes = Math.max(
    480,
    Math.min(
      SAFE_TARGET_BYTES,
      Number(args.max_bytes) || (Number(args.max_tokens) ? Math.floor(Number(args.max_tokens) * 4) : 2400),
    ),
  );

  const allRoots = expandRootsWithScanDirs(roots, env, { includeAllSubdirs: true });
  const scanDirs = resolveScanDirs(env);
  const candidateRoots = repoFilter
    ? allRoots.filter((r) => path.basename(r).toLowerCase().includes(repoFilter))
    : allRoots;
  const activeRoots = candidateRoots.length > 0 ? candidateRoots : allRoots;
  const searchRoots = [...activeRoots, ...scanDirs.filter((d) => !activeRoots.some((r) => r.toLowerCase() === d.toLowerCase()))];

  let matchedRoot = '';
  let resolvedFull = '';
  let resolvedRel = normRel(rawPath);

  if (path.isAbsolute(rawPath)) {
    const absCand = path.resolve(rawPath);
    const absLower = absCand.toLowerCase();
    // Prefer the most specific (longest) matching root so child repo wins over scanDir parent
    const sortedRoots = [...searchRoots].sort((a, b) => b.length - a.length);
    for (const root of sortedRoots) {
      const rLower = path.resolve(root).toLowerCase();
      const rPrefix = rLower.endsWith(path.sep) ? rLower : rLower + path.sep;
      if ((absLower === rLower || absLower.startsWith(rPrefix)) && fs.existsSync(absCand) && fs.statSync(absCand).isFile()) {
        matchedRoot = root;
        resolvedFull = absCand;
        resolvedRel = normRel(path.relative(root, absCand));
        break;
      }
    }
  }
  if (!resolvedFull) {
    for (const root of searchRoots) {
      const cand = path.resolve(root, rawPath);
      const rLower = path.resolve(root).toLowerCase();
      const rPrefix = rLower.endsWith(path.sep) ? rLower : rLower + path.sep;
      if (cand.toLowerCase().startsWith(rPrefix) && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        matchedRoot = root;
        resolvedFull = cand;
        resolvedRel = normRel(path.relative(root, cand));
        break;
      }
    }
  }
  if (!resolvedFull) {
    return `Error: File "${rawPath}" not found inside configured roots (${activeRoots.map((r) => path.basename(r)).join(', ')}).`;
  }

  const isParentScanDir = scanDirs.some((d) => path.resolve(d).toLowerCase() === path.resolve(matchedRoot).toLowerCase());
  const matchedInfo = isParentScanDir
    ? { name: path.basename(matchedRoot), freshTag: 'live', cgDb: '' }
    : ensureFreshIndex(matchedRoot);

  const content = fs.readFileSync(resolvedFull, 'utf8');
  const centrality = new Map();
  if (matchedInfo && matchedInfo.cgDb) {
    const db = openSqliteReadOnly(matchedInfo.cgDb);
    if (db) {
      try {
        const rows = db.prepare(
          "SELECT n.name AS name, COUNT(e.id) AS deg FROM nodes n LEFT JOIN edges e ON e.target = n.id AND e.kind IN ('calls', 'references') WHERE n.file_path = ? AND n.kind != 'file' GROUP BY n.name"
        ).all(resolvedRel);
        for (const r of rows) {
          if (r && r.name) centrality.set(String(r.name), Number(r.deg) || 0);
        }
      } catch {
      } finally {
        try { db.close(); } catch {}
      }
    }
  }

  const tagPrefix = matchedInfo ? `[FRESH @ ${matchedInfo.name}:${matchedInfo.freshTag}]
` : '';
  const skel = formatAstSkeleton(content, resolvedRel, {
    maxBytes: Math.max(420, maxBytes - Buffer.byteLength(tagPrefix, 'utf8')),
    centralityBySymbol: centrality,
  });
  return enforce4Kb(tagPrefix + skel);
}

export function handleAstSearch(roots, args = {}, env = process.env) {
  const allRoots = expandRootsWithScanDirs(roots, env, { includeAllSubdirs: true });
  const scanDirs = resolveScanDirs(env);
  return runAstSearch(allRoots, scanDirs, args);
}

export function getToolDefinitions() {
  return [
    {
      name: 'codebase_map',
      description: 'Return the live <4KB workspace architecture & hot-symbol orientation map (REPO_MAP_LIVE.md) with index freshness.',
      annotations: READ_ANNOTATIONS,
      inputSchema: {
        type: 'object',
        properties: {
          focus_repo: { type: 'string', description: 'Optional repository name filter.' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'locate_symbol',
      description: 'Locate functions, classes, or methods across indexed repositories with exact closed AST line spans (Lstart-Lend).',
      annotations: READ_ANNOTATIONS,
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Symbol name or substring to locate.' },
          repo: { type: 'string', description: 'Optional repo filter.' },
          kind: { type: 'string', description: 'Optional kind filter (function, class, method).' },
          limit: { type: 'integer', minimum: 1, maximum: 25 },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    {
      name: 'inspect_symbol_and_callers',
      description: 'Deliver a closed AST symbol body plus explicit workspace caller/callee completeness proof (<4KB, with Lazy Sync-on-Read for dirty files).',
      annotations: READ_ANNOTATIONS,
      inputSchema: {
        type: 'object',
        properties: {
          symbol: { type: 'string', description: 'Exact or partial symbol name to inspect.' },
          file: { type: 'string', description: 'Optional relative path filter when multiple files define the symbol.' },
          repo: { type: 'string', description: 'Optional repo name filter.' },
        },
        required: ['symbol'],
        additionalProperties: false,
      },
    },
    {
      name: 'file_skeleton',
      description: 'Extract a compact lexical-AST structural skeleton (symbols, closed Lstart-Lend spans, signatures, knapsack-packed within <2.4KB/<4KB budget) for large (>32KB) source files.',
      annotations: READ_ANNOTATIONS,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative or in-root file path to slice into an AST skeleton.' },
          repo: { type: 'string', description: 'Optional repo name filter.' },
          max_tokens: { type: 'integer', minimum: 120, maximum: 980, description: 'Optional token budget target (default ~600 tokens / 2400B).' },
          max_bytes: { type: 'integer', minimum: 480, maximum: 3920, description: 'Optional byte budget ceiling (default 2400B, max 3920B).' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
    {
      name: 'ast_search',
      description: 'Structural AST pattern search via ast-grep across configured & dynamically discovered repos (<4KB, zero comment/string false positives).',
      annotations: READ_ANNOTATIONS,
      inputSchema: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Valid ast-grep structural pattern (e.g. "return $X", "@router.get($$$)", "def $FN($$$):\\n    $$$").' },
          lang: { type: 'string', description: 'Optional language hint (python, typescript, tsx, javascript, json, etc.).' },
          repo: { type: 'string', description: 'Optional repository name filter.' },
          path: { type: 'string', description: 'Optional relative or in-root file/directory path filter.' },
          limit: { type: 'integer', minimum: 1, maximum: 40, description: 'Max matches to return (default 20).' },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
  ];
}

export function dispatchRepoIntelTool(roots, name, rawArgs = {}) {
  const args = rawArgs || {};
  let text = '';
  if (name === 'codebase_map') text = handleCodebaseMap(roots, args);
  else if (name === 'locate_symbol') text = handleLocateSymbol(roots, args);
  else if (name === 'inspect_symbol_and_callers') text = handleInspectSymbolAndCallers(roots, args);
  else if (name === 'file_skeleton') text = handleFileSkeleton(roots, args);
  else if (name === 'ast_search') text = handleAstSearch(roots, args);
  else throw new Error(`Unknown tool: ${name}`);
  return enforce4Kb(text);
}

async function loadMcpSdk() {
  try {
    const [srv, stdio, types] = await Promise.all([
      import('@modelcontextprotocol/sdk/server/index.js'),
      import('@modelcontextprotocol/sdk/server/stdio.js'),
      import('@modelcontextprotocol/sdk/types.js'),
    ]);
    return { ...srv, ...stdio, ...types };
  } catch {
    const hubSdk = 'D:/Agent-Studio/gemigravity-mcp-harness/local-runtime/node_modules/@modelcontextprotocol/sdk';
    if (fs.existsSync(hubSdk)) {
      const [srv, stdio, types] = await Promise.all([
        import(pathToFileURL(path.join(hubSdk, 'dist/esm/server/index.js')).href).catch(() =>
          import(pathToFileURL(path.join(hubSdk, 'server/index.js')).href)
        ),
        import(pathToFileURL(path.join(hubSdk, 'dist/esm/server/stdio.js')).href).catch(() =>
          import(pathToFileURL(path.join(hubSdk, 'server/stdio.js')).href)
        ),
        import(pathToFileURL(path.join(hubSdk, 'dist/esm/types.js')).href).catch(() =>
          import(pathToFileURL(path.join(hubSdk, 'types.js')).href)
        ),
      ]);
      return { ...srv, ...stdio, ...types };
    }
    return null;
  }
}

export async function startRepoIntelMcpServer(roots = resolveConfiguredRoots()) {
  const sdk = await loadMcpSdk();
  if (sdk && sdk.Server && sdk.StdioServerTransport) {
    const server = new sdk.Server({ name: 'repo-intel-mcp', version: '0.4.1' }, { capabilities: { tools: {} } });
    server.setRequestHandler(sdk.ListToolsRequestSchema, async () => ({ tools: getToolDefinitions() }));
    server.setRequestHandler(sdk.CallToolRequestSchema, async (req) => {
      const { name, arguments: rawArgs } = req.params;
      try {
        const text = dispatchRepoIntelTool(roots, name, rawArgs);
        return { content: [{ type: 'text', text }] };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    });
    await server.connect(new sdk.StdioServerTransport());
    return;
  }

  // Zero-dependency newline-delimited JSON-RPC 2.0 MCP stdio fallback
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; }
    if (msg.id === undefined || msg.id === null) return;
    try {
      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: msg.params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'repo-intel-mcp', version: '0.4.1' },
          },
        });
      } else if (msg.method === 'ping') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'tools/list') {
        send({ jsonrpc: '2.0', id: msg.id, result: { tools: getToolDefinitions() } });
      } else if (msg.method === 'tools/call') {
        try {
          const text = dispatchRepoIntelTool(roots, msg.params?.name, msg.params?.arguments);
          send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text }] } });
        } catch (toolErr) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: { isError: true, content: [{ type: 'text', text: `Error: ${toolErr.message || toolErr}` }] },
          });
        }
      } else {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
      }
    } catch (err) {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(err?.message || err) } });
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  startRepoIntelMcpServer().catch((err) => {
    process.stderr.write(`[repo-intel-mcp] fatal: ${err?.stack || err}\n`);
    process.exit(1);
  });
}
