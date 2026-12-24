import harnessPolicyJson from '../../../config/harness-policy.json' with {type: 'json'};
import type {HarnessTasksState, TokenLedgerRecord, ToolTelemetryRecord} from './types.ts';

export const HARNESS_POLICY = harnessPolicyJson;
export const PRICING_ERA_SWITCH_UTC = HARNESS_POLICY.pricingAndCache.pricingEraSwitchUtc;
export const HOT_CACHE_TTL_SECONDS = HARNESS_POLICY.pricingAndCache.hotCacheTtlSeconds;
export const CREU_WEIGHTS_PRE_2027 = HARNESS_POLICY.pricingAndCache.creuWeights.pre2027;
export const CREU_WEIGHTS_POST_2027 = HARNESS_POLICY.pricingAndCache.creuWeights.post2027;
export const HARNESS_PORTS = HARNESS_POLICY.ports;
export const GAS_TRIGGER_INTERVAL_MINUTES = HARNESS_POLICY.timeouts.gasTriggerIntervalMinutes;
export const GAS_MIN_JITTER_MARGIN_MINUTES = HARNESS_POLICY.timeouts.gasMinJitterMarginMinutes;
export const GATEWAY_SLOT1_TIMEOUT_MS = HARNESS_POLICY.timeouts.gatewaySlot1TimeoutSec * 1000;
export const GOLDEN_FOUR_TOOLS = [
  'ctx_execute',
  'ctx_search',
  'edit_file',
  'write_file',
] as const;

export function sanitizeRemoteSandboxBranch(taskId: string, candidateBranch?: string): string {
  const safeId = taskId.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!candidateBranch) {
    return `sandbox/${safeId}`;
  }
  const normalized = candidateBranch.trim();
  if (
    normalized === 'main' ||
    normalized === 'master' ||
    !normalized.startsWith('sandbox/')
  ) {
    return `sandbox/${safeId}`;
  }
  return normalized;
}

export function truncateErrorPreview(errorText: string | undefined, maxLen = 160): string | undefined {
  if (!errorText) {
    return undefined;
  }
  return errorText.length <= maxLen ? errorText : `${errorText.slice(0, maxLen - 1)}…`;
}

export function createInitialHarnessTasksState(nowIso = '2026-12-20T00:00:00.000Z'): HarnessTasksState {
  return {
    schemaVersion: 1,
    updatedAtUtc: nowIso,
    pools: {
      antigravity: {locked: true},
      gcpCreditsUsd: {monthlyCap: 40, remainingUsd: 40, locked: true},
      buildPoolA: {rpdRemainingPct: 84, newAppLimitHit: false},
      webUltraPoolB: {
        remaining5hPct: 78,
        remainingWeeklyPct: 86,
        soloProtect5h: 60,
        soloProtectWeekly: 75,
      },
      cliPoolC: {
        remainingMonthlyPct: 42,
        minGatePct: 15,
        agents: ['pi', 'opencode', 'amp', 'vercel-fx'],
      },
    },
    tasks: [
      {
        id: 'bd-101',
        title: 'Bootstrap shared L0/L1 contracts and monorepo workspaces',
        source: 'local',
        slotId: 'dhs-slot-1',
        worktreeBranch: 'sandbox/bd-101',
        status: 'done',
        riskLevel: 'low',
        selfGatePassed: true,
        updatedAtUtc: nowIso,
      },
      {
        id: 'bd-102',
        externalGoogleTaskId: 'gtask-8821',
        title: 'Prepare M1-M6 autonomous build verification harness',
        source: 'google-tasks',
        slotId: 'dhs-slot-2',
        worktreeBranch: 'sandbox/bd-102',
        status: 'ready',
        riskLevel: 'medium',
        updatedAtUtc: nowIso,
      },
    ],
  };
}

export function isPostPricingSwitch(tsIso: string): boolean {
  return Date.parse(tsIso) >= Date.parse(PRICING_ERA_SWITCH_UTC);
}

export function summarizeContractCounts(
  state: HarnessTasksState,
  telemetry: readonly ToolTelemetryRecord[],
  ledger: readonly TokenLedgerRecord[],
): {
  taskCount: number;
  lockedPoolCount: number;
  deduplicatedCalls: number;
  ledgerEntries: number;
} {
  const lockedPoolCount =
    (state.pools.antigravity.locked ? 1 : 0) +
    (state.pools.gcpCreditsUsd.locked ? 1 : 0);
  const deduplicatedCalls = telemetry.filter((item) => item.deduplicated).length;
  return {
    taskCount: state.tasks.length,
    lockedPoolCount,
    deduplicatedCalls,
    ledgerEntries: ledger.length,
  };
}
