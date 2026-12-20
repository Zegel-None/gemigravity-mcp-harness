import type {TokenLedgerRecord, ToolTelemetryRecord} from '@harness/shared-contracts';
import {computeCreu} from './creu.ts';
import {truncateSingleLine} from './normalize.ts';
import {formatAbMarkdownReport} from './reporter.ts';

export interface GroupMetrics {
  turnCount: number;
  taskCount: number;
  totalCreu: number;
  avgCreuPerTask: number;
  totalCachedInputTokens: number;
  totalUncachedInputTokens: number;
  totalOutputTokens: number;
  cacheHitRatio: number;
  totalUsagePctDelta: number;
  usagePctPerTask: number;
  hotReuseRate: number;
}

export interface DedupStats {
  rdTotalCalls: number;
  rdDeduplicatedCalls: number;
  rdDedupRate: number;
  researchTotalCalls: number;
  researchDeduplicatedCalls: number;
  researchDedupRate: number;
  topErrors: string[];
}

export interface AbBenchmarkResult {
  groupA: GroupMetrics;
  groupB: GroupMetrics;
  creuReductionPct: number;
  usageDeltaReductionPct: number;
  dedupStats: DedupStats;
  markdownReport: string;
}

function aggregateGroup(records: readonly TokenLedgerRecord[]): GroupMetrics {
  if (records.length === 0) {
    return {
      turnCount: 0,
      taskCount: 0,
      totalCreu: 0,
      avgCreuPerTask: 0,
      totalCachedInputTokens: 0,
      totalUncachedInputTokens: 0,
      totalOutputTokens: 0,
      cacheHitRatio: 0,
      totalUsagePctDelta: 0,
      usagePctPerTask: 0,
      hotReuseRate: 0,
    };
  }

  const taskIds = new Set<string>();
  let totalCreu = 0;
  let totalCached = 0;
  let totalUncached = 0;
  let totalOutput = 0;
  let totalUsagePctDelta = 0;
  let hotReuseTurns = 0;

  for (const rec of records) {
    taskIds.add(rec.taskId);
    totalCreu += computeCreu(rec);
    totalCached += rec.cachedInputTokens;
    totalUncached += rec.uncachedInputTokens;
    totalOutput += rec.outputTokens;
    totalUsagePctDelta += rec.usagePctDelta ?? 0;
    if (rec.routeAction === 'REUSE_HOT') {
      hotReuseTurns += 1;
    }
  }

  const taskCount = Math.max(taskIds.size, 1);
  const totalInput = totalCached + totalUncached;

  return {
    turnCount: records.length,
    taskCount: taskIds.size,
    totalCreu,
    avgCreuPerTask: Number((totalCreu / taskCount).toFixed(2)),
    totalCachedInputTokens: totalCached,
    totalUncachedInputTokens: totalUncached,
    totalOutputTokens: totalOutput,
    cacheHitRatio: totalInput > 0 ? Number((totalCached / totalInput).toFixed(4)) : 0,
    totalUsagePctDelta: Number(totalUsagePctDelta.toFixed(4)),
    usagePctPerTask: Number((totalUsagePctDelta / taskCount).toFixed(4)),
    hotReuseRate: Number((hotReuseTurns / records.length).toFixed(4)),
  };
}

function aggregateTelemetry(telemetry: readonly ToolTelemetryRecord[], topN = 5): DedupStats {
  let rdTotalCalls = 0;
  let rdDeduplicatedCalls = 0;
  let researchTotalCalls = 0;
  let researchDeduplicatedCalls = 0;
  const errorCounts = new Map<string, number>();

  for (const rec of telemetry) {
    if (rec.workloadType === 'rd') {
      rdTotalCalls += 1;
      if (rec.deduplicated) {
        rdDeduplicatedCalls += 1;
      }
    } else if (rec.workloadType === 'research') {
      researchTotalCalls += 1;
      if (rec.deduplicated) {
        researchDeduplicatedCalls += 1;
      }
    }

    const preview = rec.errorPreview ? truncateSingleLine(rec.errorPreview, 160) : '';
    if (preview) {
      errorCounts.set(preview, (errorCounts.get(preview) ?? 0) + 1);
    }
  }

  const topErrors = [...errorCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, topN)
    .map(([msg]) => msg);

  return {
    rdTotalCalls,
    rdDeduplicatedCalls,
    rdDedupRate: rdTotalCalls > 0 ? Number((rdDeduplicatedCalls / rdTotalCalls).toFixed(4)) : 0,
    researchTotalCalls,
    researchDeduplicatedCalls,
    researchDedupRate:
      researchTotalCalls > 0 ? Number((researchDeduplicatedCalls / researchTotalCalls).toFixed(4)) : 0,
    topErrors,
  };
}

export function evaluateAbBenchmark(
  ledgers: readonly TokenLedgerRecord[],
  telemetry: readonly ToolTelemetryRecord[],
): AbBenchmarkResult {
  const groupARecords = ledgers.filter((r) => r.experimentGroup === 'A_baseline');
  const groupBRecords = ledgers.filter((r) => r.experimentGroup === 'B_harness');

  const groupA = aggregateGroup(groupARecords);
  const groupB = aggregateGroup(groupBRecords);

  const creuReductionPct =
    groupA.avgCreuPerTask > 0
      ? Number((((groupA.avgCreuPerTask - groupB.avgCreuPerTask) / groupA.avgCreuPerTask) * 100).toFixed(2))
      : 0;

  const usageDeltaReductionPct =
    groupA.usagePctPerTask > 0
      ? Number(
          (((groupA.usagePctPerTask - groupB.usagePctPerTask) / groupA.usagePctPerTask) * 100).toFixed(2),
        )
      : 0;

  const dedupStats = aggregateTelemetry(telemetry);
  const markdownReport = formatAbMarkdownReport({
    groupA,
    groupB,
    creuReductionPct,
    usageDeltaReductionPct,
    dedupStats,
  });

  return {
    groupA,
    groupB,
    creuReductionPct,
    usageDeltaReductionPct,
    dedupStats,
    markdownReport,
  };
}
