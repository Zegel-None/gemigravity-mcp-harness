import {
  CREU_WEIGHTS_POST_2027,
  CREU_WEIGHTS_PRE_2027,
  isPostPricingSwitch,
  type TokenLedgerRecord,
} from '@harness/shared-contracts';

export const PRE_2027_WEIGHTS = {
  cachedInput: CREU_WEIGHTS_PRE_2027.cachedInput,
  uncachedInput: CREU_WEIGHTS_PRE_2027.uncachedInput,
  output: CREU_WEIGHTS_PRE_2027.output,
} as const;

export const POST_2027_WEIGHTS = {
  cachedInput: CREU_WEIGHTS_POST_2027.cachedInput,
  uncachedInput: CREU_WEIGHTS_POST_2027.uncachedInput,
  output: CREU_WEIGHTS_POST_2027.output,
} as const;

/**
 * Compute Cache-Relative Equivalent Units (CREU):
 * - Before 2027-01-12T00:00:00Z: cached * 1 + uncached * 20 + output * 100
 * - From 2027-01-12T00:00:00Z onward: cached * 1 + uncached * 25 + output * 100
 */
export function computeCreu(
  rec: Pick<TokenLedgerRecord, 'ts' | 'cachedInputTokens' | 'uncachedInputTokens' | 'outputTokens'>,
): number {
  const weights = isPostPricingSwitch(rec.ts) ? POST_2027_WEIGHTS : PRE_2027_WEIGHTS;
  return (
    rec.cachedInputTokens * weights.cachedInput +
    rec.uncachedInputTokens * weights.uncachedInput +
    rec.outputTokens * weights.output
  );
}
