import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HARD_MAX_BYTES = 4096;
const SAFE_TARGET_BYTES = 3900;
const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build',
  '.pytest_cache', '.mypy_cache', '.ruff_cache', '.archify', '.srclight', '.codegraph', '.runtime', 'logs', 'coverage', '.vite',
]);
const PROSE_DOC_EXTS = new Set(['.md', '.mdx', '.markdown', '.txt']);

let cachedAstGrepSpec;

function resolveAstGrepSpec() {
  if (cachedAstGrepSpec !== undefined) return cachedAstGrepSpec;
  const isWin = process.platform === 'win32';
  const probeCmd = isWin ? 'where.exe' : 'which';
  const candidates = isWin ? ['ast-grep.exe', 'ast-grep.cmd', 'sg.exe', 'sg.cmd', 'ast-grep'] : ['ast-grep', 'sg'];
  for (const name of candidates) {
    try {
      const out = execFileSync(probeCmd, [name], {
        encoding: 'utf8',
        timeout: 1500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const first = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
      if (!first) continue;
      if (isWin && first.toLowerCase().endsWith('.cmd')) {
        // Bypass cmd.exe completely so patterns containing spaces, quotes, $, or newlines pass verbatim
        const npmBinDir = path.dirname(first);
        const jsEntry = path.join(npmBinDir, 'node_modules', '@ast-grep', 'cli', 'ast-grep');
        if (fs.existsSync(jsEntry)) {
          cachedAstGrepSpec = { exe: process.execPath, prefixArgs: [jsEntry] };
          return cachedAstGrepSpec;
        }
      }
      cachedAstGrepSpec = { exe: first, prefixArgs: [] };
      return cachedAstGrepSpec;
    } catch {}
  }
  cachedAstGrepSpec = null;
  return null;
}

function execAstGrep(spec, args, cwd, timeout = 12000) {
  const isWin = process.platform === 'win32';
  const ext = path.extname(spec.exe).toLowerCase();
  const fullArgs = [...spec.prefixArgs, ...args];
  const opts = {
    cwd,
    encoding: 'utf8',
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  try {
    let stdout;
    if (isWin && (ext === '.cmd' || ext === '.bat')) {
      stdout = execFileSync('cmd.exe', ['/d', '/s', '/c', spec.exe, ...fullArgs], opts);
    } else {
      stdout = execFileSync(spec.exe, fullArgs, opts);
    }
    return { status: 0, stdout: String(stdout || ''), stderr: '' };
  } catch (err) {
    // ast-grep exits 1 when 0 matches are found (not a crash)
    return {
      status: typeof err?.status === 'number' ? err.status : 1,
      stdout: String(err?.stdout || ''),
      stderr: String(err?.stderr || ''),
    };
  }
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

function clamp4Kb(text) {
  if (Buffer.byteLength(text, 'utf8') < HARD_MAX_BYTES) return text;
  const footer = '\n... [clamped <4KB; narrow with `repo`, `path`, or `lang`]';
  const budget = Math.max(128, SAFE_TARGET_BYTES - Buffer.byteLength(footer, 'utf8'));
  let slice = Buffer.from(text, 'utf8').subarray(0, budget).toString('utf8').replace(/\uFFFD+$/g, '');
  const lastNl = slice.lastIndexOf('\n');
  if (lastNl > budget * 0.6) slice = slice.slice(0, lastNl);
  return slice + footer;
}

function isInsideRoot(candidateAbs, rootAbs) {
  const cLow = path.resolve(candidateAbs).toLowerCase();
  const rLow = path.resolve(rootAbs).toLowerCase();
  const rPrefix = rLow.endsWith(path.sep) ? rLow : rLow + path.sep;
  return cLow === rLow || cLow.startsWith(rPrefix);
}

/**
 * Structural AST search across dynamically discovered roots using ast-grep.
 */
export function runAstSearch(allRoots, scanDirs, args = {}) {
  const pattern = String(args.pattern || '').trim();
  if (!pattern) return 'Error: `pattern` is required for ast_search.';

  const spec = resolveAstGrepSpec();
  if (!spec) return 'Error: `ast-grep` binary not found in PATH.';

  const lang = String(args.lang || '').trim();
  const repoFilter = String(args.repo || '').trim().toLowerCase();
  const rawSubPath = String(args.path || '').trim();
  const limit = Math.max(1, Math.min(40, Number(args.limit) || 20));

  const allowedBases = [...allRoots, ...(scanDirs || [])];
  let targets = [];

  if (rawSubPath) {
    if (path.isAbsolute(rawSubPath)) {
      const absCand = path.resolve(rawSubPath);
      const owner = [...allowedBases]
        .sort((a, b) => b.length - a.length)
        .find((r) => isInsideRoot(absCand, r));
      if (!owner || !fs.existsSync(absCand)) {
        return `Error: Path "${rawSubPath}" not found inside configured roots (${allRoots.map((r) => path.basename(r)).join(', ')}).`;
      }
      targets.push({ repoName: path.basename(owner), repoRoot: owner, searchPath: absCand });
    } else {
      const filtered = repoFilter
        ? allRoots.filter((r) => path.basename(r).toLowerCase().includes(repoFilter))
        : allRoots;
      const pool = filtered.length > 0 ? filtered : allRoots;
      for (const r of pool) {
        const cand = path.resolve(r, rawSubPath);
        if (isInsideRoot(cand, r) && fs.existsSync(cand)) {
          targets.push({ repoName: path.basename(r), repoRoot: r, searchPath: cand });
        }
      }
      if (targets.length === 0) {
        return `Error: Relative path "${rawSubPath}" not found inside configured roots (${pool.map((r) => path.basename(r)).join(', ')}).`;
      }
    }
  } else {
    const filtered = repoFilter
      ? allRoots.filter((r) => path.basename(r).toLowerCase().includes(repoFilter))
      : allRoots;
    const pool = filtered.length > 0 ? filtered : allRoots;
    targets = pool.map((r) => ({ repoName: path.basename(r), repoRoot: r, searchPath: r }));
  }

  const hits = [];
  const errors = [];
  const explicitProseTarget =
    /^(?:md|markdown|mdx|txt)$/i.test(lang) ||
    (rawSubPath && PROSE_DOC_EXTS.has(path.extname(rawSubPath).toLowerCase()));

  for (const t of targets) {
    const cliArgs = ['run', '--pattern', pattern, '--json=stream'];
    if (lang) {
      cliArgs.push('--lang', lang);
    } else if (!explicitProseTarget) {
      cliArgs.push('--globs', '!**/*.md', '--globs', '!**/*.mdx', '--globs', '!**/*.markdown');
    }
    cliArgs.push(t.searchPath);

    const res = execAstGrep(spec, cliArgs, t.repoRoot);
    const out = res.stdout.trim();
    if (!out) {
      if (res.status > 1 && res.stderr.trim()) {
        errors.push(`[${t.repoName}] ${res.stderr.trim().split(/\r?\n/)[0].slice(0, 140)}`);
      }
      continue;
    }
    for (const line of out.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      let item;
      try { item = JSON.parse(trimmed); } catch { continue; }
      const rawFile = item.file || '';
      const absFile = path.isAbsolute(rawFile) ? rawFile : path.resolve(t.repoRoot, rawFile);
      const rel = normRel(path.relative(t.repoRoot, absFile));
      if (!rel || rel.startsWith('..') || isIgnoredRel(rel)) continue;
      if (!explicitProseTarget && PROSE_DOC_EXTS.has(path.extname(rel).toLowerCase())) continue;
      const startLine = (item.range?.start?.line ?? 0) + 1;
      const endLine = (item.range?.end?.line ?? startLine - 1) + 1;
      const snippet = String(item.lines || item.text || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 110);
      hits.push({
        repo: t.repoName,
        file: rel,
        startLine,
        endLine,
        snippet,
      });
    }
  }

  if (hits.length === 0) {
    const scopeNames = targets.map((t) => t.repoName).join(', ');
    const errNote = errors.length > 0 ? `\nDiagnostics: ${errors.slice(0, 2).join('; ')}` : '';
    return clamp4Kb(`[AST-SEARCH | Scope: ${scopeNames} | Pattern: "${pattern}" | Matches: 0]${errNote}`);
  }

  hits.sort((a, b) => a.repo.localeCompare(b.repo) || a.file.localeCompare(b.file) || a.startLine - b.startLine);
  const shown = hits.slice(0, limit);
  const header = `[AST-SEARCH | Pattern: "${pattern}"${lang ? ` | Lang: ${lang}` : ''} | Showing ${shown.length} of ${hits.length} matches]`;
  const body = shown.map(
    (h) => `- [${h.repo}] ${h.file}:L${h.startLine}${h.endLine > h.startLine ? `-L${h.endLine}` : ''} | ${h.snippet}`,
  );
  return clamp4Kb([header, ...body].join('\n'));
}
