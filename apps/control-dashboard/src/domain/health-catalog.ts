import type {HarnessTasksState} from '@harness/shared-contracts';
import type {AbBenchmarkResult} from '@harness/ab-benchmark';
import type {LocalEcosystemDoctorReport} from '@harness/ultra-ecosystem-kit';
import type {SimulatorInput, TurnEconomicsResult} from './ttl-simulator.ts';

export type HealthLightState = 'locked' | 'nominal' | 'guarded' | 'circuit_breaker';

export interface LiveHealthOverlay {
  gateway17881Ok?: boolean;
  doctor?: LocalEcosystemDoctorReport | null;
}

export interface EcosystemHealthComponent {
  index: number;
  id: string;
  label: string;
  tier: 'L0' | 'L1';
  category: 'Quota Pool' | 'Workspace 0-Token' | 'Ultra Offload';
  state: HealthLightState;
  statusText: string;
  detail: string;
  webJumpUrl?: string;
}

export const ECOSYSTEM_COMPONENT_LABELS = [
  'Antigravity(LOCKED)',
  'GCP-$40/$100(LOCKED)',
  'Build-PoolA',
  'WebUltra-PoolB(60/75%)',
  'CLI-PoolC(>15%)',
  'Tasks-Inbox',
  'Gmail-NonceGate',
  'Sheets-ReadonlyBoard',
  'GAS-DeadManSwitch',
  'Drive-20/30TB-Rclone',
  'GeminiNotebook-Offloader',
  'Stitch-DesignMD',
  'Colab-EphemeralGPU',
] as const;

export function buildHealthCatalog(
  pools: HarnessTasksState['pools'],
  liveOverlay?: LiveHealthOverlay,
): EcosystemHealthComponent[] {
  const poolBGuarded =
    pools.webUltraPoolB.remaining5hPct <= pools.webUltraPoolB.soloProtect5h ||
    pools.webUltraPoolB.remainingWeeklyPct <= pools.webUltraPoolB.soloProtectWeekly;
  const poolCTripped = pools.cliPoolC.remainingMonthlyPct <= pools.cliPoolC.minGatePct;
  const poolAGuarded = pools.buildPoolA.newAppLimitHit || pools.buildPoolA.rpdRemainingPct <= 15;
  const doctorChecks = liveOverlay?.doctor?.checks ?? [];
  const findDoctorCheck = (keywords: readonly string[]) =>
    doctorChecks.find((c) => {
      const hay = `${c.id} ${c.target} ${c.category}`.toLowerCase();
      return keywords.some((kw) => hay.includes(kw));
    });

  const driveCheck = findDoctorCheck(['rclone', 'drive']);
  const nlmCheck = findDoctorCheck(['nlm', 'notebook']);
  const stitchCheck = findDoctorCheck(['stitch']);
  const colabCheck = findDoctorCheck(['colab']);

  const applyDoctorStatus = (
    fallback: string,
    check?: {status: string; detail: string},
  ): {state: HealthLightState; statusText: string} => {
    if (!check) {
      return {state: 'nominal', statusText: fallback};
    }
    if (check.status === 'ready') {
      return {state: 'nominal', statusText: `Live Ready · ${fallback}`};
    }
    if (check.status === 'dormant_installed' || check.status === 'missing_optional') {
      return {state: 'guarded', statusText: `${check.status} · ${fallback}`};
    }
    return {state: 'guarded', statusText: `${check.status} · ${fallback}`};
  };

  const driveLive = applyDoctorStatus('rclone copy + check Verified', driveCheck);
  const nlmLive = applyDoctorStatus('>80KB Static Only · 500/600 Cap', nlmCheck);
  const stitchLive = applyDoctorStatus('3-Section DESIGN.md Guard', stitchCheck);
  const colabLive = applyDoctorStatus('1000/2000 CU · Auto-Teardown', colabCheck);

  return [
    {
      index: 1,
      id: 'antigravity',
      label: 'Antigravity(LOCKED)',
      tier: 'L0',
      category: 'Quota Pool',
      state: 'locked',
      statusText: 'LOCKED · Human Primary Only',
      detail: 'Excluded from unattended auto-dispatch; reserved for interactive Gemini 4 Carbon/Neon.',
    },
    {
      index: 2,
      id: 'gcp-credits',
      label: 'GCP-$40/$100(LOCKED)',
      tier: 'L0',
      category: 'Quota Pool',
      state: 'locked',
      statusText: `LOCKED · $${pools.gcpCreditsUsd.remainingUsd}/$${pools.gcpCreditsUsd.monthlyCap} Reserve`,
      detail: 'Monthly GCP developer credit reserve hard-locked against routine worker burn.',
    },
    {
      index: 3,
      id: 'build-pool-a',
      label: 'Build-PoolA',
      tier: 'L0',
      category: 'Quota Pool',
      state: poolAGuarded ? 'guarded' : 'nominal',
      statusText: pools.buildPoolA.newAppLimitHit
        ? `NEW_APP_LIMIT · ${pools.buildPoolA.rpdRemainingPct}% RPD`
        : `Nominal · ${pools.buildPoolA.rpdRemainingPct}% RPD`,
      detail: 'Primary autonomous worker distinguishing NEW_APP_LIMIT from true RPD exhaustion.',
      webJumpUrl: 'https://aistudio.google.com/',
    },
    {
      index: 4,
      id: 'web-ultra-pool-b',
      label: 'WebUltra-PoolB(60/75%)',
      tier: 'L0',
      category: 'Quota Pool',
      state: poolBGuarded ? 'guarded' : 'nominal',
      statusText: poolBGuarded
        ? `Protected · 5h ${pools.webUltraPoolB.remaining5hPct}% / Wk ${pools.webUltraPoolB.remainingWeeklyPct}%`
        : `Nominal · 5h ${pools.webUltraPoolB.remaining5hPct}% / Wk ${pools.webUltraPoolB.remainingWeeklyPct}%`,
      detail: 'Secondary pool constrained by SOLO_ULTRA_MODE 60% (5h) and 75% (weekly) floors.',
      webJumpUrl: 'https://gemini.google.com/',
    },
    {
      index: 5,
      id: 'cli-pool-c',
      label: 'CLI-PoolC(>15%)',
      tier: 'L0',
      category: 'Quota Pool',
      state: poolCTripped ? 'circuit_breaker' : 'nominal',
      statusText: poolCTripped
        ? `CIRCUIT BREAKER ≤15% (${pools.cliPoolC.remainingMonthlyPct}%)`
        : `Nominal · ${pools.cliPoolC.remainingMonthlyPct}% Monthly`,
      detail: `Third-party CLI agents (${pools.cliPoolC.agents.join(', ')}) skipped automatically at ≤15%.`,
    },
    {
      index: 6,
      id: 'tasks-inbox',
      label: 'Tasks-Inbox',
      tier: 'L1',
      category: 'Workspace 0-Token',
      state: 'nominal',
      statusText: '0-Token Outbound · 60-90s Poll',
      detail: '[Agent-Inbox] syncs into sandbox/<id> worktree branches; never pushes to main.',
      webJumpUrl: 'https://tasks.google.com/',
    },
    {
      index: 7,
      id: 'gmail-nonce-gate',
      label: 'Gmail-NonceGate',
      tier: 'L1',
      category: 'Workspace 0-Token',
      state: 'nominal',
      statusText: 'SPF+DKIM+Nonce · Self-Only',
      detail: '[Agent-Report] HTML digest + cryptographic APPROVE/DROP short-code gate.',
      webJumpUrl: 'https://mail.google.com/',
    },
    {
      index: 8,
      id: 'sheets-readonly-board',
      label: 'Sheets-ReadonlyBoard',
      tier: 'L1',
      category: 'Workspace 0-Token',
      state: 'nominal',
      statusText: '60s Debounced · Unidirectional',
      detail: 'SSOT .harness/tasks.json projected via values:batchUpdate with 15m A1 heartbeat.',
      webJumpUrl: 'https://docs.google.com/spreadsheets/',
    },
    {
      index: 9,
      id: 'gas-deadman-switch',
      label: 'GAS-DeadManSwitch',
      tier: 'L1',
      category: 'Workspace 0-Token',
      state: 'nominal',
      statusText: 'Cloud Sentinel · >40m Alert',
      detail: 'Apps Script 30m time trigger monitors Overview!A1 UTC timestamp offline-resiliently.',
      webJumpUrl: 'https://script.google.com/',
    },
    {
      index: 10,
      id: 'drive-rclone',
      label: 'Drive-20/30TB-Rclone',
      tier: 'L1',
      category: 'Ultra Offload',
      state: driveLive.state,
      statusText: driveLive.statusText,
      detail: 'Cold archive for token ledgers, logs, and Colab weights on Google One 20TB/30TB.',
      webJumpUrl: 'https://drive.google.com/',
    },
    {
      index: 11,
      id: 'gemini-notebook-offloader',
      label: 'GeminiNotebook-Offloader',
      tier: 'L1',
      category: 'Ultra Offload',
      state: nlmLive.state,
      statusText: nlmLive.statusText,
      detail: 'Static specs & ADR archive via nlm CLI; strictly skips live HANDOFF.md & tasks.json.',
      webJumpUrl: 'https://notebooklm.google.com/',
    },
    {
      index: 12,
      id: 'stitch-design-md',
      label: 'Stitch-DesignMD',
      tier: 'L1',
      category: 'Ultra Offload',
      state: stitchLive.state,
      statusText: stitchLive.statusText,
      detail: '0->1 UI prototyping & DESIGN.md token extraction on independent quota.',
      webJumpUrl: 'https://stitch.withgoogle.com/',
    },
    {
      index: 13,
      id: 'colab-ephemeral-gpu',
      label: 'Colab-EphemeralGPU',
      tier: 'L1',
      category: 'Ultra Offload',
      state: colabLive.state,
      statusText: colabLive.statusText,
      detail: 'Ephemeral T4/L4/A100 batch compute with mandatory teardown and CU budget cap.',
      webJumpUrl: 'https://colab.research.google.com/',
    },
  ];
}

export interface HarnessBundleExport {
  schemaVersion: 1;
  exportedAtUtc: string;
  ssotState: HarnessTasksState;
  simulatorConfig: SimulatorInput;
  simulatorResult: TurnEconomicsResult;
  abSummary: {
    creuReductionPct: number;
    rdDedupRate: number;
    researchDedupRate: number;
    topErrors: string[];
  };
  healthCatalog: EcosystemHealthComponent[];
  webJumpShortcuts: Array<{label: string; url: string; note: string}>;
}

export const WEB_JUMP_SHORTCUTS = [
  {
    label: 'Google Flow / Flow Music',
    url: 'https://labs.google/fx/tools/flow',
    note: '10k/25k monthly media credits (manual timeline only, no headless DOM scraper)',
  },
  {
    label: 'Gemini Notebook Studio',
    url: 'https://notebooklm.google.com/',
    note: 'Audio/Video Overview & Mind Map (browser jump only)',
  },
  {
    label: 'Gemini Canvas',
    url: 'https://gemini.google.com/',
    note: 'Interactive visual/doc polishing surface',
  },
] as const;

export function buildHarnessBundleJson(
  ssotState: HarnessTasksState,
  simulatorConfig: SimulatorInput,
  simulatorResult: TurnEconomicsResult,
  benchmark: AbBenchmarkResult,
): HarnessBundleExport {
  return {
    schemaVersion: 1,
    exportedAtUtc: new Date().toISOString(),
    ssotState,
    simulatorConfig,
    simulatorResult,
    abSummary: {
      creuReductionPct: benchmark.creuReductionPct,
      rdDedupRate: benchmark.dedupStats.rdDedupRate,
      researchDedupRate: benchmark.dedupStats.researchDedupRate,
      topErrors: benchmark.dedupStats.topErrors,
    },
    healthCatalog: buildHealthCatalog(ssotState.pools),
    webJumpShortcuts: [...WEB_JUMP_SHORTCUTS],
  };
}
