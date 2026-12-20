export {computeCreu, PRE_2027_WEIGHTS, POST_2027_WEIGHTS} from './creu.ts';
export {
  evaluateAbBenchmark,
  type GroupMetrics,
  type DedupStats,
  type AbBenchmarkResult,
} from './evaluator.ts';
export {formatAbMarkdownReport, formatAbJsonReport, type ReportPayload} from './reporter.ts';
export {
  truncateSingleLine,
  normalizeTokenLedgerRow,
  normalizeToolTelemetryRow,
  parseMixedJsonl,
  type NormalizeTokenLedgerOptions,
  type MixedJsonlParseResult,
} from './normalize.ts';

export const MODULE_M4_ID = '@harness/ab-benchmark' as const;
