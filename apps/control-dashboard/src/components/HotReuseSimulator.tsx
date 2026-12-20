import {useMemo} from 'react';
import {HOT_CACHE_TTL_SECONDS} from '@harness/shared-contracts';
import {
  MODEL_PRESETS,
  buildBreakEvenCurveSeries,
  simulateTurnEconomics,
  type PricingEra,
  type SimulatorInput,
  type SimulatorModelPreset,
} from '../domain/ttl-simulator.ts';

export interface HotReuseSimulatorProps {
  value: SimulatorInput;
  onChange: (next: SimulatorInput) => void;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(2)}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1)}k`;
  }
  return String(n);
}

export function HotReuseSimulator({value, onChange}: HotReuseSimulatorProps) {
  const result = useMemo(() => simulateTurnEconomics(value), [value]);
  const curve = useMemo(() => buildBreakEvenCurveSeries(value, 24), [value]);

  // SVG chart geometry
  const width = 620;
  const height = 240;
  const padLeft = 58;
  const padRight = 22;
  const padTop = 20;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxX = Math.max(curve[curve.length - 1]?.historyTokens ?? 120_000, 1);
  const maxY = Math.max(
    ...curve.map((p) => Math.max(p.reuseHotCreu, p.rotateFreshCreu)),
    result.reuseHotCreu,
    result.rotateFreshCreu,
    1000,
  ) * 1.1;

  const toX = (tokens: number) => padLeft + (Math.min(tokens, maxX) / maxX) * plotW;
  const toY = (creu: number) => padTop + plotH - (Math.min(creu, maxY) / maxY) * plotH;

  const reusePath = curve
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(p.historyTokens).toFixed(1)} ${toY(p.reuseHotCreu).toFixed(1)}`)
    .join(' ');
  const rotatePath = curve
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(p.historyTokens).toFixed(1)} ${toY(p.rotateFreshCreu).toFixed(1)}`)
    .join(' ');

  const currentX = toX(value.tier2RollingHistoryTokens);
  const currentReuseY = toY(result.reuseHotCreu);
  const breakEvenX = toX(result.breakEvenHistoryTokens);

  function selectPreset(preset: SimulatorModelPreset) {
    const defaults = MODEL_PRESETS[preset];
    onChange({
      ...value,
      modelPreset: preset,
      tier1StaticPrefixTokens: defaults.tier1StaticPrefixTokens,
      tier2RollingHistoryTokens: defaults.tier2RollingHistoryTokens,
      tier3CurrentDeltaTokens: defaults.tier3CurrentDeltaTokens,
      expectedOutputTokens: defaults.expectedOutputTokens,
    });
  }

  return (
    <section aria-labelledby="ttl-simulator-heading" className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 id="ttl-simulator-heading" className="text-lg font-semibold text-slate-100">
            02. 3-Tier Prefix &amp; 270s TTL Hot-Reuse Break-Even Simulator
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Models Tier-1 frozen prefix, Tier-2 rolling history bloat, and the 270s implicit cache cliff.
          </p>
        </div>

        {/* Pricing Era Segmented Control */}
        <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg self-start">
          {(
            [
              ['pre_2027_01_12', 'Pre 2027-01-12 (1:20:100)'],
              ['post_2027_01_12', 'Post 2027-01-12 (1:25:100)'],
            ] as Array<[PricingEra, string]>
          ).map(([era, label]) => (
            <button
              key={era}
              type="button"
              onClick={() => onChange({...value, pricingEra: era})}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                value.pricingEra === era
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Model Preset Selector */}
      <div className="flex flex-wrap items-center gap-2">
        {(Object.keys(MODEL_PRESETS) as SimulatorModelPreset[]).map((presetKey) => {
          const preset = MODEL_PRESETS[presetKey];
          const active = value.modelPreset === presetKey;
          return (
            <button
              key={presetKey}
              type="button"
              onClick={() => selectPreset(presetKey)}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-sky-400/15 border-sky-400/60 text-sky-200'
                  : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
              }`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 border border-slate-800 rounded-xl bg-slate-900/50 p-6">
        {/* Controls Column */}
        <div className="lg:col-span-5 space-y-5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="sim-idle-sec" className="text-slate-300 font-medium">
                Idle Seconds Before Turn (270s TTL Cliff)
              </label>
              <span
                className={`font-mono tabular-nums font-semibold ${
                  result.ttlExpired ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {value.idleSeconds}s {result.ttlExpired ? '· EXPIRED' : '· WARM'}
              </span>
            </div>
            <input
              id="sim-idle-sec"
              type="range"
              min={0}
              max={420}
              step={5}
              value={value.idleSeconds}
              onChange={(e) => onChange({...value, idleSeconds: Number(e.target.value)})}
              className="w-full accent-sky-400 cursor-pointer"
            />
            <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500">
              <span>0s</span>
              <span className="text-amber-400">270s TTL Cliff</span>
              <span>420s</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="sim-t2-history" className="text-slate-300 font-medium">
                Tier-2 Rolling History Tokens
              </label>
              <span className="font-mono tabular-nums text-slate-100">
                {value.tier2RollingHistoryTokens.toLocaleString()}
              </span>
            </div>
            <input
              id="sim-t2-history"
              type="range"
              min={0}
              max={400_000}
              step={2_000}
              value={value.tier2RollingHistoryTokens}
              onChange={(e) =>
                onChange({...value, tier2RollingHistoryTokens: Number(e.target.value)})
              }
              className="w-full accent-sky-400 cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="sim-t1-prefix" className="text-slate-300 font-medium">
                Tier-1 Static Frozen Prefix Tokens
              </label>
              <span className="font-mono tabular-nums text-slate-100">
                {value.tier1StaticPrefixTokens.toLocaleString()}
              </span>
            </div>
            <input
              id="sim-t1-prefix"
              type="range"
              min={4_000}
              max={64_000}
              step={1_000}
              value={value.tier1StaticPrefixTokens}
              onChange={(e) =>
                onChange({...value, tier1StaticPrefixTokens: Number(e.target.value)})
              }
              className="w-full accent-sky-400 cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="sim-turns" className="text-slate-300 font-medium">
                Expected Remaining Turns in Session
              </label>
              <span className="font-mono tabular-nums text-slate-100">
                {value.expectedTurns ?? 4} turns
              </span>
            </div>
            <input
              id="sim-turns"
              type="range"
              min={1}
              max={12}
              step={1}
              value={value.expectedTurns ?? 4}
              onChange={(e) => onChange({...value, expectedTurns: Number(e.target.value)})}
              className="w-full accent-sky-400 cursor-pointer"
            />
          </div>
        </div>

        {/* Chart & Recommendation Column */}
        <div className="lg:col-span-7 flex flex-col justify-between space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-4 border-b border-slate-800/80">
            <div>
              <div className="text-xs text-slate-400">Route Action</div>
              <div
                data-testid="sim-recommendation"
                className={`mt-1 text-base font-mono font-semibold ${
                  result.recommendation === 'REUSE_HOT' ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {result.recommendation}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-400">Reuse Hot CREU</div>
              <div className="mt-1 text-base font-mono tabular-nums font-semibold text-sky-300">
                {result.reuseHotCreu.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-400">Rotate Fresh CREU</div>
              <div className="mt-1 text-base font-mono tabular-nums font-semibold text-slate-200">
                {result.rotateFreshCreu.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-400">Break-Even Tier-2</div>
              <div className="mt-1 text-base font-mono tabular-nums font-semibold text-slate-100">
                {formatTokens(result.breakEvenHistoryTokens)}
              </div>
            </div>
          </div>

          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              role="img"
              aria-label="Break-even CREU curve comparing Reuse Hot versus Rotate Fresh across rolling history tokens"
              className="w-full h-auto min-w-[460px]"
            >
              {/* Grid lines */}
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const y = padTop + plotH * frac;
                const val = Math.round(maxY * (1 - frac));
                return (
                  <g key={frac}>
                    <line
                      x1={padLeft}
                      y1={y}
                      x2={width - padRight}
                      y2={y}
                      stroke="#1e293b"
                      strokeWidth="1"
                    />
                    <text
                      x={padLeft - 8}
                      y={y + 3}
                      textAnchor="end"
                      fill="#64748b"
                      fontSize="10"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {formatTokens(val)}
                    </text>
                  </g>
                );
              })}

              {/* Break-even vertical guide */}
              {!result.ttlExpired && result.breakEvenHistoryTokens <= maxX ? (
                <g>
                  <line
                    x1={breakEvenX}
                    y1={padTop}
                    x2={breakEvenX}
                    y2={padTop + plotH}
                    stroke="#f59e0b"
                    strokeDasharray="4 4"
                    strokeWidth="1.2"
                  />
                  <text
                    x={Math.min(breakEvenX + 4, width - 110)}
                    y={padTop + 12}
                    fill="#fbbf24"
                    fontSize="10"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    Break-Even {formatTokens(result.breakEvenHistoryTokens)}
                  </text>
                </g>
              ) : null}

              {/* Rotate Fresh baseline curve */}
              <path
                d={rotatePath}
                fill="none"
                stroke="#94a3b8"
                strokeWidth="2"
                strokeDasharray="6 4"
              />

              {/* Reuse Hot curve */}
              <path
                d={reusePath}
                fill="none"
                stroke={result.ttlExpired ? '#fb7185' : '#38bdf8'}
                strokeWidth="2.5"
              />

              {/* Current Operating Point */}
              <circle
                cx={currentX}
                cy={currentReuseY}
                r="5"
                fill={result.recommendation === 'REUSE_HOT' ? '#34d399' : '#fbbf24'}
                stroke="#020617"
                strokeWidth="2"
              />

              {/* X-axis ticks */}
              {[0, 0.5, 1].map((frac) => {
                const x = padLeft + plotW * frac;
                const tok = Math.round(maxX * frac);
                return (
                  <text
                    key={frac}
                    x={x}
                    y={height - 10}
                    textAnchor={frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle'}
                    fill="#64748b"
                    fontSize="10"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {formatTokens(tok)} hist
                  </text>
                );
              })}
            </svg>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>
              {result.ttlExpired
                ? `Idle ${value.idleSeconds}s exceeds ${HOT_CACHE_TTL_SECONDS}s TTL cliff — implicit cache cold, rotate session immediately.`
                : result.recommendation === 'REUSE_HOT'
                  ? `Warm cache saves ${result.savingsPct}% CREU vs rotating fresh (weight 1:${result.uncachedWeight}:100).`
                  : `Rolling history (${formatTokens(value.tier2RollingHistoryTokens)}) passed break-even (${formatTokens(result.breakEvenHistoryTokens)}) — compact to HANDOFF.md and rotate.`}
            </span>
            <span className="font-mono tabular-nums text-slate-500">
              Factor {result.modelCostFactor}x
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
