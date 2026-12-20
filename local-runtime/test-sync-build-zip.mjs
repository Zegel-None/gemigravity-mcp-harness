import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mergeExtractedBuild, waitForNewZip } from './sync-build-zip.mjs';

function makeFixtureZip(workDir) {
  const srcDir = path.join(workDir, 'build-export');
  const files = {
    'packages/m1/index.ts': 'export const m1 = 42;\n',
    'apps/control-dashboard/App.tsx': 'export function App() { return null; }\n',
    'LICENSE': 'ADVERSARIAL LICENSE OVERWRITE\n',
    'README.md': 'ADVERSARIAL README OVERWRITE\n',
    'local-runtime/lean-fs-mcp.mjs': '// ADVERSARIAL OVERWRITE\n',
  };
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(srcDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  const zipPath = path.join(workDir, 'fixture-build.zip');
  const psCmd = `Compress-Archive -LiteralPath '${srcDir.replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`;
  execFileSync('powershell', ['-NoProfile', '-Command', psCmd], {
    stdio: 'pipe',
    windowsHide: true,
  });
  return zipPath;
}

function makeTargetRepo(workDir) {
  const targetDir = path.join(workDir, 'target-repo');
  const originals = {
    'LICENSE': 'ORIGINAL_LICENSE_KEEP\n',
    'README.md': 'ORIGINAL_README_KEEP\n',
    'local-runtime/lean-fs-mcp.mjs': '// ORIGINAL_LEAN_FS_KEEP\n',
  };
  for (const [rel, content] of Object.entries(originals)) {
    const full = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return targetDir;
}

test('mergeExtractedBuild merges packages/ and apps/ while strictly protecting immutable paths', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-sync-merge-'));
  try {
    const zipPath = makeFixtureZip(workDir);
    const targetDir = makeTargetRepo(workDir);

    const res = mergeExtractedBuild({ zipPath, targetDir, dryRun: false });

    assert.deepEqual(res.copiedFiles, [
      'apps/control-dashboard/App.tsx',
      'packages/m1/index.ts',
    ]);
    assert.deepEqual(res.skippedProtected, [
      'LICENSE',
      'README.md',
      'local-runtime/lean-fs-mcp.mjs',
    ]);

    assert.equal(
      fs.readFileSync(path.join(targetDir, 'packages/m1/index.ts'), 'utf8'),
      'export const m1 = 42;\n'
    );
    assert.equal(
      fs.readFileSync(path.join(targetDir, 'apps/control-dashboard/App.tsx'), 'utf8'),
      'export function App() { return null; }\n'
    );
    assert.equal(fs.readFileSync(path.join(targetDir, 'LICENSE'), 'utf8'), 'ORIGINAL_LICENSE_KEEP\n');
    assert.equal(fs.readFileSync(path.join(targetDir, 'README.md'), 'utf8'), 'ORIGINAL_README_KEEP\n');
    assert.equal(
      fs.readFileSync(path.join(targetDir, 'local-runtime/lean-fs-mcp.mjs'), 'utf8'),
      '// ORIGINAL_LEAN_FS_KEEP\n'
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('mergeExtractedBuild with dryRun performs zero disk writes', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-sync-dry-'));
  try {
    const zipPath = makeFixtureZip(workDir);
    const targetDir = makeTargetRepo(workDir);

    const res = mergeExtractedBuild({ zipPath, targetDir, dryRun: true });

    assert.deepEqual(res.copiedFiles, [
      'apps/control-dashboard/App.tsx',
      'packages/m1/index.ts',
    ]);
    assert.equal(fs.existsSync(path.join(targetDir, 'packages/m1/index.ts')), false);
    assert.equal(fs.existsSync(path.join(targetDir, 'apps/control-dashboard/App.tsx')), false);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('waitForNewZip ignores .crdownload and resolves once new .zip stabilizes', async () => {
  const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-sync-dl-'));
  try {
    const existingNames = new Set(['old-export.zip']);
    fs.writeFileSync(path.join(dlDir, 'old-export.zip'), 'old', 'utf8');
    const sinceMs = Date.now();

    const crFile = path.join(dlDir, 'project.zip.crdownload');
    const zipFile = path.join(dlDir, 'project.zip');

    setTimeout(() => {
      fs.writeFileSync(crFile, 'partial', 'utf8');
    }, 50);
    setTimeout(() => {
      fs.rmSync(crFile, { force: true });
      fs.writeFileSync(zipFile, 'PK\x03\x04stable-zip-content', 'utf8');
    }, 220);

    const found = await waitForNewZip({
      downloadsDir: dlDir,
      sinceMs,
      existingNames,
      timeoutMs: 4000,
      pollMs: 80,
      stableMs: 500,
    });
    assert.equal(path.resolve(found), path.resolve(zipFile));
  } finally {
    fs.rmSync(dlDir, { recursive: true, force: true });
  }
});
