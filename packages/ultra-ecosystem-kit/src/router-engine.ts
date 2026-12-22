import type {HarnessTasksState} from '@harness/shared-contracts';
import ecosystemRouterJson from '../../../local-runtime/ecosystem/ecosystem-router.json' with {type: 'json'};
import type {CliRunner} from './cli-runner.ts';

export interface EcosystemRouteEntry {
  scenario: string;
  tier?: string;
  title: string;
  primary: string;
  fallback: string;
  triggerThreshold: string;
  localEntrypoints: string[];
  automationMode: string;
}

export interface EcosystemRouterSchema {
  schemaVersion: number;
  updatedAt: string;
  tierBaseline: {
    plan: string;
    notebookSourcesCap: {ultra5x: number; ultra20x: number; maxWordsPerSource: number};
    colabComputeUnitsMonthly: {ultra5x: number; ultra20x: number; expiryDays: number};
    gcpDeveloperCreditsMonthlyUsd: {ultra5x: number; ultra20x: number};
    flowCreditsMonthly: {ultra5x: number; ultra20x: number};
  };
  architectureTiers: {
    L0: {name: string; principle: string; components: string[]};
    L1: {name: string; principle: string; components: string[]};
    L2: {name: string; principle: string; rejected: string[]};
  };
  guardrails: {
    lockedPools: Array<{
      poolId: string;
      status: string;
      autoDispatchAllowed: boolean;
      rule: string;
      amountUsdMonthly?: number;
      ultra20xAmountUsdMonthly?: number;
    }>;
    autoDispatchPools: {
      poolA: {id: string; role: string; autoDispatchAllowed: boolean; rule: string};
      poolB: {
        id: string;
        role: string;
        autoDispatchAllowed: boolean;
        soloUltraProtect5hPct: number;
        soloUltraProtectWeeklyPct: number;
        rule: string;
      };
      poolC: {
        id: string;
        agents: string[];
        minRemainingPctExclusive: number;
        skipWhenRemainingPctLTE: number;
        autoDispatchAllowed: boolean;
        rule: string;
      };
    };
    retiredOrRejected: Array<{
      name: string;
      category: string;
      retiredDate?: string;
      reason: string;
    }>;
    antiPatterns: Array<{id: string; tier: string; rule: string}>;
    browserJumpOnlyNoHeadlessDom: string[];
  };
  routes: Record<string, EcosystemRouteEntry>;
}

export const ecosystemRouterManifest = ecosystemRouterJson as EcosystemRouterSchema;

export class GuardrailViolationError extends Error {
  readonly code: 'L2_BLACKLIST' | 'LOCKED_POOL_AUTO_DISPATCH';
  readonly offendingInput: string;

  constructor(
    code: 'L2_BLACKLIST' | 'LOCKED_POOL_AUTO_DISPATCH',
    offendingInput: string,
    message: string,
  ) {
    super(message);
    this.name = 'GuardrailViolationError';
    this.code = code;
    this.offendingInput = offendingInput;
  }
}

const BLACKLIST_PATTERNS: Array<{label: string; regex: RegExp}> = [
  {label: 'Jules', regex: /\bjules\b/i},
  {label: 'Project Mariner', regex: /\b(?:project\s+)?mariner\b/i},
  {label: 'Tabletop', regex: /\btabletop\b/i},
  {label: 'Google Edge Eloquence', regex: /\b(?:google\s+edge\s+)?eloquence\b/i},
  {label: 'Google Keep', regex: /\bgoogle\s+keep\b/i},
  {label: 'Google Vids', regex: /\bgoogle[-\s]?vids\b/i},
  {label: 'NotebookLM MCP', regex: /\bnotebooklm[-\s]?mcp\b/i},
  {label: 'DIY Firebase Panel', regex: /\bfirebase\b/i},
  {label: 'NotebookLM Real-Time Handoff', regex: /notebooklm.*handoff|handoff.*notebooklm/i},
];

const LOCKED_POOL_PATTERNS: Array<{pool: string; regex: RegExp}> = [
  {pool: 'antigravity', regex: /\bantigravity\b/i},
  {pool: 'gcpCreditsUsd', regex: /\bgcp(?:-?credits|creditsusd|\$40|\$100)\b/i},
];

export interface RouteResolutionResult {
  selectedTarget: string;
  tier: 'L0' | 'L1';
  warnings: string[];
  poolCSkipped: boolean;
}

export interface DoctorCheckItem {
  id: string;
  ok: boolean;
  optional?: boolean;
  detail: string;
}

export interface DoctorReport {
  healthy: boolean;
  checks: DoctorCheckItem[];
}

export interface LocalDoctorCheckItem {
  id: string;
  category: string;
  status: string;
  target: string;
  detail: string;
}

export interface LocalDoctorSummary {
  total: number;
  ready: number;
  dormant_installed: number;
  missing_optional: number;
}

export interface LocalEcosystemDoctorReport {
  ok: boolean;
  schemaVersion: number;
  summary: LocalDoctorSummary;
  checks: LocalDoctorCheckItem[];
}

const REQUIRED_BINS: Array<{id: string; bin: string; purpose: string; optional?: boolean}> = [
  {id: 'node', bin: 'node', purpose: 'Runtime for harness-stdio-shim and lean-fs-mcp'},
  {id: 'bd', bin: 'bd', purpose: 'Single-writer task graph CLI (bd --no-daemon)'},
  {id: 'rg', bin: 'rg', purpose: 'Fast ripgrep code search'},
  {id: 'rclone', bin: 'rclone', purpose: 'Google Drive 20TB/30TB cold archive sync'},
  {id: 'nlm', bin: 'nlm', purpose: 'Gemini Notebook static knowledge offloader CLI'},
  {id: 'colab', bin: 'colab', purpose: 'Ephemeral Google Colab GPU runner CLI'},
  {
    id: 'cloudflared',
    bin: 'cloudflared',
    purpose: 'Optional Cloudflare Named Tunnel (not required for Tailscale Funnel or localhost)',
    optional: true,
  },
];

export function parseLocalDoctorJson(raw: unknown): LocalEcosystemDoctorReport {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      throw new Error('Invalid JSON returned by ecosystem-doctor.mjs');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('ecosystem-doctor.mjs output must be a JSON object');
  }
  const record = obj as Record<string, unknown>;
  if (!Array.isArray(record.checks)) {
    throw new Error('ecosystem-doctor.mjs output is missing checks array');
  }

  const checks: LocalDoctorCheckItem[] = record.checks.map((entry, idx) => {
    const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    return {
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `check-${idx + 1}`,
      category: typeof item.category === 'string' ? item.category : 'unknown',
      status: typeof item.status === 'string' ? item.status : 'unknown',
      target: typeof item.target === 'string' ? item.target : '',
      detail: typeof item.detail === 'string' ? item.detail : '',
    };
  });

  const rawSummary =
    record.summary && typeof record.summary === 'object' && !Array.isArray(record.summary)
      ? (record.summary as Record<string, unknown>)
      : {};

  const summary: LocalDoctorSummary = {
    total: typeof rawSummary.total === 'number' ? rawSummary.total : checks.length,
    ready:
      typeof rawSummary.ready === 'number'
        ? rawSummary.ready
        : checks.filter((c) => c.status === 'ready').length,
    dormant_installed:
      typeof rawSummary.dormant_installed === 'number'
        ? rawSummary.dormant_installed
        : checks.filter((c) => c.status === 'dormant_installed').length,
    missing_optional:
      typeof rawSummary.missing_optional === 'number'
        ? rawSummary.missing_optional
        : checks.filter((c) => c.status === 'missing_optional').length,
  };

  return {
    ok: Boolean(record.ok),
    schemaVersion: typeof record.schemaVersion === 'number' ? record.schemaVersion : 1,
    summary,
    checks,
  };
}

export async function runLocalEcosystemDoctor(
  runner: CliRunner,
  scriptPath = 'local-runtime/ecosystem/ecosystem-doctor.mjs',
): Promise<LocalEcosystemDoctorReport> {
  const res = await runner.exec('node', [scriptPath, '--json']);
  const trimmed = res.stdout.trim();
  if (!trimmed) {
    throw new Error(
      `ecosystem-doctor.mjs exited with code ${res.code} and empty stdout: ${res.stderr}`,
    );
  }
  const parsed = parseLocalDoctorJson(trimmed);
  return {
    ...parsed,
    ok: parsed.ok && res.code === 0,
  };
}

export class EcosystemRouterEngine {
  private readonly manifest: EcosystemRouterSchema;

  constructor(manifest: EcosystemRouterSchema = ecosystemRouterManifest) {
    this.manifest = manifest;
  }

  getManifest(): EcosystemRouterSchema {
    return this.manifest;
  }

  /**
   * Immediately throws GuardrailViolationError if the requested tool or pattern hits the L2 blacklist.
   */
  assertNotBlacklisted(toolOrPattern: string): void {
    for (const rule of BLACKLIST_PATTERNS) {
      if (rule.regex.test(toolOrPattern)) {
        throw new GuardrailViolationError(
          'L2_BLACKLIST',
          toolOrPattern,
          `Blocked by L2 architecture guardrail: "${rule.label}" is retired or forbidden in this workbench.`,
        );
      }
    }
  }

  /**
   * Resolve a scenario route against live four-pool quota state.
   * - Hard-rejects auto-dispatch requests targeting locked Antigravity or GCP Credits pools.
   * - Enforces Pool C <= 15% circuit breaker skip.
   * - Warns when Pool B hits SOLO_ULTRA_MODE 60% (5h) / 75% (weekly) protection guards.
   */
  resolveRoute(
    scenario: string,
    poolSnapshot: HarnessTasksState['pools'],
  ): RouteResolutionResult {
    this.assertNotBlacklisted(scenario);

    // Block explicit auto-dispatch attempts onto locked pools
    for (const locked of LOCKED_POOL_PATTERNS) {
      if (locked.regex.test(scenario)) {
        throw new GuardrailViolationError(
          'LOCKED_POOL_AUTO_DISPATCH',
          scenario,
          `Auto-dispatch to locked pool "${locked.pool}" is strictly prohibited.`,
        );
      }
    }

    const entry = this.manifest.routes[scenario];
    if (!entry) {
      throw new Error(`Unknown ecosystem routing scenario: "${scenario}"`);
    }

    const warnings: string[] = [];
    const poolCSkipped = poolSnapshot.cliPoolC.remainingMonthlyPct <= poolSnapshot.cliPoolC.minGatePct;
    const tier: 'L0' | 'L1' = entry.tier === 'L1' || entry.automationMode.includes('outbound') || entry.automationMode.includes('offload') || entry.automationMode.includes('sentinel') || entry.automationMode.includes('sync')
      ? 'L1'
      : 'L0';

    if (scenario === 'code-new-module') {
      const poolAAvailable = !poolSnapshot.buildPoolA.newAppLimitHit && poolSnapshot.buildPoolA.rpdRemainingPct > 5;
      const poolBAvailable =
        poolSnapshot.webUltraPoolB.remaining5hPct > poolSnapshot.webUltraPoolB.soloProtect5h &&
        poolSnapshot.webUltraPoolB.remainingWeeklyPct > poolSnapshot.webUltraPoolB.soloProtectWeekly;

      if (poolSnapshot.buildPoolA.newAppLimitHit) {
        warnings.push('Pool A hit NEW_APP_LIMIT (distinct from true RPD exhaustion); routing to fallback pool.');
      }
      if (!poolBAvailable) {
        warnings.push(
          `Pool B protected by SOLO_ULTRA_MODE guard (5h=${poolSnapshot.webUltraPoolB.remaining5hPct}% <= ${poolSnapshot.webUltraPoolB.soloProtect5h}% or weekly=${poolSnapshot.webUltraPoolB.remainingWeeklyPct}% <= ${poolSnapshot.webUltraPoolB.soloProtectWeekly}%).`,
        );
      }
      if (poolCSkipped) {
        warnings.push(
          `Pool C skipped: remaining monthly quota (${poolSnapshot.cliPoolC.remainingMonthlyPct}%) <= ${poolSnapshot.cliPoolC.minGatePct}% circuit breaker.`,
        );
      }

      if (poolAAvailable) {
        return {selectedTarget: 'ai-studio-build (Pool A)', tier: 'L0', warnings, poolCSkipped};
      }
      if (poolBAvailable) {
        return {selectedTarget: 'gemini-web-ultra (Pool B)', tier: 'L0', warnings, poolCSkipped};
      }
      if (!poolCSkipped) {
        return {
          selectedTarget: `third-party-cli (Pool C: ${poolSnapshot.cliPoolC.agents.join('/')})`,
          tier: 'L0',
          warnings,
          poolCSkipped,
        };
      }
      return {
        selectedTarget: 'MANUAL_HOLD (all auto-dispatch pools exhausted or protected; Antigravity & GCP Credits remain LOCKED)',
        tier: 'L0',
        warnings,
        poolCSkipped,
      };
    }

    if (poolCSkipped) {
      warnings.push(
        `Pool C circuit breaker active (${poolSnapshot.cliPoolC.remainingMonthlyPct}% <= ${poolSnapshot.cliPoolC.minGatePct}%).`,
      );
    }

    return {
      selectedTarget: entry.primary,
      tier,
      warnings,
      poolCSkipped,
    };
  }

  doctor(installedBins: string[]): DoctorReport {
    const normalizedSet = new Set(
      installedBins.map((b) => b.trim().toLowerCase().replace(/\.exe$/, '')),
    );
    const checks: DoctorCheckItem[] = REQUIRED_BINS.map((req) => {
      const ok = normalizedSet.has(req.bin);
      const detail = ok
        ? `Available: ${req.purpose}`
        : req.optional
          ? `Optional binary "${req.bin}" not installed (${req.purpose})`
          : `Missing binary "${req.bin}" (${req.purpose})`;
      return {
        id: req.id,
        ok,
        ...(req.optional ? {optional: true} : {}),
        detail,
      };
    });
    return {
      healthy: checks.every((c) => c.ok || c.optional === true),
      checks,
    };
  }
}
