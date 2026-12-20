import {useState} from 'react';
import type {TokenLedgerRecord, ToolTelemetryRecord} from '@harness/shared-contracts';
import {parseMixedJsonl, type AbBenchmarkResult} from '@harness/ab-benchmark';

export interface AbTelemetryViewProps {
  benchmark: AbBenchmarkResult;
  onImportJsonl: (ledgers: TokenLedgerRecord[], telemetry: ToolTelemetryRecord[]) => void;
  onResetSample: () => void;
}

export function parseMixedJsonlInput(rawText: string): {
  ledgers: TokenLedgerRecord[];
  telemetry: ToolTelemetryRecord[];
  skippedLines: number;
  parseError: string | null;
} {
  return parseMixedJsonl(rawText);
}

export function AbTelemetryView({
  benchmark,
  onImportJsonl,
  onResetSample,
}: AbTelemetryViewProps) {
  const [jsonlInput, setJsonlInput] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  const maxCreu = Math.max(benchmark.groupA.avgCreuPerTask, benchmark.groupB.avgCreuPerTask, 1);
  const barAPct = Math.round((benchmark.groupA.avgCreuPerTask / maxCreu) * 100);
  const barBPct = Math.round((benchmark.groupB.avgCreuPerTask / maxCreu) * 100);

  function handleApplyJsonl() {
    const parsed = parseMixedJsonlInput(jsonlInput);
    if (parsed.parseError) {
      setImportError(parsed.parseError);
      setImportNotice(null);
      return;
    }
    setImportError(null);
    onImportJsonl(parsed.ledgers, parsed.telemetry);
    setImportNotice(
      `Imported ${parsed.ledgers.length} ledger rows and ${parsed.telemetry.length} telemetry rows.`,
    );
  }

  return (
    <section aria-labelledby="ab-telemetry-heading" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h2 id="ab-telemetry-heading" className="text-lg font-semibold text-slate-100">
            03. Anti-Self-Deception A/B Benchmark &amp; 5s Dedup Telemetry
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Compares Group A (Baseline) vs Group B (Harness) CREU per task and separates R&amp;D vs Research dedup rates.
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-emerald-400 font-semibold">
          CREU Reduction: -{benchmark.creuReductionPct.toFixed(1)}%
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: CREU & Dedup Metrics */}
        <div className="lg:col-span-7 border border-slate-800 rounded-xl bg-slate-900/50 p-6 space-y-6">
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Average CREU per Task</span>
              <span className="font-mono tabular-nums">
                /usage delta: {benchmark.groupA.usagePctPerTask.toFixed(2)}% →{' '}
                {benchmark.groupB.usagePctPerTask.toFixed(2)}%
              </span>
            </div>

            <div className="space-y-2.5">
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-300">Group A · Baseline</span>
                  <span className="font-mono tabular-nums text-slate-200">
                    {benchmark.groupA.avgCreuPerTask.toLocaleString()} CREU
                  </span>
                </div>
                <div className="h-3 w-full rounded-sm bg-slate-800 overflow-hidden">
                  <div className="h-full bg-slate-400 transition-all" style={{width: `${barAPct}%`}} />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-sky-300 font-medium">Group B · Harness</span>
                  <span className="font-mono tabular-nums text-sky-300 font-semibold">
                    {benchmark.groupB.avgCreuPerTask.toLocaleString()} CREU
                  </span>
                </div>
                <div className="h-3 w-full rounded-sm bg-slate-800 overflow-hidden">
                  <div className="h-full bg-sky-400 transition-all" style={{width: `${barBPct}%`}} />
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-slate-800/80">
            <div className="space-y-1">
              <div className="text-xs text-slate-400">R&amp;D 5s Dedup Hit Rate</div>
              <div className="text-xl font-mono tabular-nums font-semibold text-slate-100">
                {(benchmark.dedupStats.rdDedupRate * 100).toFixed(1)}%
              </div>
              <div className="text-xs font-mono tabular-nums text-slate-500">
                {benchmark.dedupStats.rdDeduplicatedCalls} / {benchmark.dedupStats.rdTotalCalls} tool calls
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-xs text-slate-400">Research 5s Dedup Hit Rate</div>
              <div className="text-xl font-mono tabular-nums font-semibold text-slate-100">
                {(benchmark.dedupStats.researchDedupRate * 100).toFixed(1)}%
              </div>
              <div className="text-xs font-mono tabular-nums text-slate-500">
                {benchmark.dedupStats.researchDeduplicatedCalls} / {benchmark.dedupStats.researchTotalCalls} tool calls
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-800/80 space-y-2">
            <div className="text-xs font-medium text-slate-300">Top Tool Error Previews</div>
            {benchmark.dedupStats.topErrors.length === 0 ? (
              <p className="text-xs text-slate-500">No tool errors recorded in current dataset.</p>
            ) : (
              <ul className="space-y-1 text-xs font-mono text-rose-300/90">
                {benchmark.dedupStats.topErrors.map((err) => (
                  <li key={err} className="truncate">
                    {err}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Right: Local JSONL Paste / Import */}
        <div className="lg:col-span-5 border border-slate-800 rounded-xl bg-slate-900/50 p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-2">
            <label htmlFor="jsonl-paste-input" className="block text-sm font-semibold text-slate-100">
              Import Local JSONL Logs
            </label>
            <p className="text-xs text-slate-400">
              Paste lines from <code className="text-slate-300">token-ledger.jsonl</code> or{' '}
              <code className="text-slate-300">tool-telemetry.jsonl</code> to recompute A/B metrics locally in-browser.
            </p>
            <textarea
              id="jsonl-paste-input"
              rows={6}
              value={jsonlInput}
              onChange={(e) => setJsonlInput(e.target.value)}
              placeholder='{"ts":"2026-12-20T12:00:00Z","experimentGroup":"B_harness","taskId":"bd-501","poolId":"ai-studio-build","model":"gemini-4-neon","routeAction":"REUSE_HOT","idleSecBeforeTurn":40,"cachedInputTokens":24000,"uncachedInputTokens":1100,"outputTokens":400,"usagePctDelta":0.9}'
              className="w-full rounded-lg bg-slate-950 border border-slate-800 p-3 text-xs font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-sky-400"
            />
          </div>

          {importError ? (
            <p role="alert" className="text-xs text-rose-400">
              {importError}
            </p>
          ) : null}
          {importNotice ? (
            <p className="text-xs text-emerald-400">{importNotice}</p>
          ) : null}

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => {
                setJsonlInput('');
                setImportError(null);
                setImportNotice('Restored deterministic benchmark dataset.');
                onResetSample();
              }}
              className="px-3.5 py-2 text-xs font-medium text-slate-300 bg-slate-800 rounded-lg hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
            >
              Reset Sample
            </button>
            <button
              type="button"
              onClick={handleApplyJsonl}
              className="px-4 py-2 text-xs font-semibold text-slate-950 bg-sky-400 rounded-lg hover:bg-sky-300 transition-colors whitespace-nowrap shrink-0"
            >
              Evaluate JSONL
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
