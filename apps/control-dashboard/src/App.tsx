import {useCallback, useEffect, useMemo, useState} from 'react';
import {Download, RefreshCw} from 'lucide-react';
import {
  createInitialHarnessTasksState,
  type HarnessTasksState,
  type TokenLedgerRecord,
  type ToolTelemetryRecord,
} from '@harness/shared-contracts';
import {evaluateAbBenchmark} from '@harness/ab-benchmark';
import {DUAL_SLOT_PORTS} from '@harness/setup-cli';
import {PoolWatermarksPanel} from './components/PoolWatermarksPanel.tsx';
import {HotReuseSimulator} from './components/HotReuseSimulator.tsx';
import {AbTelemetryView} from './components/AbTelemetryView.tsx';
import {GoogleEcosystem13Grid} from './components/GoogleEcosystem13Grid.tsx';
import {
  buildHarnessBundleJson,
  buildHealthCatalog,
} from './domain/health-catalog.ts';
import type {LocalRuntimeSnapshot} from './domain/local-snapshot.ts';
import {
  MODEL_PRESETS,
  simulateTurnEconomics,
  type SimulatorInput,
} from './domain/ttl-simulator.ts';

const SAMPLE_LEDGERS: TokenLedgerRecord[] = [
  {
    ts: '2026-12-20T08:00:00Z',
    experimentGroup: 'A_baseline',
    taskId: 'bd-101',
    poolId: 'ai-studio-build',
    model: 'gemini-4-neon',
    routeAction: 'ROTATE',
    idleSecBeforeTurn: 310,
    cachedInputTokens: 2_400,
    uncachedInputTokens: 18_500,
    outputTokens: 1_100,
    usagePctDelta: 4.8,
  },
  {
    ts: '2026-12-20T08:15:00Z',
    experimentGroup: 'A_baseline',
    taskId: 'bd-102',
    poolId: 'gemini-web-ultra',
    model: 'gemini-4-neon',
    routeAction: 'ROTATE',
    idleSecBeforeTurn: 345,
    cachedInputTokens: 1_800,
    uncachedInputTokens: 16_200,
    outputTokens: 1_050,
    usagePctDelta: 4.4,
  },
  {
    ts: '2026-12-20T09:00:00Z',
    experimentGroup: 'B_harness',
    taskId: 'bd-101',
    poolId: 'ai-studio-build',
    model: 'gemini-4-neon',
    routeAction: 'REUSE_HOT',
    idleSecBeforeTurn: 72,
    cachedInputTokens: 19_200,
    uncachedInputTokens: 1_600,
    outputTokens: 780,
    usagePctDelta: 1.5,
  },
  {
    ts: '2026-12-20T09:08:00Z',
    experimentGroup: 'B_harness',
    taskId: 'bd-102',
    poolId: 'ai-studio-build',
    model: 'gemini-4-neon',
    routeAction: 'REUSE_HOT',
    idleSecBeforeTurn: 94,
    cachedInputTokens: 17_400,
    uncachedInputTokens: 1_450,
    outputTokens: 720,
    usagePctDelta: 1.3,
  },
];

const SAMPLE_TELEMETRY: ToolTelemetryRecord[] = [
  {
    ts: '2026-12-20T09:00:02Z',
    sessionId: 'sess-b1',
    tabId: 'slot-1',
    toolName: 'ctx_search',
    workloadType: 'rd',
    durationMs: 14,
    deduplicated: true,
    ok: true,
  },
  {
    ts: '2026-12-20T09:00:04Z',
    sessionId: 'sess-b1',
    tabId: 'slot-1',
    toolName: 'edit_file',
    workloadType: 'rd',
    durationMs: 26,
    deduplicated: false,
    ok: true,
  },
  {
    ts: '2026-12-20T09:00:06Z',
    sessionId: 'sess-b1',
    tabId: 'slot-1',
    toolName: 'ctx_execute',
    workloadType: 'rd',
    durationMs: 42,
    deduplicated: true,
    ok: false,
    errorPreview: 'vitest: assertion failed in oauth cidr check',
  },
  {
    ts: '2026-12-20T09:00:09Z',
    sessionId: 'sess-b1',
    tabId: 'slot-2',
    toolName: 'write_file',
    workloadType: 'research',
    durationMs: 9,
    deduplicated: true,
    ok: true,
  },
  {
    ts: '2026-12-20T09:00:11Z',
    sessionId: 'sess-b1',
    tabId: 'slot-2',
    toolName: 'ctx_search',
    workloadType: 'research',
    durationMs: 16,
    deduplicated: false,
    ok: true,
  },
];

const INITIAL_SIMULATOR: SimulatorInput = {
  modelPreset: 'neon',
  tier1StaticPrefixTokens: MODEL_PRESETS.neon.tier1StaticPrefixTokens,
  tier2RollingHistoryTokens: MODEL_PRESETS.neon.tier2RollingHistoryTokens,
  tier3CurrentDeltaTokens: MODEL_PRESETS.neon.tier3CurrentDeltaTokens,
  expectedOutputTokens: MODEL_PRESETS.neon.expectedOutputTokens,
  idleSeconds: 120,
  pricingEra: 'pre_2027_01_12',
  expectedTurns: 4,
};

export function ControlDashboardApp() {
  const [ssotState, setSsotState] = useState<HarnessTasksState>(() =>
    createInitialHarnessTasksState('2026-12-20T00:00:00Z'),
  );
  const [simulatorInput, setSimulatorInput] = useState<SimulatorInput>(INITIAL_SIMULATOR);
  const [ledgers, setLedgers] = useState<TokenLedgerRecord[]>(SAMPLE_LEDGERS);
  const [telemetry, setTelemetry] = useState<ToolTelemetryRecord[]>(SAMPLE_TELEMETRY);
  const [lastExportUtc, setLastExportUtc] = useState<string | null>(null);
  const [liveSnapshot, setLiveSnapshot] = useState<LocalRuntimeSnapshot | null>(null);
  const [syncingLocal, setSyncingLocal] = useState(false);

  const syncLocalSnapshot = useCallback(async () => {
    setSyncingLocal(true);
    try {
      const res = await fetch('/api/local-snapshot', {cache: 'no-store'});
      if (!res.ok) {
        setLiveSnapshot(null);
        return;
      }
      const snapshot = (await res.json()) as LocalRuntimeSnapshot;
      if (snapshot && snapshot.hasLiveData) {
        setLiveSnapshot(snapshot);
        if (Array.isArray(snapshot.ledgers) && snapshot.ledgers.length > 0) {
          setLedgers(snapshot.ledgers);
        }
        if (Array.isArray(snapshot.telemetry) && snapshot.telemetry.length > 0) {
          setTelemetry(snapshot.telemetry);
        }
      } else {
        setLiveSnapshot(null);
      }
    } catch {
      setLiveSnapshot(null);
    } finally {
      setSyncingLocal(false);
    }
  }, []);

  useEffect(() => {
    void syncLocalSnapshot();
  }, [syncLocalSnapshot]);

  const simulatorResult = useMemo(
    () => simulateTurnEconomics(simulatorInput),
    [simulatorInput],
  );
  const benchmark = useMemo(
    () => evaluateAbBenchmark(ledgers, telemetry),
    [ledgers, telemetry],
  );
  const healthItems = useMemo(
    () =>
      buildHealthCatalog(
        ssotState.pools,
        liveSnapshot
          ? {gateway17881Ok: liveSnapshot.gateway17881Ok, doctor: liveSnapshot.doctor}
          : undefined,
      ),
    [ssotState.pools, liveSnapshot],
  );

  function handleExportBundle() {
    const bundle = buildHarnessBundleJson(
      ssotState,
      simulatorInput,
      simulatorResult,
      benchmark,
    );
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'harness-bundle.json';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setLastExportUtc(`${new Date().toISOString().slice(11, 19)} UTC`);
  }

  function handleImportJsonl(
    nextLedgers: TokenLedgerRecord[],
    nextTelemetry: ToolTelemetryRecord[],
  ) {
    if (nextLedgers.length > 0) {
      setLedgers((prev) => [...prev, ...nextLedgers]);
    }
    if (nextTelemetry.length > 0) {
      setTelemetry((prev) => [...prev, ...nextTelemetry]);
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-8 px-6 py-3.5 border-b border-slate-800/90 bg-slate-950/95 backdrop-blur-sm">
        <a
          href="#pools"
          className="text-base font-semibold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
        >
          Harness Google Workbench
        </a>

        <nav aria-label="Dashboard sections" className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
          <a href="#pools" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
            Quota Pools
          </a>
          <a href="#simulator" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
            270s TTL Curve
          </a>
          <a href="#telemetry" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
            A/B Telemetry
          </a>
          <a href="#ecosystem" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
            Ecosystem 13
          </a>
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <span
            data-testid="datasource-indicator"
            className={`hidden sm:inline-flex items-center gap-1.5 text-xs font-mono whitespace-nowrap shrink-0 ${
              liveSnapshot?.hasLiveData ? 'text-emerald-400' : 'text-slate-400'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                liveSnapshot?.hasLiveData ? 'bg-emerald-400' : 'bg-slate-500'
              }`}
              aria-hidden="true"
            />
            <span>{liveSnapshot?.hasLiveData ? 'Live Local Runtime' : 'Sample Fallback'}</span>
          </span>

          <button
            type="button"
            onClick={() => void syncLocalSnapshot()}
            disabled={syncingLocal}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800 border border-slate-700 rounded-lg hover:bg-slate-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${syncingLocal ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Sync Live Local</span>
          </button>

          <button
            type="button"
            onClick={handleExportBundle}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-sky-400 rounded-lg hover:bg-sky-300 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Export Bundle</span>
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1320px] mx-auto px-6 py-8 space-y-12">
        {/* Compact Executive Hero Strip */}
        <section className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6 pb-8 border-b border-slate-800/80">
          <div className="space-y-2 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>Google AI Ultra Control Plane</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                Slots :{DUAL_SLOT_PORTS.slot1} / :{DUAL_SLOT_PORTS.slot2}
                {liveSnapshot ? (liveSnapshot.gateway17881Ok ? ' (17881 OK)' : ' (17881 offline)') : ''}
              </span>
              <span aria-hidden="true">·</span>
              <span>L0 SSOT + L1 0-Token Outbound</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50 text-balance">
              Multi-Pool Quota Defense &amp; 270s Cache Economics Console
            </h1>
          </div>

          <dl className="grid grid-cols-3 gap-6 sm:gap-8">
            <div>
              <dt className="text-xs text-slate-400">Active Route</dt>
              <dd className="mt-1 text-lg font-mono font-semibold text-sky-300">
                {simulatorResult.recommendation}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">A/B CREU Delta</dt>
              <dd className="mt-1 text-lg font-mono tabular-nums font-semibold text-emerald-400">
                -{benchmark.creuReductionPct.toFixed(1)}%
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">Health Inventory</dt>
              <dd className="mt-1 text-lg font-mono tabular-nums font-semibold text-slate-100">
                {healthItems.length} / 13
              </dd>
            </div>
          </dl>
        </section>

        <div id="pools" className="scroll-mt-20">
          <PoolWatermarksPanel
            pools={ssotState.pools}
            onUpdatePools={(nextPools) =>
              setSsotState((prev) => ({
                ...prev,
                updatedAtUtc: new Date().toISOString(),
                pools: nextPools,
              }))
            }
          />
        </div>

        <div id="simulator" className="scroll-mt-20">
          <HotReuseSimulator value={simulatorInput} onChange={setSimulatorInput} />
        </div>

        <div id="telemetry" className="scroll-mt-20">
          <AbTelemetryView
            benchmark={benchmark}
            onImportJsonl={handleImportJsonl}
            onResetSample={() => {
              setLedgers(SAMPLE_LEDGERS);
              setTelemetry(SAMPLE_TELEMETRY);
            }}
          />
        </div>

        <div id="ecosystem" className="scroll-mt-20">
          <GoogleEcosystem13Grid
            items={healthItems}
            onExportBundle={handleExportBundle}
            lastBundleExportUtc={lastExportUtc}
          />
        </div>
      </main>

      <footer className="border-t border-slate-800/80 px-6 py-4 text-xs text-slate-500">
        <div className="max-w-[1320px] mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <span>Harness Google Workbench · Pure TypeScript / React 19 / Vite</span>
          <span className="font-mono tabular-nums">
            M1–M6 Monorepo Control Plane · L2 Blacklist Guardrails Active
          </span>
        </div>
      </footer>
    </div>
  );
}

export default ControlDashboardApp;
