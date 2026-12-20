import {describe, expect, it} from 'vitest';
import {createInitialHarnessTasksState} from '@harness/shared-contracts';
import {evaluateAbBenchmark} from '@harness/ab-benchmark';
import {
  buildBreakEvenCurveSeries,
  simulateTurnEconomics,
  type SimulatorInput,
} from '../src/domain/ttl-simulator.ts';
import {
  ECOSYSTEM_COMPONENT_LABELS,
  buildHarnessBundleJson,
  buildHealthCatalog,
} from '../src/domain/health-catalog.ts';
import {parseMixedJsonlInput} from '../src/components/AbTelemetryView.tsx';

describe('M6 @harness/control-dashboard', () => {
  it('[M6-T1] recommends REUSE_HOT when idleSeconds <= 270 and history <= break-even, and flips precisely to ROTATE on TTL >270s or history overflow', () => {
    const baseInput: SimulatorInput = {
      modelPreset: 'neon',
      tier1StaticPrefixTokens: 20_000,
      tier2RollingHistoryTokens: 50_000,
      tier3CurrentDeltaTokens: 1_500,
      expectedOutputTokens: 800,
      idleSeconds: 270,
      pricingEra: 'pre_2027_01_12',
      expectedTurns: 4,
    };

    // breakEven = floor((20000 * 19) / 4) = 95000 -> 50000 <= 95000 and idle <= 270 -> REUSE_HOT
    const warm = simulateTurnEconomics(baseInput);
    expect(warm.ttlExpired).toBe(false);
    expect(warm.breakEvenHistoryTokens).toBe(95_000);
    expect(warm.recommendation).toBe('REUSE_HOT');
    expect(warm.reuseHotCreu).toBeLessThan(warm.rotateFreshCreu);

    // idleSeconds = 271 (> 270s TTL cliff) -> flips to ROTATE
    const expired = simulateTurnEconomics({...baseInput, idleSeconds: 271});
    expect(expired.ttlExpired).toBe(true);
    expect(expired.recommendation).toBe('ROTATE');
    expect(expired.reuseHotCreu).toBeGreaterThan(expired.rotateFreshCreu);

    // tier2RollingHistoryTokens > breakEvenHistoryTokens (95001) while warm -> flips to ROTATE
    const bloated = simulateTurnEconomics({
      ...baseInput,
      idleSeconds: 60,
      tier2RollingHistoryTokens: 96_000,
    });
    expect(bloated.ttlExpired).toBe(false);
    expect(bloated.recommendation).toBe('ROTATE');
    expect(bloated.reuseHotCreu).toBeGreaterThan(bloated.rotateFreshCreu);

    // Post 2027-01-12 shifts uncached weight from 20 -> 25 -> higher break-even (20000 * 24 / 4 = 120000)
    const post2027 = simulateTurnEconomics({
      ...baseInput,
      pricingEra: 'post_2027_01_12',
    });
    expect(post2027.uncachedWeight).toBe(25);
    expect(post2027.breakEvenHistoryTokens).toBe(120_000);

    // Curve series returns monotonic sample points
    const series = buildBreakEvenCurveSeries(baseInput, 10);
    expect(series).toHaveLength(11);
    expect(series[10].historyTokens).toBeGreaterThan(series[0].historyTokens);
  });

  it('[M6-T2] builds all 13 fixed Google ecosystem health items with locked pool guards, Pool C <=15% circuit breaker, and valid harness-bundle.json export', () => {
    const state = createInitialHarnessTasksState('2026-12-20T00:00:00Z');
    const catalog = buildHealthCatalog(state.pools);

    expect(catalog).toHaveLength(13);
    expect(catalog.map((c) => c.label)).toEqual([...ECOSYSTEM_COMPONENT_LABELS]);
    expect(catalog[0].state).toBe('locked');
    expect(catalog[1].state).toBe('locked');
    expect(catalog[4].state).toBe('nominal');

    // Pool C <= 15% trips circuit breaker
    const trippedCatalog = buildHealthCatalog({
      ...state.pools,
      cliPoolC: {...state.pools.cliPoolC, remainingMonthlyPct: 15},
    });
    expect(trippedCatalog[4].state).toBe('circuit_breaker');
    expect(trippedCatalog[4].statusText).toContain('CIRCUIT BREAKER');

    // Export bundle JSON structure
    const simInput: SimulatorInput = {
      modelPreset: 'neon',
      tier1StaticPrefixTokens: 20_000,
      tier2RollingHistoryTokens: 50_000,
      tier3CurrentDeltaTokens: 1_500,
      expectedOutputTokens: 800,
      idleSeconds: 100,
      pricingEra: 'pre_2027_01_12',
    };
    const simRes = simulateTurnEconomics(simInput);
    const ab = evaluateAbBenchmark([], []);
    const bundle = buildHarnessBundleJson(state, simInput, simRes, ab);
    expect(bundle.schemaVersion).toBe(1);
    expect(bundle.healthCatalog).toHaveLength(13);
    expect(bundle.ssotState.pools.antigravity.locked).toBe(true);
    expect(bundle.ssotState.pools.gcpCreditsUsd.locked).toBe(true);

    // JSONL parser handles mixed ledger + telemetry lines cleanly
    const parsed = parseMixedJsonlInput(
      [
        JSON.stringify({
          ts: '2026-12-20T10:00:00Z',
          experimentGroup: 'B_harness',
          taskId: 'bd-77',
          poolId: 'ai-studio-build',
          model: 'gemini-4-neon',
          routeAction: 'REUSE_HOT',
          idleSecBeforeTurn: 50,
          cachedInputTokens: 12_000,
          uncachedInputTokens: 800,
          outputTokens: 300,
        }),
        JSON.stringify({
          ts: '2026-12-20T10:00:01Z',
          sessionId: 's1',
          tabId: 't1',
          toolName: 'ctx_search',
          workloadType: 'rd',
          durationMs: 11,
          deduplicated: true,
          ok: true,
        }),
      ].join('\n'),
    );
    expect(parsed.parseError).toBeNull();
    expect(parsed.ledgers).toHaveLength(1);
    expect(parsed.telemetry).toHaveLength(1);
  });

  it('[M6-T3] parses real local snake_case token-ledger and tool-telemetry JSONL with zero errors and supports live doctor health overlay', () => {
    const realCombined = [
      JSON.stringify({
        ts: '2026-12-20T09:04:07Z',
        kind: 'model_turn',
        turn_uid: 'gem_900001_1700000000000_115',
        tab_id: 900001,
        site: 'Gemini',
        model: 'gemini-4-neon',
        prompt_tokens: 54992,
        uncached_input_tokens: 54992,
        cached_input_tokens: 0,
        output_tokens: 654,
        thoughts_tokens: 0,
        thoughts_source: 'bundled_in_output',
      }),
      JSON.stringify({
        ts: '2026-12-20T09:04:08.242Z',
        server: 'dev-download-fs',
        tool: 'edit_file',
        status: 'ok',
        isError: false,
        deduplicated: false,
        durationMs: 1,
        argBytes: 1953,
        resultBytes: 190,
      }),
      JSON.stringify({
        ts: '2026-12-20T09:04:09.100Z',
        server: 'slot1-ctx',
        tool: 'ctx_search',
        status: 'error',
        isError: true,
        deduplicated: true,
        durationMs: 4,
        errorPreview: `multiline error\nsecond line\n${'e'.repeat(300)}`,
      }),
      JSON.stringify({kind: 'session_meta', note: 'skip me cleanly'}),
    ].join('\n');

    const parsed = parseMixedJsonlInput(realCombined);
    expect(parsed.parseError).toBeNull();
    expect(parsed.ledgers).toHaveLength(1);
    expect(parsed.telemetry).toHaveLength(2);
    expect(parsed.skippedLines).toBe(1);
    expect(parsed.telemetry[1].errorPreview?.length).toBeLessThanOrEqual(160);
    expect(parsed.telemetry[1].errorPreview).not.toContain('\n');

    const evaluated = evaluateAbBenchmark(parsed.ledgers, parsed.telemetry);
    expect(evaluated.groupB.turnCount).toBe(1);
    expect(evaluated.dedupStats.rdTotalCalls).toBe(1);
    expect(evaluated.dedupStats.researchTotalCalls).toBe(1);

    // Live doctor overlay preserves all 13 items and locked pool invariants
    const state = createInitialHarnessTasksState('2026-12-20T00:00:00Z');
    const catalog = buildHealthCatalog(state.pools, {
      gateway17881Ok: true,
      doctor: {
        ok: true,
        schemaVersion: 1,
        summary: {total: 1, ready: 1, dormant_installed: 0, missing_optional: 0},
        checks: [{id: 'rclone', category: 'storage', status: 'ready', target: 'rclone', detail: 'ok'}],
      },
    });
    expect(catalog).toHaveLength(13);
    expect(catalog[0].state).toBe('locked');
    expect(catalog[9].statusText).toContain('Live Ready');
  });
});
