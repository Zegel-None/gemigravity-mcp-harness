import {AlertTriangle, Lock, ShieldCheck} from 'lucide-react';
import type {HarnessTasksState} from '@harness/shared-contracts';

export interface PoolWatermarksPanelProps {
  pools: HarnessTasksState['pools'];
  onUpdatePools: (next: HarnessTasksState['pools']) => void;
}

function MeterBar({
  valuePct,
  thresholdPct,
  tone,
}: {
  valuePct: number;
  thresholdPct?: number;
  tone: 'emerald' | 'amber' | 'rose' | 'sky';
}) {
  const clamped = Math.max(0, Math.min(100, valuePct));
  const fillClass =
    tone === 'rose'
      ? 'bg-rose-500'
      : tone === 'amber'
        ? 'bg-amber-400'
        : tone === 'sky'
          ? 'bg-sky-400'
          : 'bg-emerald-400';

  return (
    <div className="relative h-2 w-full rounded-sm bg-slate-800 overflow-hidden">
      <div
        className={`h-full transition-all duration-150 ${fillClass}`}
        style={{width: `${clamped}%`}}
      />
      {thresholdPct !== undefined ? (
        <div
          className="absolute top-0 bottom-0 w-0.5 bg-slate-200/80"
          style={{left: `${thresholdPct}%`}}
          title={`Guard threshold ${thresholdPct}%`}
        />
      ) : null}
    </div>
  );
}

export function PoolWatermarksPanel({pools, onUpdatePools}: PoolWatermarksPanelProps) {
  const poolCTripped = pools.cliPoolC.remainingMonthlyPct <= pools.cliPoolC.minGatePct;
  const poolBProtected =
    pools.webUltraPoolB.remaining5hPct <= pools.webUltraPoolB.soloProtect5h ||
    pools.webUltraPoolB.remainingWeeklyPct <= pools.webUltraPoolB.soloProtectWeekly;

  return (
    <section aria-labelledby="pool-watermarks-heading" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h2 id="pool-watermarks-heading" className="text-lg font-semibold text-slate-100">
            01. Four-Pool Quota Defense &amp; Hard-Lock Watermarks
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Simulate live pool shifts to verify SOLO_ULTRA_MODE 60%/75% guards and Pool C ≤15% circuit breaker.
          </p>
        </div>
        <div className="text-xs font-mono tabular-nums text-slate-400">
          Locked Reserves: 2 · Auto-Dispatch Pools: 3
        </div>
      </div>

      {/* Hard-Locked Reserves Row */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="border border-rose-900/70 rounded-xl bg-slate-900/70 p-5 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-slate-100">Antigravity Primary Cockpit</h3>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-400 whitespace-nowrap shrink-0">
              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>LOCKED</span>
            </span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Human-controlled Gemini 4 Carbon / Neon rate pool. Hard-blocked in EcosystemRouterEngine from unattended background dispatch.
          </p>
          <div className="pt-1 text-xs font-mono tabular-nums text-rose-300/90">
            autoDispatchAllowed: false · GuardrailViolationError enforced
          </div>
        </div>

        <div className="border border-rose-900/70 rounded-xl bg-slate-900/70 p-5 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-slate-100">
              GCP Developer Credits (${pools.gcpCreditsUsd.monthlyCap}/mo)
            </h3>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-400 whitespace-nowrap shrink-0">
              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>LOCKED</span>
            </span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Monthly reserve (${pools.gcpCreditsUsd.remainingUsd} remaining of ${pools.gcpCreditsUsd.monthlyCap} USD). Never consumed by automatic workers or Colab fallback.
          </p>
          <div className="pt-1 flex items-center justify-between text-xs font-mono tabular-nums text-rose-300/90">
            <span>Tier Cap: Ultra 5x $40 · Ultra 20x $100</span>
            <button
              type="button"
              onClick={() =>
                onUpdatePools({
                  ...pools,
                  gcpCreditsUsd: {
                    ...pools.gcpCreditsUsd,
                    monthlyCap: pools.gcpCreditsUsd.monthlyCap === 40 ? 100 : 40,
                    remainingUsd: pools.gcpCreditsUsd.monthlyCap === 40 ? 100 : 40,
                  },
                })
              }
              className="text-slate-300 underline decoration-slate-600 hover:text-slate-100 whitespace-nowrap shrink-0"
            >
              Switch to {pools.gcpCreditsUsd.monthlyCap === 40 ? 'Ultra 20x ($100)' : 'Ultra 5x ($40)'}
            </button>
          </div>
        </div>
      </div>

      {/* Auto-Dispatch Pools A / B / C */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Pool A */}
        <div className="border border-slate-800 rounded-xl bg-slate-900/50 p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Pool A · AI Studio Build</h3>
              <p className="text-xs text-slate-400 mt-0.5">Primary unattended coding worker</p>
            </div>
            <span
              className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                pools.buildPoolA.newAppLimitHit ? 'text-amber-300' : 'text-emerald-400'
              }`}
            >
              {pools.buildPoolA.newAppLimitHit ? 'NEW_APP_LIMIT' : 'Active'}
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="pool-a-rpd" className="text-slate-400">
                RPD Remaining
              </label>
              <span className="font-mono tabular-nums text-slate-100">
                {pools.buildPoolA.rpdRemainingPct}%
              </span>
            </div>
            <MeterBar
              valuePct={pools.buildPoolA.rpdRemainingPct}
              tone={pools.buildPoolA.rpdRemainingPct <= 15 ? 'rose' : 'emerald'}
            />
            <input
              id="pool-a-rpd"
              type="range"
              min={0}
              max={100}
              value={pools.buildPoolA.rpdRemainingPct}
              onChange={(e) =>
                onUpdatePools({
                  ...pools,
                  buildPoolA: {
                    ...pools.buildPoolA,
                    rpdRemainingPct: Number(e.target.value),
                  },
                })
              }
              className="w-full accent-sky-400 cursor-pointer"
            />
          </div>

          <div className="flex items-center justify-between pt-1 border-t border-slate-800/80 text-xs">
            <span className="text-slate-400">Separate NEW_APP_LIMIT flag</span>
            <button
              type="button"
              onClick={() =>
                onUpdatePools({
                  ...pools,
                  buildPoolA: {
                    ...pools.buildPoolA,
                    newAppLimitHit: !pools.buildPoolA.newAppLimitHit,
                  },
                })
              }
              className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium transition-colors whitespace-nowrap shrink-0"
            >
              {pools.buildPoolA.newAppLimitHit ? 'Clear Limit' : 'Simulate Limit'}
            </button>
          </div>
        </div>

        {/* Pool B */}
        <div className="border border-slate-800 rounded-xl bg-slate-900/50 p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Pool B · Gemini Web Ultra</h3>
              <p className="text-xs text-slate-400 mt-0.5">SOLO_ULTRA_MODE 60% / 75% guard</p>
            </div>
            <span
              className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                poolBProtected ? 'text-amber-300' : 'text-emerald-400'
              }`}
            >
              {poolBProtected ? 'Guard Active' : 'Available'}
            </span>
          </div>

          <div className="space-y-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="pool-b-5h" className="text-slate-400">
                  5-Hour Window (Guard 60%)
                </label>
                <span className="font-mono tabular-nums text-slate-100">
                  {pools.webUltraPoolB.remaining5hPct}%
                </span>
              </div>
              <MeterBar
                valuePct={pools.webUltraPoolB.remaining5hPct}
                thresholdPct={pools.webUltraPoolB.soloProtect5h}
                tone={pools.webUltraPoolB.remaining5hPct <= 60 ? 'amber' : 'sky'}
              />
              <input
                id="pool-b-5h"
                type="range"
                min={0}
                max={100}
                value={pools.webUltraPoolB.remaining5hPct}
                onChange={(e) =>
                  onUpdatePools({
                    ...pools,
                    webUltraPoolB: {
                      ...pools.webUltraPoolB,
                      remaining5hPct: Number(e.target.value),
                    },
                  })
                }
                className="w-full accent-sky-400 cursor-pointer"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="pool-b-weekly" className="text-slate-400">
                  Weekly Window (Guard 75%)
                </label>
                <span className="font-mono tabular-nums text-slate-100">
                  {pools.webUltraPoolB.remainingWeeklyPct}%
                </span>
              </div>
              <MeterBar
                valuePct={pools.webUltraPoolB.remainingWeeklyPct}
                thresholdPct={pools.webUltraPoolB.soloProtectWeekly}
                tone={pools.webUltraPoolB.remainingWeeklyPct <= 75 ? 'amber' : 'sky'}
              />
              <input
                id="pool-b-weekly"
                type="range"
                min={0}
                max={100}
                value={pools.webUltraPoolB.remainingWeeklyPct}
                onChange={(e) =>
                  onUpdatePools({
                    ...pools,
                    webUltraPoolB: {
                      ...pools.webUltraPoolB,
                      remainingWeeklyPct: Number(e.target.value),
                    },
                  })
                }
                className="w-full accent-sky-400 cursor-pointer"
              />
            </div>
          </div>
        </div>

        {/* Pool C */}
        <div
          className={`border rounded-xl p-5 space-y-4 ${
            poolCTripped ? 'border-rose-800/80 bg-rose-950/20' : 'border-slate-800 bg-slate-900/50'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Pool C · Third-Party CLI</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {pools.cliPoolC.agents.join(' · ')}
              </p>
            </div>
            {poolCTripped ? (
              <span
                data-testid="pool-c-circuit-breaker"
                className="inline-flex items-center gap-1 text-xs font-semibold text-rose-400 whitespace-nowrap shrink-0"
              >
                <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                <span>SKIPPED ≤15%</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 whitespace-nowrap shrink-0">
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Ready (&gt;15%)</span>
              </span>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="pool-c-monthly" className="text-slate-400">
                Monthly Remaining (Breaker 15%)
              </label>
              <span className="font-mono tabular-nums text-slate-100">
                {pools.cliPoolC.remainingMonthlyPct}%
              </span>
            </div>
            <MeterBar
              valuePct={pools.cliPoolC.remainingMonthlyPct}
              thresholdPct={pools.cliPoolC.minGatePct}
              tone={poolCTripped ? 'rose' : 'emerald'}
            />
            <input
              id="pool-c-monthly"
              type="range"
              min={0}
              max={100}
              value={pools.cliPoolC.remainingMonthlyPct}
              onChange={(e) =>
                onUpdatePools({
                  ...pools,
                  cliPoolC: {
                    ...pools.cliPoolC,
                    remainingMonthlyPct: Number(e.target.value),
                  },
                })
              }
              className="w-full accent-sky-400 cursor-pointer"
            />
          </div>

          <p className="text-xs text-slate-400 pt-1 border-t border-slate-800/80">
            {poolCTripped
              ? 'Circuit breaker tripped: Pool C is automatically skipped to preserve reserve margin.'
              : 'Available for overflow or heterogeneous blind code review when Pools A/B are busy.'}
          </p>
        </div>
      </div>
    </section>
  );
}
