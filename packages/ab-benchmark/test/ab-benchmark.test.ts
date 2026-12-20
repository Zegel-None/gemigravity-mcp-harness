import {describe, expect, it} from 'vitest';
import type {TokenLedgerRecord, ToolTelemetryRecord} from '@harness/shared-contracts';
import {computeCreu, evaluateAbBenchmark} from '../src/index.ts';

describe('M4 @harness/ab-benchmark', () => {
  it('[M4-T1] scores 2026-12-20T10:00:00Z at 1:20:100 and switches precisely to 1:25:100 at 2027-01-12T00:00:00Z', () => {
    const pre = computeCreu({
      ts: '2026-12-20T10:00:00Z',
      cachedInputTokens: 1000,
      uncachedInputTokens: 500,
      outputTokens: 200,
    });
    // 1000*1 + 500*20 + 200*100 = 1000 + 10000 + 20000 = 31000
    expect(pre).toBe(31000);

    const post = computeCreu({
      ts: '2027-01-12T00:00:00Z',
      cachedInputTokens: 1000,
      uncachedInputTokens: 500,
      outputTokens: 200,
    });
    // 1000*1 + 500*25 + 200*100 = 1000 + 12500 + 20000 = 33500
    expect(post).toBe(33500);
  });

  it('[M4-T2] splits rd vs research dedup rates, aggregates top errorPreview and /usage per task, and emits Markdown comparison report', () => {
    const ledgers: TokenLedgerRecord[] = [
      {
        ts: '2026-12-20T10:00:00Z',
        experimentGroup: 'A_baseline',
        taskId: 'task-1',
        poolId: 'ai-studio-build',
        model: 'gemini-4-neon',
        routeAction: 'ROTATE',
        idleSecBeforeTurn: 310,
        cachedInputTokens: 2000,
        uncachedInputTokens: 15000,
        outputTokens: 1000,
        usagePctDelta: 4.5,
      },
      {
        ts: '2026-12-20T10:10:00Z',
        experimentGroup: 'A_baseline',
        taskId: 'task-2',
        poolId: 'ai-studio-build',
        model: 'gemini-4-neon',
        routeAction: 'ROTATE',
        idleSecBeforeTurn: 340,
        cachedInputTokens: 1000,
        uncachedInputTokens: 14000,
        outputTokens: 1200,
        usagePctDelta: 5.5,
      },
      {
        ts: '2026-12-20T11:00:00Z',
        experimentGroup: 'B_harness',
        taskId: 'task-1',
        poolId: 'ai-studio-build',
        model: 'gemini-4-neon',
        routeAction: 'REUSE_HOT',
        idleSecBeforeTurn: 60,
        cachedInputTokens: 15000,
        uncachedInputTokens: 2000,
        outputTokens: 800,
        usagePctDelta: 1.8,
      },
      {
        ts: '2026-12-20T11:05:00Z',
        experimentGroup: 'B_harness',
        taskId: 'task-2',
        poolId: 'ai-studio-build',
        model: 'gemini-4-neon',
        routeAction: 'REUSE_HOT',
        idleSecBeforeTurn: 90,
        cachedInputTokens: 16000,
        uncachedInputTokens: 1500,
        outputTokens: 700,
        usagePctDelta: 1.4,
      },
    ];

    const telemetry: ToolTelemetryRecord[] = [
      {
        ts: '2026-12-20T11:00:01Z',
        sessionId: 's1',
        tabId: 't1',
        toolName: 'ctx_search',
        workloadType: 'rd',
        durationMs: 12,
        deduplicated: true,
        ok: true,
      },
      {
        ts: '2026-12-20T11:00:02Z',
        sessionId: 's1',
        tabId: 't1',
        toolName: 'edit_file',
        workloadType: 'rd',
        durationMs: 25,
        deduplicated: false,
        ok: false,
        errorPreview: 'ENOENT: target file missing',
      },
      {
        ts: '2026-12-20T11:00:03Z',
        sessionId: 's1',
        tabId: 't1',
        toolName: 'ctx_execute',
        workloadType: 'rd',
        durationMs: 40,
        deduplicated: true,
        ok: false,
        errorPreview: 'ENOENT: target file missing',
      },
      {
        ts: '2026-12-20T11:00:04Z',
        sessionId: 's1',
        tabId: 't1',
        toolName: 'write_file',
        workloadType: 'rd',
        durationMs: 8,
        deduplicated: false,
        ok: true,
      },
      {
        ts: '2026-12-20T11:00:05Z',
        sessionId: 's1',
        tabId: 't2',
        toolName: 'ctx_search',
        workloadType: 'research',
        durationMs: 15,
        deduplicated: true,
        ok: true,
      },
      {
        ts: '2026-12-20T11:00:06Z',
        sessionId: 's1',
        tabId: 't2',
        toolName: 'ctx_search',
        workloadType: 'research',
        durationMs: 14,
        deduplicated: false,
        ok: false,
        errorPreview: 'HTTP 429 rate limited',
      },
    ];

    const report = evaluateAbBenchmark(ledgers, telemetry);
    expect(report.creuReductionPct).toBeGreaterThan(60);
    expect(report.groupA.usagePctPerTask).toBe(5);
    expect(report.groupB.usagePctPerTask).toBe(1.6);
    expect(report.dedupStats.rdDedupRate).toBe(0.5);
    expect(report.dedupStats.researchDedupRate).toBe(0.5);
    expect(report.dedupStats.topErrors[0]).toBe('ENOENT: target file missing');
    expect(report.dedupStats.topErrors[1]).toBe('HTTP 429 rate limited');
    expect(report.markdownReport).toContain('| Avg CREU / Task |');
    expect(report.markdownReport).toContain('RD (Engineering)');
    expect(report.markdownReport).toContain('Research');
  });

  it('[M4-T3] normalizes real local snake_case token-ledger and tool-telemetry logs with cutoff split and <=160 single-line errorPreview truncation', async () => {
    const {
      normalizeTokenLedgerRow,
      normalizeToolTelemetryRow,
      truncateSingleLine,
    } = await import('../src/index.ts');

    const realLedgerBundled = {
      ts: '2026-12-20T09:04:07Z',
      kind: 'model_turn',
      turn_uid: 'gem_900001_1700000000000_115',
      tab_id: 900001,
      site: 'Gemini',
      applet_id: '',
      rpc_method: 'gemini_heartbeat_x1',
      phase: 'completed',
      model: 'gemini-4-neon',
      prompt_tokens: 54992,
      uncached_input_tokens: 54992,
      cached_input_tokens: 0,
      output_tokens: 654,
      thoughts_tokens: 200,
      thoughts_source: 'bundled_in_output',
      reply_tokens: 654,
      total_tokens: 55646,
    };

    const normA = normalizeTokenLedgerRow(realLedgerBundled, {
      cutoffIso: '2026-12-20T09:10:00Z',
    });
    expect(normA).not.toBeNull();
    expect(normA?.experimentGroup).toBe('A_baseline');
    expect(normA?.taskId).toBe('gem_900001_1700000000000_115');
    expect(normA?.poolId).toBe('gemini-web-ultra');
    expect(normA?.routeAction).toBe('ROTATE');
    expect(normA?.uncachedInputTokens).toBe(54992);
    expect(normA?.cachedInputTokens).toBe(0);
    // bundled_in_output must NOT double-count thoughts_tokens
    expect(normA?.outputTokens).toBe(654);

    const realLedgerSeparateThoughts = {
      ts: '2026-12-20T09:15:00Z',
      kind: 'model_turn',
      tab_id: 2026,
      site: 'AI Studio Build',
      model: 'gemini-4-carbon',
      cached_input_tokens: 18000,
      uncached_input_tokens: 1200,
      output_tokens: 400,
      thoughts_tokens: 150,
      thoughts_source: 'separate',
    };
    const normB = normalizeTokenLedgerRow(realLedgerSeparateThoughts, {
      cutoffIso: '2026-12-20T09:10:00Z',
    });
    expect(normB?.experimentGroup).toBe('B_harness');
    expect(normB?.taskId).toBe('tab-2026');
    expect(normB?.poolId).toBe('ai-studio-build');
    expect(normB?.routeAction).toBe('REUSE_HOT');
    expect(normB?.outputTokens).toBe(550);

    const longMultilineErr = `Error: patch failed\n\tat applyEdit (/tmp/a.ts:10:2)\n${'x'.repeat(400)}`;
    const normToolRd = normalizeToolTelemetryRow({
      ts: '2026-12-20T09:04:08.242Z',
      server: 'dev-download-fs',
      tool: 'edit_file',
      status: 'error',
      isError: true,
      deduplicated: false,
      durationMs: 12,
      errorPreview: longMultilineErr,
    });
    expect(normToolRd?.toolName).toBe('edit_file');
    expect(normToolRd?.ok).toBe(false);
    expect(normToolRd?.sessionId).toBe('dev-download-fs');
    expect(normToolRd?.workloadType).toBe('rd');
    expect(normToolRd?.errorPreview?.length).toBeLessThanOrEqual(160);
    expect(normToolRd?.errorPreview).not.toContain('\n');

    const normToolResearch = normalizeToolTelemetryRow({
      ts: '2026-12-20T09:04:09.000Z',
      server: 'slot1-ctx',
      tool: 'ctx_search',
      status: 'ok',
      isError: false,
      deduplicated: true,
      durationMs: 3,
    });
    expect(normToolResearch?.ok).toBe(true);
    expect(normToolResearch?.workloadType).toBe('research');
    expect(truncateSingleLine('a\n  b\t c', 160)).toBe('a b c');
  });

  it('[M4-T4] parseMixedJsonl skips unknown helper lines, evaluator truncates long errors, and CLI runs --ledger/--telemetry/--tail/--cutoff-iso/--json', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const {parseMixedJsonl} = await import('../src/index.ts');
    const {runAbBenchmarkCli} = await import('../src/cli.ts');

    const mixedRaw = [
      JSON.stringify({kind: 'heartbeat', note: 'ignored helper row'}),
      JSON.stringify({
        ts: '2026-12-20T09:04:07Z',
        kind: 'model_turn',
        turn_uid: 'turn-1',
        site: 'Gemini',
        model: 'gemini-4-neon',
        uncached_input_tokens: 10000,
        cached_input_tokens: 0,
        output_tokens: 200,
      }),
      JSON.stringify({
        ts: '2026-12-20T09:04:08Z',
        server: 'slot1-fs',
        tool: 'edit_file',
        status: 'ok',
        isError: false,
        deduplicated: true,
        durationMs: 2,
      }),
    ].join('\n');

    const parsed = parseMixedJsonl(mixedRaw);
    expect(parsed.parseError).toBeNull();
    expect(parsed.skippedLines).toBe(1);
    expect(parsed.ledgers).toHaveLength(1);
    expect(parsed.telemetry).toHaveLength(1);

    // Invalid JSON still returns parseError
    expect(parseMixedJsonl('{broken json').parseError).toContain('not valid JSON');
    // Zero valid rows returns parseError
    expect(parseMixedJsonl(JSON.stringify({hello: 'world'})).parseError).toContain('No recognized');

    // Evaluator enforces <=160 single-line truncation even for unnormalized records
    const evalRes = evaluateAbBenchmark([], [
      {
        ts: '2026-12-20T09:00:00Z',
        sessionId: 's1',
        tabId: 't1',
        toolName: 'edit_file',
        workloadType: 'rd',
        durationMs: 10,
        deduplicated: false,
        ok: false,
        errorPreview: `line1\nline2\n${'z'.repeat(250)}`,
      },
    ]);
    expect(evalRes.dedupStats.topErrors[0].length).toBeLessThanOrEqual(160);
    expect(evalRes.dedupStats.topErrors[0]).not.toContain('\n');

    // CLI execution with temporary files
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-cli-test-'));
    try {
      const ledgerFile = path.join(tmpDir, 'token-ledger.jsonl');
      const telemetryFile = path.join(tmpDir, 'tool-telemetry.jsonl');
      await fs.writeFile(
        ledgerFile,
        [
          JSON.stringify({ts: '2026-12-20T08:00:00Z', kind: 'model_turn', turn_uid: 'old-drop', uncached_input_tokens: 99999, cached_input_tokens: 0, output_tokens: 10}),
          JSON.stringify({ts: '2026-12-20T09:00:00Z', kind: 'model_turn', turn_uid: 'a1', uncached_input_tokens: 20000, cached_input_tokens: 0, output_tokens: 500}),
          JSON.stringify({ts: '2026-12-20T10:00:00Z', kind: 'model_turn', turn_uid: 'b1', uncached_input_tokens: 1000, cached_input_tokens: 19000, output_tokens: 500}),
        ].join('\n'),
        'utf8',
      );
      await fs.writeFile(
        telemetryFile,
        JSON.stringify({ts: '2026-12-20T10:00:01Z', server: 'slot1-ctx', tool: 'browser_open', status: 'ok', isError: false, deduplicated: true, durationMs: 5}),
        'utf8',
      );

      const cliRes = await runAbBenchmarkCli([
        '--ledger',
        ledgerFile,
        '--telemetry',
        telemetryFile,
        '--tail',
        '2',
        '--cutoff-iso',
        '2026-12-20T09:30:00Z',
        '--json',
      ]);
      expect(cliRes.ledgersCount).toBe(2);
      expect(cliRes.telemetryCount).toBe(1);
      expect(cliRes.result.groupA.taskCount).toBe(1);
      expect(cliRes.result.groupB.taskCount).toBe(1);
      expect(cliRes.result.dedupStats.researchDeduplicatedCalls).toBe(1);
      const parsedOut = JSON.parse(cliRes.output) as {creuReductionPct: number};
      expect(parsedOut.creuReductionPct).toBeGreaterThan(50);
    } finally {
      await fs.rm(tmpDir, {recursive: true, force: true});
    }
  });
});
