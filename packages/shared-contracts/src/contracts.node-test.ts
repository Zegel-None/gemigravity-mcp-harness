import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialHarnessTasksState,
  isPostPricingSwitch,
  sanitizeRemoteSandboxBranch,
  summarizeContractCounts,
} from './index.ts';

test('shared-contracts enforces sandbox worktree branch isolation', () => {
  assert.equal(sanitizeRemoteSandboxBranch('bd-900', 'main'), 'sandbox/bd-900');
  assert.equal(sanitizeRemoteSandboxBranch('bd-900', 'master'), 'sandbox/bd-900');
  assert.equal(sanitizeRemoteSandboxBranch('bd-900', 'sandbox/bd-900'), 'sandbox/bd-900');
});

test('shared-contracts detects 2027-01-12 pricing boundary and locked pools', () => {
  assert.equal(isPostPricingSwitch('2026-12-20T10:00:00Z'), false);
  assert.equal(isPostPricingSwitch('2027-01-12T00:00:00Z'), true);
  const state = createInitialHarnessTasksState();
  const counts = summarizeContractCounts(state, [], []);
  assert.equal(counts.lockedPoolCount, 2);
});
