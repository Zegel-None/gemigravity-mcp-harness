import {isPostPricingSwitch, type TokenLedgerRecord} from '@harness/shared-contracts';

export const PRE_2027_WEIGHTS = {
  cachedInput: 1,
  uncachedInput: 20,
  output: 100,
} as const;

export const POST_2027_WEIGHTS = {
  cachedInput: 1,
  uncachedInput: 25,
  output: 100,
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
