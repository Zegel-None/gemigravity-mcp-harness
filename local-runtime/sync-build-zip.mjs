import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROTECTED_TOP_LEVEL = new Set([
  '.git',
  'LICENSE',
  'README.md',
  '.gitignore',
  'local-runtime',
  'docs',
]);

const ALLOWED_DIRS = new Set(['packages', 'apps', 'src', 'public']);
const ALLOWED_FILE_PATTERNS = [
  /^index\.html$/i,
  /^package\.json$/i,
  /^tsconfig(\..+)?\.json$/i,
  /^vitest\.config\..+$/i,
  /^vite\.config\..+$/i,
  /^postcss\.config\..+$/i,
  /^tailwind\.config\..+$/i,
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

function isProtectedRel(relPosix) {
  const clean = relPosix.replace(/^\/+/, '');
  if (!clean) return true;
  const top = clean.split('/')[0];
  for (const p of PROTECTED_TOP_LEVEL) {
    if (top.toLowerCase() === p.toLowerCase()) return true;
  }
  return false;
}

function isAllowedBuildRel(relPosix) {
  const clean = relPosix.replace(/^\/+/, '');
  if (!clean) return false;
  const parts = clean.split('/');
  if (parts.length > 1) {
    return ALLOWED_DIRS.has(parts[0]);
  }
  return ALLOWED_FILE_PATTERNS.some((re) => re.test(parts[0]));
}

export async function triggerBuildDownloadZip({
  tabId,
  bridgeUrl = 'http://127.0.0.1:17755',
  tokenPath = path.join(os.homedir(), 'mcp-superassistant', 'supervisor-bridge.token'),
} = {}) {
  if (!Number.isInteger(tabId) || tabId <= 0) {
    throw new Error(`Invalid tabId: ${tabId}`);
  }
  if (!fs.existsSync(tokenPath)) {
    throw new Error(`Supervisor bridge token not found: ${tokenPath}`);
  }
  const token = fs.readFileSync(tokenPath, 'utf8').trim();
  if (!token) {
    throw new Error(`Supervisor bridge token is empty: ${tokenPath}`);
  }
  const url = `${bridgeUrl.replace(/\/+$/, '')}/supervisor/rpc`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Supervisor-Token': token,
    },
    body: JSON.stringify({
      action: 'intervene',
      tabId,
      payload: { interveneAction: 'download_zip', preferDirectCapture: process.env.HARNESS_DISABLE_MAIN_ZIP_TAP !== '1' },
    }),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }));
  if (!res.ok || !data?.ok) {
    throw new Error(`download_zip RPC failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

export function materializeCapturedZip({
  triggerData,
  downloadsDir = path.join(os.homedir(), 'Downloads'),
  savePath = '',
  existingNames = new Set(),
} = {}) {
  if (!triggerData || typeof triggerData !== "object") return null;
  if (typeof triggerData.savedPath === "string" && triggerData.savedPath && fs.existsSync(triggerData.savedPath)) {
    const buf = fs.readFileSync(triggerData.savedPath);
    if (buf.length >= 22 && buf[0] === 0x50 && buf[1] === 0x4b) return triggerData.savedPath;
  }
  if (typeof triggerData.dataBase64 !== "string" || !triggerData.dataBase64.trim()) return null;
  const buf = Buffer.from(triggerData.dataBase64.trim(), "base64");
  if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error(`Captured ZIP payload failed PK magic header check (${buf.length} bytes)`);
  }
  let targetPath = savePath ? path.resolve(savePath) : "";
  if (!targetPath) {
    fs.mkdirSync(downloadsDir, { recursive: true });
    const rawName = path.basename(String(triggerData.fileName || "aistudio-build-export.zip"));
    let safeName = rawName.replace(/[^A-Za-z0-9._ -]+/g, "_").trim() || "aistudio-build-export.zip";
    if (!safeName.toLowerCase().endsWith(".zip")) safeName += ".zip";
    let cand = path.join(downloadsDir, safeName);
    const existing = existingNames instanceof Set ? existingNames : new Set(existingNames || []);
    if (fs.existsSync(cand) || existing.has(safeName)) {
      const ext = path.extname(safeName);
      const stem = safeName.slice(0, safeName.length - ext.length);
      cand = path.join(downloadsDir, `${stem}-${Date.now()}.zip`);
    }
    targetPath = cand;
  } else {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, buf);
  fs.renameSync(tmpPath, targetPath);
  triggerData.savedPath = targetPath;
  triggerData.byteLength = buf.length;
  triggerData.sha256 = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
  delete triggerData.dataBase64;
  return targetPath;
}

export async function waitForNewZip({
  downloadsDir = path.join(os.homedir(), 'Downloads'),
  sinceMs = Date.now(),
  existingNames = new Set(),
  timeoutMs = 45000,
  pollMs = 150,
  stableMs = 500,
} = {}) {
  const existing = existingNames instanceof Set ? existingNames : new Set(existingNames || []);
  const deadline = Date.now() + timeoutMs;
  const tracked = new Map();

  while (Date.now() < deadline) {
    if (fs.existsSync(downloadsDir)) {
      const entries = fs.readdirSync(downloadsDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const name = ent.name;
        const lower = name.toLowerCase();
        if (lower.endsWith('.crdownload') || lower.endsWith('.tmp') || !lower.endsWith('.zip')) {
          continue;
        }
        if (existing.has(name)) continue;
        const full = path.join(downloadsDir, name);
        let st;
        try {
          st = fs.statSync(full);
        } catch {
          continue;
        }
        if (st.mtimeMs + 1000 < sinceMs) continue;
        if (st.size <= 0) continue;

        const prev = tracked.get(name);
        const now = Date.now();
        if (!prev || prev.size !== st.size) {
          tracked.set(name, { size: st.size, stableSince: now });
        } else if (now - prev.stableSince >= stableMs) {
          return full;
        }
      }
    }
    await sleep(pollMs);
  }
  throw new Error(`Timed out waiting for new .zip in ${downloadsDir} after ${timeoutMs}ms`);
}

function walkFiles(rootDir, curDir = rootDir, out = []) {
  const entries = fs.readdirSync(curDir, { withFileTypes: true });
  for (const ent of entries) {
    const full = path.join(curDir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(rootDir, full, out);
    } else if (ent.isFile()) {
      out.push(full);
    }
  }
  return out;
}

export function mergeExtractedBuild({ zipPath, targetDir, dryRun = false } = {}) {
  if (!zipPath || !fs.existsSync(zipPath)) {
    throw new Error(`ZIP file not found: ${zipPath}`);
  }
  if (!targetDir) {
    throw new Error('targetDir is required');
  }
  const absZip = path.resolve(zipPath);
  const absTarget = path.resolve(targetDir);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-build-zip-'));

  try {
    const extractDir = path.join(tmpRoot, 'extracted');
    const escZip = absZip.replace(/'/g, "''");
    const escOut = extractDir.replace(/'/g, "''");
    const psCmd = `Expand-Archive -LiteralPath '${escZip}' -DestinationPath '${escOut}' -Force`;
    execFileSync('powershell', ['-NoProfile', '-Command', psCmd], {
      stdio: 'pipe',
      windowsHide: true,
    });
    if (!fs.existsSync(extractDir) || fs.readdirSync(extractDir).length === 0) {
      fs.rmSync(extractDir, { recursive: true, force: true });
      const fbCmd = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory('${escZip}', '${escOut}')`;
      execFileSync('powershell', ['-NoProfile', '-Command', fbCmd], {
        stdio: 'pipe',
        windowsHide: true,
      });
    }

    let extractRoot = extractDir;
    const topEntries = fs.readdirSync(extractDir, { withFileTypes: true });
    if (topEntries.length === 1 && topEntries[0].isDirectory()) {
      const singleName = topEntries[0].name;
      if (!ALLOWED_DIRS.has(singleName) && !isProtectedRel(singleName)) {
        extractRoot = path.join(extractDir, singleName);
      }
    }

    const files = walkFiles(extractRoot);
    const copiedFiles = [];
    const skippedProtected = [];

    for (const srcFile of files) {
      const rel = toPosix(path.relative(extractRoot, srcFile));
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        skippedProtected.push(rel);
        continue;
      }
      if (isProtectedRel(rel)) {
        skippedProtected.push(rel);
        continue;
      }
      if (!isAllowedBuildRel(rel)) {
        continue;
      }
      const destFile = path.resolve(absTarget, rel);
      const relCheck = toPosix(path.relative(absTarget, destFile));
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        skippedProtected.push(rel);
        continue;
      }
      if (!dryRun) {
        fs.mkdirSync(path.dirname(destFile), { recursive: true });
        fs.copyFileSync(srcFile, destFile);
      }
      copiedFiles.push(rel);
    }

    copiedFiles.sort();
    skippedProtected.sort();
    return { copiedFiles, skippedProtected };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function runCmdGate(name, cmd, args, cwd) {
  const t0 = Date.now();
  try {
    const out = execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const lines = String(out || '').trim().split(/\r?\n/).filter(Boolean);
    return {
      name,
      ok: true,
      exitCode: 0,
      durationMs: Date.now() - t0,
      tail: lines.slice(-10).join('\n'),
    };
  } catch (err) {
    const combined = `${err.stdout || ''}\n${err.stderr || ''}`.trim();
    const lines = combined.split(/\r?\n/).filter(Boolean);
    return {
      name,
      ok: false,
      exitCode: typeof err.status === 'number' ? err.status : 1,
      durationMs: Date.now() - t0,
      tail: lines.slice(-15).join('\n') || String(err.message || err),
    };
  }
}

export function runVerificationGates({ targetDir } = {}) {
  const absTarget = path.resolve(targetDir);
  const pkgPath = path.join(absTarget, 'package.json');
  let scripts = {};
  if (fs.existsSync(pkgPath)) {
    try {
      scripts = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).scripts || {};
    } catch {
      scripts = {};
    }
  }
  const isWin = process.platform === 'win32';
  const npmCmd = isWin ? 'cmd.exe' : 'npm';
  const wrapArgs = (args) => (isWin ? ['/d', '/s', '/c', 'npm', ...args] : args);
  const gates = [];

  const plan = [
    { name: 'install', args: wrapArgs(['install', '--no-audit', '--no-fund', '--legacy-peer-deps']), enabled: fs.existsSync(pkgPath) },
    { name: 'typecheck', args: wrapArgs(['run', 'typecheck']), enabled: Boolean(scripts.typecheck) },
    { name: 'test', args: wrapArgs(['test']), enabled: Boolean(scripts.test) },
    { name: 'build', args: wrapArgs(['run', 'build']), enabled: Boolean(scripts.build) },
  ];

  for (const step of plan) {
    if (!step.enabled) continue;
    const res = runCmdGate(step.name, npmCmd, step.args, absTarget);
    gates.push(res);
    if (!res.ok) break;
  }
  return gates;
}

function parseCliArgs(argv) {
  const opts = {
    tabId: null,
    zip: null,
    downloadsDir: path.join(os.homedir(), 'Downloads'),
    target: process.cwd(),
    bridgeUrl: 'http://127.0.0.1:17755',
    timeoutSec: 45,
    dryRun: false,
    skipGates: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tab-id') opts.tabId = Number(argv[++i]);
    else if (a === '--zip') opts.zip = argv[++i];
    else if (a === '--downloads-dir') opts.downloadsDir = argv[++i];
    else if (a === '--target') opts.target = argv[++i];
    else if (a === '--bridge-url') opts.bridgeUrl = argv[++i];
    else if (a === '--timeout-sec') opts.timeoutSec = Number(argv[++i]);
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--skip-gates') opts.skipGates = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  let zipPath = opts.zip;
  let triggerResult = null;

  if (!zipPath) {
    if (!opts.tabId) {
      throw new Error('Either --zip <path> or --tab-id <int> must be provided');
    }
    const existingNames = new Set(
      fs.existsSync(opts.downloadsDir) ? fs.readdirSync(opts.downloadsDir) : []
    );
    const sinceMs = Date.now();
    triggerResult = await triggerBuildDownloadZip({
      tabId: opts.tabId,
      bridgeUrl: opts.bridgeUrl,
    });
    zipPath = materializeCapturedZip({ triggerData: triggerResult, downloadsDir: opts.downloadsDir, existingNames });
    if (!zipPath) {
      zipPath = await waitForNewZip({
        downloadsDir: opts.downloadsDir,
        sinceMs,
        existingNames,
        timeoutMs: opts.timeoutSec * 1000,
      });
    }
  }

  const mergeResult = mergeExtractedBuild({
    zipPath,
    targetDir: opts.target,
    dryRun: opts.dryRun,
  });

  const gates = opts.dryRun || opts.skipGates
    ? []
    : runVerificationGates({ targetDir: opts.target });

  const ok = gates.every((g) => g.ok);
  const summary = { ok, zipPath, dryRun: opts.dryRun, triggerResult, mergeResult, gates };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`ZIP: ${zipPath}`);
    console.log(`Copied: ${mergeResult.copiedFiles.length}, SkippedProtected: ${mergeResult.skippedProtected.length}`);
    for (const g of gates) {
      console.log(`Gate [${g.name}]: ${g.ok ? 'PASS' : 'FAIL'} (${g.durationMs}ms, exit=${g.exitCode})`);
    }
  }
  if (!ok) process.exit(1);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
