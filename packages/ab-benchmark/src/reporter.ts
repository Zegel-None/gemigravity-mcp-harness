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

export interface ReportPayload {
  groupA: GroupMetrics;
  groupB: GroupMetrics;
  creuReductionPct: number;
  usageDeltaReductionPct: number;
  dedupStats: DedupStats;
}

function pct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatAbMarkdownReport(payload: ReportPayload): string {
  const {groupA, groupB, creuReductionPct, usageDeltaReductionPct, dedupStats} = payload;
  const lines = [
    '# Harness A/B Benchmark Report (CREU & 5s Dedup Telemetry)',
    '',
    '| Metric | Group A (Baseline) | Group B (Harness) | Delta |',
    '| --- | ---: | ---: | ---: |',
    `| Tasks Evaluated | ${groupA.taskCount} | ${groupB.taskCount} | ${groupB.taskCount - groupA.taskCount} |`,
    `| Avg CREU / Task | ${groupA.avgCreuPerTask.toFixed(2)} | ${groupB.avgCreuPerTask.toFixed(2)} | -${creuReductionPct.toFixed(2)}% |`,
    `| Total CREU | ${groupA.totalCreu} | ${groupB.totalCreu} | ${groupB.totalCreu - groupA.totalCreu} |`,
    `| Cache Hit Ratio | ${pct(groupA.cacheHitRatio)} | ${pct(groupB.cacheHitRatio)} | ${((groupB.cacheHitRatio - groupA.cacheHitRatio) * 100).toFixed(1)} pp |`,
    `| /usage % Delta / Task | ${groupA.usagePctPerTask.toFixed(2)}% | ${groupB.usagePctPerTask.toFixed(2)}% | -${usageDeltaReductionPct.toFixed(2)}% |`,
    `| Hot Reuse Rate | ${pct(groupA.hotReuseRate)} | ${pct(groupB.hotReuseRate)} | ${((groupB.hotReuseRate - groupA.hotReuseRate) * 100).toFixed(1)} pp |`,
    '',
    '## 5s Deduplication Split (R&D vs Research)',
    '',
    `- **RD (Engineering)**: ${dedupStats.rdDeduplicatedCalls}/${dedupStats.rdTotalCalls} (${pct(dedupStats.rdDedupRate)})`,
    `- **Research**: ${dedupStats.researchDeduplicatedCalls}/${dedupStats.researchTotalCalls} (${pct(dedupStats.researchDedupRate)})`,
    '',
    '## Top Error Previews',
    ...(dedupStats.topErrors.length > 0
      ? dedupStats.topErrors.map((err, idx) => `${idx + 1}. ${err}`)
      : ['- None']),
  ];
  return lines.join('\n');
}

export function formatAbJsonReport(payload: ReportPayload): string {
  return JSON.stringify(payload, null, 2);
}
