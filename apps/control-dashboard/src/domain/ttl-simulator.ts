import {
  CREU_WEIGHTS_POST_2027,
  CREU_WEIGHTS_PRE_2027,
  HOT_CACHE_TTL_SECONDS,
} from '@harness/shared-contracts';

export type SimulatorModelPreset = 'carbon' | 'neon' | 'helium' | 'web-ultra';
export type PricingEra = 'pre_2027_01_12' | 'post_2027_01_12';

export interface SimulatorInput {
  modelPreset: SimulatorModelPreset;
  tier1StaticPrefixTokens: number;
  tier2RollingHistoryTokens: number;
  tier3CurrentDeltaTokens: number;
  expectedOutputTokens: number;
  idleSeconds: number;
  pricingEra: PricingEra;
  expectedTurns?: number;
}

export interface TurnEconomicsResult {
  reuseHotCreu: number;
  rotateFreshCreu: number;
  ttlExpired: boolean;
  breakEvenHistoryTokens: number;
  recommendation: 'REUSE_HOT' | 'ROTATE';
  uncachedWeight: 20 | 25;
  modelCostFactor: number;
  savingsPct: number;
}

export interface SimulatorPresetDefaults {
  label: string;
  costFactor: number;
  tier1StaticPrefixTokens: number;
  tier2RollingHistoryTokens: number;
  tier3CurrentDeltaTokens: number;
  expectedOutputTokens: number;
  description: string;
}

export const MODEL_PRESETS: Record<SimulatorModelPreset, SimulatorPresetDefaults> = {
  carbon: {
    label: 'Gemini 4 Carbon',
    costFactor: 1.35,
    tier1StaticPrefixTokens: 28_000,
    tier2RollingHistoryTokens: 85_000,
    tier3CurrentDeltaTokens: 2_400,
    expectedOutputTokens: 1_200,
    description: 'Deep reasoning cockpit (Antigravity manual primary)',
  },
  neon: {
    label: 'Gemini 4 Neon',
    costFactor: 1.0,
    tier1StaticPrefixTokens: 22_000,
    tier2RollingHistoryTokens: 60_000,
    tier3CurrentDeltaTokens: 1_800,
    expectedOutputTokens: 900,
    description: 'Balanced autonomous coding workhorse (Pool A)',
  },
  helium: {
    label: 'Gemini 4 Helium',
    costFactor: 0.45,
    tier1StaticPrefixTokens: 14_000,
    tier2RollingHistoryTokens: 32_000,
    tier3CurrentDeltaTokens: 1_200,
    expectedOutputTokens: 600,
    description: 'High-throughput downgrade tier for routine patches',
  },
  'web-ultra': {
    label: 'Gemini Web Ultra',
    costFactor: 1.1,
    tier1StaticPrefixTokens: 24_000,
    tier2RollingHistoryTokens: 70_000,
    tier3CurrentDeltaTokens: 2_000,
    expectedOutputTokens: 1_000,
    description: 'Secondary Pool B with 60% (5h) / 75% (weekly) guardrails',
  },
};

/**
 * Pure 3-Tier Prefix + 270s Implicit Cache TTL Hot-Reuse Break-Even Simulator.
 *
 * Economics:
 * - Uncached weight W_u = 20 (pre_2027_01_12) or 25 (post_2027_01_12), cached = 1, output = 100.
 * - Amortizing a fresh session's cold prefill of Tier 1 across `turns` turns gives
 *   `breakEvenHistoryTokens = floor((T1 * (W_u - 1)) / turns)`.
 * - If `idleSeconds > 270`, implicit cache has expired -> full cold recompute -> strictly `ROTATE`.
 * - If `tier2RollingHistoryTokens > breakEvenHistoryTokens`, carrying rolling history exceeds
 *   fresh rotation cost -> strictly `ROTATE`.
 */
export function simulateTurnEconomics(input: SimulatorInput): TurnEconomicsResult {
  const weights =
    input.pricingEra === 'post_2027_01_12' ? CREU_WEIGHTS_POST_2027 : CREU_WEIGHTS_PRE_2027;
  const uncachedWeight = weights.uncachedInput as 20 | 25;
  const cachedWeight = weights.cachedInput;
  const outputWeight = weights.output;
  const modelCostFactor = MODEL_PRESETS[input.modelPreset].costFactor;
  const turns = Math.max(1, Math.round(input.expectedTurns ?? 4));
  const ttlExpired = input.idleSeconds > HOT_CACHE_TTL_SECONDS;

  const t1 = Math.max(0, input.tier1StaticPrefixTokens);
  const t2 = Math.max(0, input.tier2RollingHistoryTokens);
  const t3 = Math.max(0, input.tier3CurrentDeltaTokens);
  const out = Math.max(0, input.expectedOutputTokens);

  const breakEvenHistoryTokens = Math.floor((t1 * (uncachedWeight - cachedWeight)) / turns);

  // Per-turn amortized cost of rotating to a fresh session (Tier 1 cold once, warm for remaining turns, Tier 2 reset to 0)
  const rawRotateFresh =
    (t1 * uncachedWeight + (turns - 1) * t1 * cachedWeight) / turns + t3 * uncachedWeight + out * outputWeight;

  // Per-turn cost of continuing the existing session:
  // - Warm (<=270s): T1 + T2 hit cache (weight 1), T3 uncached
  // - Expired (>270s): T1 + T2 + T3 all miss cache and pay full uncached weight
  const rawReuseHot = ttlExpired
    ? (t1 + t2 + t3) * uncachedWeight + out * outputWeight
    : (t1 + t2) * cachedWeight + t3 * uncachedWeight + out * outputWeight;

  const reuseHotCreu = Math.round(rawReuseHot * modelCostFactor);
  const rotateFreshCreu = Math.round(rawRotateFresh * modelCostFactor);

  const recommendation: 'REUSE_HOT' | 'ROTATE' =
    ttlExpired || t2 > breakEvenHistoryTokens ? 'ROTATE' : 'REUSE_HOT';

  const baseline = Math.max(reuseHotCreu, rotateFreshCreu, 1);
  const savingsPct = Number(((Math.abs(rotateFreshCreu - reuseHotCreu) / baseline) * 100).toFixed(1));

  return {
    reuseHotCreu,
    rotateFreshCreu,
    ttlExpired,
    breakEvenHistoryTokens,
    recommendation,
    uncachedWeight,
    modelCostFactor,
    savingsPct,
  };
}

export interface CurveSamplePoint {
  historyTokens: number;
  reuseHotCreu: number;
  rotateFreshCreu: number;
}

export function buildBreakEvenCurveSeries(
  input: SimulatorInput,
  steps = 20,
): CurveSamplePoint[] {
  const baseline = simulateTurnEconomics(input);
  const maxX = Math.max(
    baseline.breakEvenHistoryTokens * 1.8,
    input.tier2RollingHistoryTokens * 1.25,
    120_000,
  );
  const points: CurveSamplePoint[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const historyTokens = Math.round((maxX * i) / steps);
    const res = simulateTurnEconomics({
      ...input,
      tier2RollingHistoryTokens: historyTokens,
    });
    points.push({
      historyTokens,
      reuseHotCreu: res.reuseHotCreu,
      rotateFreshCreu: res.rotateFreshCreu,
    });
  }
  return points;
}
