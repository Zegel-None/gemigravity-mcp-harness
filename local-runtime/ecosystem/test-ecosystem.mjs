import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_STATUSES } from './ecosystem-doctor.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROUTER_PATH = join(__dirname, 'ecosystem-router.json');
const DOCTOR_PATH = join(__dirname, 'ecosystem-doctor.mjs');
const DOC_PATH = join(__dirname, 'GOOGLE_ECOSYSTEM_ROUTING.md');

const EXPECTED_SCENARIOS = [
  'code-new-module',
  'code-local-debug',
  'ui-design-loop',
  'long-docs-rag',
  'heavy-gpu-compute',
  'media-assets',
  'writing-polish',
  'cloud-backup-sync',
  'project-board',
  'remote-mobile-inbox',
  'overnight-notify-approval',
  'dead-mans-switch-watchdog'
];

const REQUIRED_DOCTOR_IDS = [
  'node',
  'py',
  'rg',
  'bd',
  'nlm',
  'rclone',
  'colab',
  ':3006/healthz',
  ':17881/healthz',
  ':17755',
  'stitch',
  'colab-mcp',
  'antigravity-flow',
  'agy-powertools'
];

test('all ecosystem files are UTF-8 without BOM and non-empty regular files', () => {
  for (const p of [ROUTER_PATH, DOCTOR_PATH, DOC_PATH]) {
    const st = lstatSync(p);
    assert.equal(st.isFile(), true);
    assert.equal(st.isSymbolicLink(), false);
    assert.ok(st.size > 0);
    const buf = readFileSync(p);
    assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, p + ' must not contain UTF-8 BOM');
  }
});

test('ecosystem-router.json covers all 9 scenarios and enforces all guardrail invariants', () => {
  const router = JSON.parse(readFileSync(ROUTER_PATH, 'utf8'));
  assert.equal(router.schemaVersion, 1);
  assert.ok(router.routes && typeof router.routes === 'object');
  assert.deepEqual(Object.keys(router.routes).sort(), [...EXPECTED_SCENARIOS].sort());

  const guardrails = router.guardrails;
  assert.ok(guardrails && typeof guardrails === 'object');

  // 1. Locked pools must include antigravity and $40 GCP credits, and forbid auto-dispatch
  assert.ok(Array.isArray(guardrails.lockedPools));
  const agyLock = guardrails.lockedPools.find(p => p.poolId === 'antigravity');
  const gcpLock = guardrails.lockedPools.find(p => p.poolId === 'gcp-credits-40usd' || p.amountUsdMonthly === 40);
  assert.ok(agyLock, 'antigravity must be present in lockedPools');
  assert.equal(agyLock.autoDispatchAllowed, false, 'antigravity must never enter auto-dispatch');
  assert.ok(gcpLock, '$40 GCP credit pool must be present in lockedPools');
  assert.equal(gcpLock.autoDispatchAllowed, false, '$40 GCP credit pool must never enter auto-dispatch');
  assert.equal(gcpLock.amountUsdMonthly, 40);

  // Ensure autoDispatchPools do not contain locked pools and enforce <=15% Pool C threshold
  const autoPools = Object.values(guardrails.autoDispatchPools || {});
  assert.ok(autoPools.length >= 3);
  for (const pool of autoPools) {
    assert.notEqual(pool.id, 'antigravity');
    assert.notEqual(pool.id, 'gcp-credits-40usd');
  }
  assert.equal(guardrails.autoDispatchPools.poolC.skipWhenRemainingPctLTE, 15);
  assert.equal(guardrails.autoDispatchPools.poolC.minRemainingPctExclusive, 15);

  // 1b. L0 / L1 / L2 architectureTiers must exist
  assert.ok(router.architectureTiers?.L0 && router.architectureTiers?.L1 && router.architectureTiers?.L2);

  // 2. Retired or rejected list & antiPatterns must explicitly cover Jules, Project Mariner, Tabletop, Google Keep, NotebookLM live handoff, MCP polling, and DIY Firebase panel
  assert.ok(Array.isArray(guardrails.retiredOrRejected));
  const retiredNames = guardrails.retiredOrRejected.map(item => item.name);
  assert.ok(retiredNames.includes('Jules'), 'Jules must be listed in retiredOrRejected');
  assert.ok(retiredNames.includes('Project Mariner'), 'Project Mariner must be listed in retiredOrRejected');
  assert.ok(retiredNames.includes('Tabletop'), 'Tabletop must be listed in retiredOrRejected');
  assert.ok(retiredNames.includes('Google Keep'), 'Google Keep must be listed in retiredOrRejected');

  assert.ok(Array.isArray(guardrails.antiPatterns) && guardrails.antiPatterns.length >= 4);
  const antiPatternIds = guardrails.antiPatterns.map(a => a.id);
  assert.ok(antiPatternIds.includes('no-google-keep-automation'));
  assert.ok(antiPatternIds.includes('no-notebooklm-live-handoff-or-board'));
  assert.ok(antiPatternIds.includes('no-llm-workspace-mcp-polling'));
  assert.ok(antiPatternIds.includes('no-diy-firebase-fullstack-panel'));

  // 3. No retired/rejected tool can act as primary route in any scenario
  const bannedInPrimary = [/\bjules\b/i, /project\s+mariner/i, /\btabletop\b/i, /eloquence/i, /google\s+keep/i];
  for (const key of EXPECTED_SCENARIOS) {
    const route = router.routes[key];
    assert.equal(route.scenario, key);
    assert.ok(typeof route.primary === 'string' && route.primary.trim().length > 0);
    assert.ok(typeof route.fallback === 'string' && route.fallback.trim().length > 0);
    assert.ok(typeof route.triggerThreshold === 'string' && route.triggerThreshold.trim().length > 0);
    assert.ok(Array.isArray(route.localEntrypoints) && route.localEntrypoints.length > 0);
    for (const re of bannedInPrimary) {
      assert.equal(re.test(route.primary), false, 'Scenario ' + key + ' primary route must not use retired/rejected product: ' + route.primary);
    }
  }

  // Automated new-module route must not use locked antigravity or $40 credits as primary
  assert.equal(/antigravity-manual|gcp-credits/i.test(router.routes['code-new-module'].primary), false);

  // L0+L1 project-board SSOT & L1 routes verification
  assert.match(router.routes['project-board'].primary, /\.harness\/tasks\.json/);
  assert.match(router.routes['project-board'].primary, /60s.*batchUpdate/);
  assert.equal(router.routes['remote-mobile-inbox'].tier, 'L1');
  assert.match(router.routes['remote-mobile-inbox'].primary, /Google Tasks API/);
  assert.equal(router.routes['overnight-notify-approval'].tier, 'L1');
  assert.match(router.routes['overnight-notify-approval'].primary, /Gmail API.*Nonce/i);
  assert.equal(router.routes['dead-mans-switch-watchdog'].tier, 'L1');
  assert.match(router.routes['dead-mans-switch-watchdog'].primary, /Google Apps Script.*A1/i);
});

test('ecosystem-doctor.mjs --json exits 0 and emits valid schema covering all required probes', async () => {
  const result = await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [DOCTOR_PATH, '--json'], {
      cwd: __dirname,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', d => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', d => { stderr += d; });
    child.once('error', rejectPromise);
    child.once('close', code => resolvePromise({ code, stdout, stderr }));
  });

  assert.equal(result.code, 0, 'doctor --json exited non-zero: ' + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.schemaVersion, 1);
  assert.equal(typeof report.checkedAt, 'string');
  assert.ok(Array.isArray(report.checks));

  const byId = new Map(report.checks.map(c => [c.id, c]));
  for (const reqId of REQUIRED_DOCTOR_IDS) {
    assert.ok(byId.has(reqId), 'Missing required doctor check: ' + reqId);
  }

  for (const item of report.checks) {
    assert.ok(ALLOWED_STATUSES.includes(item.status), 'Invalid status ' + item.status + ' on ' + item.id);
    assert.ok(typeof item.category === 'string' && item.category.length > 0);
    assert.ok(typeof item.target === 'string' && item.target.length > 0);
    assert.ok(typeof item.detail === 'string' && item.detail.length > 0);
  }

  assert.equal(
    report.summary.ready + report.summary.dormant_installed + report.summary.missing_optional,
    report.summary.total
  );
  assert.equal(report.summary.total, report.checks.length);
  assert.equal(byId.get('node').status, 'ready');
  assert.equal(byId.get('rclone').status, 'ready', 'rclone at D:\\Agent-Studio\\_tools\\rclone\\rclone.exe should be ready');
  assert.match(byId.get('rclone').detail, /rclone v/i);
  assert.match(byId.get('rclone').detail, /rclone\.exe/i);
  assert.equal(byId.get('agy-powertools').status, 'ready');
});
