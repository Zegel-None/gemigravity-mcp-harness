import type {HarnessTasksState} from '@harness/shared-contracts';
import type {BridgeOptions} from './http-transport.ts';

export interface SheetsFlushResult {
  updatedRanges: string[];
  heartbeatWritten: boolean;
}

/**
 * Unidirectional SSOT (.harness/tasks.json) -> Google Sheets Readonly Mirror Projector.
 * - Debounces rapid mutations within a 60s window into a single values:batchUpdate call.
 * - Writes an Overview!A1 UTC ISO heartbeat every 15 minutes for the GAS Dead-Man's Switch.
 */
export class SheetsBoardProjector {
  private readonly opts: BridgeOptions;
  private readonly spreadsheetId: string;
  private readonly debounceMs: number;
  private readonly heartbeatIntervalMs: number;
  private pendingState: HarnessTasksState | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastHeartbeatMs: number | null = null;
  private lastFlushPromise: Promise<SheetsFlushResult> | null = null;

  constructor(
    opts: BridgeOptions & {
      spreadsheetId: string;
      debounceMs?: number;
      heartbeatIntervalMs?: number;
    },
  ) {
    this.opts = opts;
    this.spreadsheetId = opts.spreadsheetId;
    this.debounceMs = opts.debounceMs ?? 60_000;
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? 15 * 60_000;
  }

  scheduleProjection(state: HarnessTasksState): void {
    this.pendingState = state;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.pendingState) {
        const snapshot = this.pendingState;
        this.pendingState = null;
        this.lastFlushPromise = this.flushNow(snapshot);
      }
    }, this.debounceMs);
  }

  getLastScheduledFlush(): Promise<SheetsFlushResult> | null {
    return this.lastFlushPromise;
  }

  cancelPending(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingState = null;
  }

  async flushNow(state: HarnessTasksState): Promise<SheetsFlushResult> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingState = null;

    const nowMs = (this.opts.now ?? (() => Date.now()))();
    const nowIso = new Date(nowMs).toISOString();
    const shouldWriteHeartbeat =
      this.lastHeartbeatMs === null || nowMs - this.lastHeartbeatMs >= this.heartbeatIntervalMs;

    const overviewRows: Array<Array<string | number | boolean>> = [
      [nowIso, 'HEARTBEAT_UTC', state.updatedAtUtc],
      ['Antigravity', 'LOCKED', false],
      ['GCP Credits USD', state.pools.gcpCreditsUsd.remainingUsd, 'LOCKED'],
      ['Build Pool A RPD %', state.pools.buildPoolA.rpdRemainingPct, state.pools.buildPoolA.newAppLimitHit],
      [
        'Web Ultra Pool B (5h / Weekly %)',
        state.pools.webUltraPoolB.remaining5hPct,
        state.pools.webUltraPoolB.remainingWeeklyPct,
      ],
      ['CLI Pool C Monthly %', state.pools.cliPoolC.remainingMonthlyPct, state.pools.cliPoolC.minGatePct],
    ];

    const taskRows: Array<Array<string | boolean>> = [
      ['TaskID', 'Title', 'Source', 'Slot', 'WorktreeBranch', 'Status', 'Risk', 'UpdatedUTC'],
      ...state.tasks.map((t) => [
        t.id,
        t.title,
        t.source,
        t.slotId ?? 'unassigned',
        t.worktreeBranch,
        t.status,
        t.riskLevel,
        t.updatedAtUtc,
      ]),
    ];

    const failureRows: Array<Array<string>> = [
      ['TaskID', 'Title', 'Branch', 'ErrorSummary', 'UpdatedUTC'],
      ...state.tasks
        .filter((t) => t.status === 'failed' || Boolean(t.errorSummary))
        .map((t) => [t.id, t.title, t.worktreeBranch, t.errorSummary ?? 'failed', t.updatedAtUtc]),
    ];

    const data: Array<{range: string; values: Array<Array<string | number | boolean>>}> = [
      {range: 'Overview!A2:C7', values: overviewRows.slice(1)},
      {range: 'Tasks!A1:H1000', values: taskRows},
      {range: 'Failures!A1:E1000', values: failureRows},
    ];

    if (shouldWriteHeartbeat) {
      data.unshift({
        range: 'Overview!A1:A1',
        values: [[nowIso]],
      });
    }

    if (!this.opts.dryRun) {
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        this.spreadsheetId,
      )}/values:batchUpdate`;
      const res = await this.opts.http.request({
        method: 'POST',
        url,
        body: {
          valueInputOption: 'RAW',
          data,
        },
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Sheets batchUpdate failed with status ${res.status}`);
      }
    }

    if (shouldWriteHeartbeat) {
      this.lastHeartbeatMs = nowMs;
    }

    return {
      updatedRanges: data.map((d) => d.range),
      heartbeatWritten: shouldWriteHeartbeat,
    };
  }
}
