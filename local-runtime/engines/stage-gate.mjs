#!/usr/bin/env node
/**
 * Unified Stage Verification Gate Engine CLI (local-runtime/engines/stage-gate.mjs)
 *
 * Consolidates the highest-ROI static/contract/security/architecture gates without bloating MCP tool schemas:
 *   - py:   ruff check + ty check
 *   - ts:   biome check + knip
 *   - sec:  gitleaks detect --no-git + semgrep scan
 *   - arch: lint-imports (Python) + depcruise (TS/JS)
 *   - api:  schemathesis run (FastAPI / OpenAPI contract fuzzing)
 *
 * Usage:
 *   node local-runtime/engines/stage-gate.mjs --doctor [--json]
 *   node local-runtime/engines/stage-gate.mjs --target <dir> --profile quick|full|py|ts|sec|arch|api [--json]
 *   node local-runtime/engines/stage-gate.mjs --target <dir> --profile api --openapi <file-or-url> [--base-url <url>]
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ENGINE_SPECS = [
  { id: 'ruff', group: 'py', bins: ['ruff.exe', 'ruff'], versionArgs: ['--version'] },
  { id: 'ty', group: 'py', bins: ['ty.exe', 'ty'], versionArgs: ['--version'] },
  { id: 'biome', group: 'ts', bins: ['biome.cmd', 'biome.exe', 'biome'], versionArgs: ['--version'] },
  { id: 'knip', group: 'ts', bins: ['knip.cmd', 'knip.exe', 'knip'], versionArgs: ['--version'] },
  { id: 'ast-grep', group: 'search', bins: ['ast-grep.cmd', 'ast-grep.exe', 'sg.cmd', 'ast-grep'], versionArgs: ['--version'] },
  { id: 'schemathesis', group: 'api', bins: ['schemathesis.exe', 'schemathesis'], versionArgs: ['--version'] },
  { id: 'semgrep', group: 'sec', bins: ['semgrep.exe', 'semgrep'], versionArgs: ['--version'] },
  { id: 'gitleaks', group: 'sec', bins: ['gitleaks.exe', 'gitleaks'], versionArgs: ['version'] },
  { id: 'depcruise', group: 'arch', bins: ['depcruise.cmd', 'depcruise.exe', 'depcruise'], versionArgs: ['--version'] },
  { id: 'lint-imports', group: 'arch', bins: ['lint-imports.exe', 'lint-imports'], versionArgs: ['--version'] },
];

function parseArgs(argv) {
  const opts = {
    doctor: false,
    json: false,
    target: process.cwd(),
    profile: 'quick',
    openapi: '',
    baseUrl: '',
    semgrepConfig: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--doctor') opts.doctor = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--target' && argv[i + 1]) opts.target = path.resolve(argv[++i]);
    else if (a === '--profile' && argv[i + 1]) opts.profile = String(argv[++i]).toLowerCase();
    else if (a === '--openapi' && argv[i + 1]) opts.openapi = argv[++i];
    else if (a === '--base-url' && argv[i + 1]) opts.baseUrl = argv[++i];
    else if (a === '--semgrep-config' && argv[i + 1]) opts.semgrepConfig = argv[++i];
  }
  return opts;
}

function resolveBin(bins) {
  const isWin = process.platform === 'win32';
  const probe = isWin ? 'where.exe' : 'which';
  for (const name of bins) {
    try {
      const out = execFileSync(probe, [name], {
        encoding: 'utf8',
        timeout: 2000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const first = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
      if (first) return first;
    } catch {}
  }
  return null;
}

function execBin(binPath, args, { cwd, timeout = 60000 } = {}) {
  const isWin = process.platform === 'win32';
  const ext = path.extname(binPath).toLowerCase();
  const opts = {
    cwd,
    encoding: 'utf8',
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  const t0 = Date.now();
  try {
    let stdout;
    if (isWin && (ext === '.cmd' || ext === '.bat')) {
      stdout = execFileSync('cmd.exe', ['/d', '/s', '/c', binPath, ...args], opts);
    } else {
      stdout = execFileSync(binPath, args, opts);
    }
    return { status: 0, stdout: String(stdout || ''), stderr: '', durationMs: Date.now() - t0 };
  } catch (err) {
    return {
      status: typeof err?.status === 'number' ? err.status : 1,
      stdout: String(err?.stdout || ''),
      stderr: String(err?.stderr || ''),
      durationMs: Date.now() - t0,
      timedOut: Boolean(err?.killed || err?.code === 'ETIMEDOUT'),
    };
  }
}

function hasFilesWithExt(dir, exts, maxDepth = 3, depth = 0) {
  if (depth > maxDepth) return false;
  const ignore = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', '.codegraph', '.srclight', '.runtime']);
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  for (const e of entries) {
    if (e.isFile() && exts.has(path.extname(e.name).toLowerCase())) return true;
  }
  for (const e of entries) {
    if (e.isDirectory() && !e.name.startsWith('.') && !ignore.has(e.name)) {
      if (hasFilesWithExt(path.join(dir, e.name), exts, maxDepth, depth + 1)) return true;
    }
  }
  return false;
}

function runDoctor() {
  const results = ENGINE_SPECS.map((spec) => {
    const bin = resolveBin(spec.bins);
    let version = '';
    if (bin) {
      const r = execBin(bin, spec.versionArgs, { timeout: 6000 });
      version = `${r.stdout}\n${r.stderr}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
    }
    return { id: spec.id, group: spec.group, available: Boolean(bin), path: bin, version: version.slice(0, 80) };
  });
  return {
    ok: results.every((r) => r.available),
    availableCount: results.filter((r) => r.available).length,
    totalCount: results.length,
    engines: results,
  };
}

function discoverVenvPython(targetDir) {
  const isWin = process.platform === 'win32';
  const relCandidates = isWin
    ? [path.join('Scripts', 'python.exe'), 'python.exe']
    : [path.join('bin', 'python3'), path.join('bin', 'python')];

  const explicit = String(process.env.HARNESS_TY_PYTHON || '').trim();
  if (explicit && fs.existsSync(explicit)) return path.resolve(explicit);

  const activeVenv = String(process.env.VIRTUAL_ENV || '').trim();
  if (activeVenv) {
    for (const rel of relCandidates) {
      const p = path.join(activeVenv, rel);
      if (fs.existsSync(p)) return path.resolve(p);
    }
  }

  let cur = path.resolve(targetDir);
  for (let depth = 0; depth <= 2; depth++) {
    for (const vdir of ['.venv', 'venv']) {
      for (const rel of relCandidates) {
        const cand = path.join(cur, vdir, rel);
        if (fs.existsSync(cand)) return cand;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  if (isWin) {
    const pyLauncher = resolveBin(['py.exe', 'py']);
    if (pyLauncher) {
      for (const verFlag of ['-3.14', '-3.13', '-3']) {
        const r = execBin(pyLauncher, [verFlag, '-c', 'import pytest, sys; print(sys.executable)'], { timeout: 3000 });
        const exe = r.status === 0 ? r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] : '';
        if (exe && fs.existsSync(exe)) return path.resolve(exe);
      }
    }
  }
  return null;
}

function buildPreview(stdout, stderr, maxLines = 8) {
  const combined = `${stdout}\n${stderr}`
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  return combined.slice(0, maxLines).join('\n').slice(0, 700);
}

function runGateChecks(opts) {
  const target = opts.target;
  if (!fs.existsSync(target)) {
    return { ok: false, error: `Target directory not found: ${target}`, checks: [] };
  }
  const hasPy = fs.existsSync(path.join(target, 'pyproject.toml')) || hasFilesWithExt(target, new Set(['.py']));
  const hasTs = fs.existsSync(path.join(target, 'package.json')) || hasFilesWithExt(target, new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']));
  const profile = opts.profile;
  const groups = new Set(
    profile === 'full'
      ? ['py', 'ts', 'sec', 'arch', 'api']
      : profile === 'quick'
        ? ['py', 'ts', 'sec']
        : profile.split(',').map((s) => s.trim()).filter(Boolean),
  );

  const checks = [];
  const runOne = (id, group, binNames, args, { skipReason = '', timeout = 60000 } = {}) => {
    if (skipReason) {
      checks.push({ id, group, status: 'skip', reason: skipReason, durationMs: 0 });
      return;
    }
    const bin = resolveBin(binNames);
    if (!bin) {
      checks.push({ id, group, status: 'skip', reason: 'binary not installed', durationMs: 0 });
      return;
    }
    const r = execBin(bin, args, { cwd: target, timeout });
    checks.push({
      id,
      group,
      status: r.status === 0 ? 'pass' : 'fail',
      exitCode: r.status,
      durationMs: r.durationMs,
      timedOut: Boolean(r.timedOut),
      preview: r.status === 0 ? '' : buildPreview(r.stdout, r.stderr),
    });
  };

  if (groups.has('py')) {
    runOne('ruff', 'py', ['ruff.exe', 'ruff'], ['check', '--no-cache', '--output-format', 'concise', '.'], {
      skipReason: hasPy ? '' : 'no Python files detected',
    });
    const venvPy = hasPy ? discoverVenvPython(target) : null;
    const tyArgs = venvPy ? ['check', '--python', venvPy, '.'] : ['check', '.'];
    runOne('ty', 'py', ['ty.exe', 'ty'], tyArgs, {
      skipReason: hasPy ? '' : 'no Python files detected',
    });
  }

  if (groups.has('ts')) {
    runOne('biome', 'ts', ['biome.cmd', 'biome.exe', 'biome'], ['lint', '--diagnostic-level=error', '--no-errors-on-unmatched', '.'], {
      skipReason: hasTs ? '' : 'no JS/TS files detected',
    });
    const hasPkg = fs.existsSync(path.join(target, 'package.json'));
    if (profile === 'full' || groups.has('ts')) {
      runOne('knip', 'ts', ['knip.cmd', 'knip.exe', 'knip'], ['--no-progress'], {
        skipReason: hasPkg ? '' : 'no package.json in target root',
      });
    }
  }

  if (groups.has('sec')) {
    runOne('gitleaks', 'sec', ['gitleaks.exe', 'gitleaks'], ['detect', '--no-git', '--source', '.', '--no-banner'], {
      timeout: 30000,
    });
    if (profile === 'full' || profile === 'sec') {
      const cfg = opts.semgrepConfig || 'auto';
      runOne('semgrep', 'sec', ['semgrep.exe', 'semgrep'], ['scan', '--config', cfg, '--error', '--quiet', '.'], {
        timeout: 90000,
      });
    }
  }

  if (groups.has('arch')) {
    const hasImportLinterCfg =
      fs.existsSync(path.join(target, '.importlinter')) ||
      (fs.existsSync(path.join(target, 'pyproject.toml')) &&
        fs.readFileSync(path.join(target, 'pyproject.toml'), 'utf8').includes('[tool.importlinter]'));
    runOne('lint-imports', 'arch', ['lint-imports.exe', 'lint-imports'], [], {
      skipReason: hasImportLinterCfg ? '' : 'no .importlinter or [tool.importlinter] config in target',
    });
    const depCfg = ['.dependency-cruiser.cjs', '.dependency-cruiser.js', '.dependency-cruiser.json'].find((f) =>
      fs.existsSync(path.join(target, f)),
    );
    runOne('depcruise', 'arch', ['depcruise.cmd', 'depcruise.exe', 'depcruise'], ['--config', depCfg || '.dependency-cruiser.cjs', 'src'], {
      skipReason: depCfg && fs.existsSync(path.join(target, 'src')) ? '' : 'no .dependency-cruiser config + src/ in target',
    });
  }

  if (groups.has('api')) {
    const apiArgs = ['run', opts.openapi];
    if (opts.baseUrl) apiArgs.push('--url', opts.baseUrl);
    runOne('schemathesis', 'api', ['schemathesis.exe', 'schemathesis'], apiArgs, {
      skipReason: opts.openapi ? '' : 'pass --openapi <schema.json|url> (and --base-url <url>) to run API fuzzing',
      timeout: 90000,
    });
  }

  const failed = checks.filter((c) => c.status === 'fail');
  return {
    ok: failed.length === 0,
    target,
    profile,
    passed: checks.filter((c) => c.status === 'pass').length,
    failed: failed.length,
    skipped: checks.filter((c) => c.status === 'skip').length,
    checks,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.doctor) {
    const report = runDoctor();
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`[STAGE-GATE DOCTOR] ${report.availableCount}/${report.totalCount} engines available`);
      for (const e of report.engines) {
        console.log(`  - ${e.id.padEnd(14)} [${e.group.padEnd(6)}] ${e.available ? 'OK' : 'MISSING'}  ${e.version || e.path || ''}`);
      }
    }
    process.exit(report.ok ? 0 : 1);
  }

  const report = runGateChecks(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`[STAGE-GATE | ${report.profile}] target=${report.target} | pass=${report.passed} fail=${report.failed} skip=${report.skipped}`);
    for (const c of report.checks) {
      const info = c.status === 'skip' ? `(${c.reason})` : `(${c.durationMs}ms)`;
      console.log(`  - ${c.id.padEnd(14)} ${c.status.toUpperCase().padEnd(4)} ${info}`);
      if (c.preview) {
        for (const line of c.preview.split('\n')) console.log(`      ${line}`);
      }
    }
  }
  process.exit(report.ok ? 0 : 1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) main();
export { runDoctor, runGateChecks };
