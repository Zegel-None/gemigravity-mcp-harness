#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ensureFreshIndex,
  generateLiveRepoMap,
  resolveConfiguredRoots,
} from '../local-runtime/repo-intel-mcp.mjs';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_MAP_OUT = 'D:/Agent-Studio/gemigravity-mcp-harness/.runtime/blackboard/REPO_MAP_LIVE.md';
const HOOK_MARKER = '# [HARNESS-REPO-INTEL-POST-COMMIT]';

function parseArgs(argv) {
  const opts = {
    installHooks: false,
    background: false,
    worker: false,
    mapOut: process.env.REPO_INTEL_MAP_PATH || DEFAULT_MAP_OUT,
    rootsArg: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--install-hooks') opts.installHooks = true;
    else if (a === '--background') opts.background = true;
    else if (a === '--worker') opts.worker = true;
    else if (a === '--map-out' && argv[i + 1]) opts.mapOut = argv[++i];
    else if (a === '--roots' && argv[i + 1]) opts.rootsArg.push(argv[++i]);
  }
  return opts;
}

export function installPostCommitHooks(roots) {
  const scriptPosix = __filename.replace(/\\/g, '/');
  const hookSnippet = [
    HOOK_MARKER,
    `node "${scriptPosix}" --background >/dev/null 2>&1 || true`,
  ].join('\n');
  const installed = [];
  for (const root of roots) {
    const gitDir = path.join(root, '.git');
    if (!fs.existsSync(gitDir)) continue;
    const hooksDir = fs.statSync(gitDir).isDirectory()
      ? path.join(gitDir, 'hooks')
      : null;
    if (!hooksDir) continue;
    fs.mkdirSync(hooksDir, { recursive: true });
    const hookFile = path.join(hooksDir, 'post-commit');
    let content = '#!/bin/sh\n';
    if (fs.existsSync(hookFile)) {
      content = fs.readFileSync(hookFile, 'utf8').replace(/\r\n/g, '\n');
    }
    if (!content.includes(HOOK_MARKER)) {
      content = content.trimEnd() + '\n\n' + hookSnippet + '\n';
      fs.writeFileSync(hookFile, content, { encoding: 'utf8', mode: 0o755 });
    }
    installed.push(hookFile);
  }
  return installed;
}

function main() {
  const argv = process.argv.slice(2);
  const opts = parseArgs(argv);
  const roots = opts.rootsArg.length > 0
    ? resolveConfiguredRoots(['--roots', opts.rootsArg.join(',')])
    : resolveConfiguredRoots([]);

  if (opts.background && !opts.worker) {
    const child = spawn(process.execPath, [__filename, '--worker', '--map-out', opts.mapOut], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return;
  }

  if (opts.installHooks) {
    const hooks = installPostCommitHooks(roots);
    console.log(JSON.stringify({ installedHooks: hooks }));
  }

  for (const r of roots) {
    ensureFreshIndex(r, { forceFull: true, syncTimeoutMs: 20000 });
  }
  const md = generateLiveRepoMap(roots, { writePath: opts.mapOut });
  const bytes = Buffer.byteLength(md, 'utf8');
  if (!opts.worker) {
    console.log(JSON.stringify({ ok: bytes < 4096, mapPath: opts.mapOut, bytes, roots }));
  }
}

main();
