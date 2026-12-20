import {describe, expect, it} from 'vitest';
import {
  createInitialHarnessTasksState,
  isPostPricingSwitch,
  sanitizeRemoteSandboxBranch,
  summarizeContractCounts,
  truncateErrorPreview,
  type HarnessTasksState,
  type TokenLedgerRecord,
  type ToolTelemetryRecord,
} from '../src/index.ts';

describe('@harness/shared-contracts', () => {
  it('enforces locked pools and sandbox branch isolation on initial SSOT state', () => {
    const state: HarnessTasksState = createInitialHarnessTasksState('2026-12-20T00:00:00Z');
    expect(state.schemaVersion).toBe(1);
    expect(state.pools.antigravity.locked).toBe(true);
    expect(state.pools.gcpCreditsUsd.locked).toBe(true);
    expect(sanitizeRemoteSandboxBranch('bd-204', 'main')).toBe('sandbox/bd-204');
    expect(sanitizeRemoteSandboxBranch('bd-204', 'master')).toBe('sandbox/bd-204');
    expect(sanitizeRemoteSandboxBranch('bd-204', 'sandbox/bd-204')).toBe('sandbox/bd-204');
  });

  it('validates ToolTelemetryRecord and TokenLedgerRecord contract helpers', () => {
    const telemetry: ToolTelemetryRecord[] = [
      {
        ts: '2026-12-20T01:00:00Z',
        sessionId: 'sess-1',
        tabId: 'tab-1',
        toolName: 'ctx_search',
        workloadType: 'rd',
        durationMs: 18,
        deduplicated: true,
        ok: true,
      },
    ];
    const ledger: TokenLedgerRecord[] = [
      {
        ts: '2026-12-20T01:00:05Z',
        experimentGroup: 'B_harness',
        taskId: 'bd-101',
        poolId: 'ai-studio-build',
        model: 'gemini-4-neon',
        routeAction: 'REUSE_HOT',
        idleSecBeforeTurn: 95,
        cachedInputTokens: 48000,
        uncachedInputTokens: 1200,
        outputTokens: 640,
        usagePctDelta: 0.4,
      },
    ];

    const summary = summarizeContractCounts(
      createInitialHarnessTasksState('2026-12-20T00:00:00Z'),
      telemetry,
      ledger,
    );
    expect(summary.lockedPoolCount).toBe(2);
    expect(summary.deduplicatedCalls).toBe(1);
    expect(summary.ledgerEntries).toBe(1);
    expect(isPostPricingSwitch('2026-12-20T10:00:00Z')).toBe(false);
    expect(isPostPricingSwitch('2027-01-12T00:00:00Z')).toBe(true);
    expect(truncateErrorPreview('x'.repeat(200))?.length).toBe(160);
  });
});
