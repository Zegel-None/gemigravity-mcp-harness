import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildDispatcherArgs, DEFAULT_SANDBOX_REPO, MONOREPO_ROOT } from './adapter.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_JSON_PATH = join(__dirname, 'plugin.json');
const ADAPTER_JSON_PATH = join(__dirname, 'subagent-adapter.json');
const ADAPTER_ENTRY_PATH = join(__dirname, 'adapter.mjs');
const SANDBOX_REPO = DEFAULT_SANDBOX_REPO;
mkdirSync(join(SANDBOX_REPO, '.harness'), { recursive: true });
if (!existsSync(join(SANDBOX_REPO, '.git'))) {
  spawnSync('git', ['init', '-q'], { cwd: SANDBOX_REPO, windowsHide: true });
}
if (!existsSync(join(SANDBOX_REPO, '.harness', 'tasks.json'))) {
  writeFileSync(join(SANDBOX_REPO, '.harness', 'tasks.json'), JSON.stringify({ tasks: [] }, null, 2) + '\n', 'utf8');
}
const POWERTOOLS_MODS_LIB = join(homedir(), '.gemini', 'config', 'plugins', 'agy-powertools', 'lib', 'companion-mods.mjs');

const MOD_ID_RE = /^agy-powertools-mods-[a-z0-9][a-z0-9-]{0,47}$/;
const ADAPTER_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const RESERVED_IDS = new Set(['codex', 'claude', 'api', 'cli', 'auto', 'default', 'ext', 'adapter', 'mod', 'system', 'builtin']);
const ALLOWED_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const ALLOWED_PERMISSIONS = new Set(['read-only', 'workspace-write', 'workspace-exec', 'full-access']);
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

function runAdapterStdio(action, payload, extraEnv = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [ADAPTER_ENTRY_PATH, action], {
      cwd: __dirname,
      env: { ...process.env, ...extraEnv },
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', d => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', d => { stderr += d; });
    child.once('error', rejectPromise);
    child.once('close', code => resolvePromise({ code, stdout, stderr }));
    child.stdin.end(JSON.stringify(payload) + '\n', 'utf8');
  });
}

test('plugin.json and subagent-adapter.json satisfy Powertools v2.20.12 schema and regex rules', async () => {
  for (const p of [PLUGIN_JSON_PATH, ADAPTER_JSON_PATH, ADAPTER_ENTRY_PATH]) {
    const st = lstatSync(p);
    assert.equal(st.isSymbolicLink(), false, p + ' must not be a symlink');
    assert.equal(st.isFile(), true, p + ' must be a regular file');
    const rawBuf = readFileSync(p);
    assert.equal(rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf, false, p + ' must not have UTF-8 BOM');
  }

  const pluginStat = lstatSync(PLUGIN_JSON_PATH);
  assert.ok(pluginStat.size > 0 && pluginStat.size < 32 * 1024, 'plugin.json must be < 32 KiB');
  const plugin = JSON.parse(readFileSync(PLUGIN_JSON_PATH, 'utf8'));
  assert.equal(plugin.name, 'agy-powertools-mods-harness-dispatch');
  assert.match(plugin.name, MOD_ID_RE);
  assert.equal(plugin.version, '0.1.0');
  assert.equal(typeof plugin.displayName, 'string');
  assert.ok(plugin.displayName.trim().length > 0 && plugin.displayName.length <= 80);
  assert.equal(typeof plugin.author, 'string');
  assert.ok(plugin.author.trim().length > 0 && plugin.author.length <= 64);
  assert.equal(typeof plugin.description, 'string');
  assert.ok(plugin.description.trim().length > 0 && plugin.description.length <= 280);

  const adapterStat = lstatSync(ADAPTER_JSON_PATH);
  assert.ok(adapterStat.size > 0 && adapterStat.size < 32 * 1024, 'subagent-adapter.json must be < 32 KiB');
  const manifest = JSON.parse(readFileSync(ADAPTER_JSON_PATH, 'utf8'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.id, 'harness-dispatch');
  assert.match(manifest.id, ADAPTER_ID_RE);
  assert.equal(RESERVED_IDS.has(manifest.id), false);
  assert.equal(manifest.runtime, 'node');
  assert.equal(manifest.entry, 'adapter.mjs');
  assert.equal(manifest.defaultModel, 'auto');
  assert.equal(CONTROL_CHARS_RE.test(manifest.defaultModel), false);
  assert.equal(typeof manifest.description, 'object');
  assert.ok(manifest.description['zh-CN'] && manifest.description.en);
  assert.deepEqual(manifest.capabilities, {
    streaming: true,
    resume: false,
    images: false,
    efforts: ['low', 'medium', 'high'],
    permissions: ['read-only', 'workspace-write', 'workspace-exec']
  });
  for (const e of manifest.capabilities.efforts) assert.ok(ALLOWED_EFFORTS.has(e));
  for (const perm of manifest.capabilities.permissions) assert.ok(ALLOWED_PERMISSIONS.has(perm));

  if (existsSync(POWERTOOLS_MODS_LIB)) {
    const ptMods = await import(pathToFileURL(POWERTOOLS_MODS_LIB).href);
    assert.equal(ptMods.isValidCompanionModId(plugin.name), true);
    assert.equal(ptMods.isValidCompanionAdapterId(manifest.id), true);
    const checked = ptMods.validateSubagentAdapterManifest(manifest, { realModRoot: realpathSync(__dirname) });
    assert.equal(checked.ok, true, 'Powertools native validateSubagentAdapterManifest failed: ' + checked.reason);
  }
});

test('buildDispatcherArgs enforces --dry-run for read-only permission and dry-run model', () => {
  const p1 = buildDispatcherArgs({ model: 'auto', permission: 'read-only', cwd: SANDBOX_REPO });
  assert.equal(p1.dryRun, true);
  assert.ok(p1.args.includes('--dry-run'));
  assert.deepEqual(p1.args.slice(0, 4), ['--repo', resolve(SANDBOX_REPO), '--max-tasks', '1']);

  const p2 = buildDispatcherArgs({ model: 'dry-run', permission: 'workspace-exec' });
  assert.equal(p2.dryRun, true);
  assert.ok(p2.args.includes('--dry-run'));
  assert.equal(p2.repoDir, resolve(SANDBOX_REPO));

  const p3 = buildDispatcherArgs({ model: 'auto', permission: 'workspace-exec', prompt: 'dispatch --max-tasks 3 --base-branch feat/slot-test --new-session' });
  assert.equal(p3.dryRun, false);
  assert.equal(p3.maxTasks, 3);
  assert.equal(p3.baseBranch, 'feat/slot-test');
  assert.equal(p3.newSession, true);
  assert.ok(p3.args.includes('--base-branch'));
  assert.ok(p3.args.includes('feat/slot-test'));
  assert.ok(p3.args.includes('--new-session'));
  assert.equal(p3.args.includes('--dry-run'), false);

  const pUnsafe = buildDispatcherArgs({ model: 'auto', permission: 'workspace-exec', prompt: 'dispatch --base-branch ../evil;rm' });
  assert.equal(pUnsafe.baseBranch, '');
  assert.equal(pUnsafe.args.includes('--base-branch'), false);
});

test('stdio probe returns available === true with expected auto and dry-run models', async () => {
  const res = await runAdapterStdio('probe', {
    protocolVersion: 1,
    action: 'probe',
    adapterId: 'harness-dispatch',
    modId: 'agy-powertools-mods-harness-dispatch'
  });
  assert.equal(res.code, 0, 'probe stderr: ' + res.stderr);
  const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, 1);
  const payload = JSON.parse(lines[0]);
  assert.equal(payload.available, true, 'probe should be available on workstation: ' + JSON.stringify(payload));
  assert.equal(payload.version, '0.1.0');
  assert.equal(payload.defaultModel, 'auto');
  assert.ok(Array.isArray(payload.models) && payload.models.length >= 2);
  const modelIds = payload.models.map(m => m.model);
  assert.ok(modelIds.includes('auto'));
  assert.ok(modelIds.includes('dry-run'));
});

test('stdio run with model=dry-run on e2e-sandbox-repo streams valid NDJSON ending in done', async () => {
  const res = await runAdapterStdio('run', {
    protocolVersion: 1,
    action: 'run',
    adapterId: 'harness-dispatch',
    prompt: 'Inspect ready tasks in dry-run mode',
    cwd: SANDBOX_REPO,
    permission: 'workspace-write',
    model: 'dry-run'
  });
  assert.equal(res.code, 0, 'run failed stderr: ' + res.stderr + ' stdout: ' + res.stdout);
  const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.ok(lines.length >= 5, 'Expected init, phase, tool_start, delta, tool_end, done events');
  const events = lines.map(line => JSON.parse(line));
  assert.equal(events[0].type, 'init');
  assert.equal(events[1].type, 'phase');
  assert.equal(events[1].phase, 'starting');
  assert.equal(events[2].type, 'phase');
  assert.equal(events[2].phase, 'tool');
  assert.equal(events[3].type, 'tool_start');
  assert.ok(events.some(e => e.type === 'delta' && typeof e.text === 'string' && e.text.length > 0));
  assert.ok(events.some(e => e.type === 'tool_end' && e.ok === true));
  assert.ok(events.some(e => e.type === 'phase' && e.phase === 'finishing'));
  const last = events[events.length - 1];
  assert.equal(last.type, 'done');
  assert.equal(last.model, 'dry-run');
  const parsedDispatcherOut = JSON.parse(last.text);
  assert.equal(parsedDispatcherOut.ok, true);
  assert.equal(parsedDispatcherOut.dryRun, true);
});

test('HARNESS_DISPATCHER_SCRIPT override handles non-zero exit with error NDJSON event', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'harness-disp-test-'));
  try {
    const failScript = join(tmp, 'fail_dispatcher.py');
    writeFileSync(failScript, 'import sys\nsys.stderr.write("simulated failure\n")\nsys.exit(2)\n', 'utf8');
    const res = await runAdapterStdio('run', {
      protocolVersion: 1,
      action: 'run',
      adapterId: 'harness-dispatch',
      prompt: 'trigger failure',
      cwd: SANDBOX_REPO,
      permission: 'read-only',
      model: 'dry-run'
    }, { HARNESS_DISPATCHER_SCRIPT: failScript });
    assert.notEqual(res.code, 0);
    const events = res.stdout.trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    const last = events[events.length - 1];
    assert.equal(last.type, 'error');
    assert.match(last.message, /simulated failure/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('non-existent req.cwd emits tool_end(ok:false) + error(code:repo-not-found) and exits 1', async () => {
  const missingDir = join(MONOREPO_ROOT, '.runtime', '__non_existent_repo_998877__');
  const res = await runAdapterStdio('run', {
    protocolVersion: 1,
    action: 'run',
    adapterId: 'harness-dispatch',
    prompt: 'Inspect ready tasks',
    cwd: missingDir,
    permission: 'read-only',
    model: 'dry-run'
  });
  assert.equal(res.code, 1);
  const events = res.stdout.trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
  const toolEnd = events.find(e => e.type === 'tool_end');
  assert.ok(toolEnd, 'must emit tool_end on repo-not-found');
  assert.equal(toolEnd.ok, false);
  const last = events[events.length - 1];
  assert.equal(last.type, 'error');
  assert.equal(last.code, 'repo-not-found');
});
