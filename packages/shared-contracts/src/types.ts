/**
 * Shared L0 / L1 / L2 Single-Source-of-Truth Contracts
 * Aligned verbatim with Section 2.2 of docs/MASTER_BUILD_BLUEPRINT.md.
 */

// 1) .harness/tasks.json (L0 唯一写真源 SSOT)
export interface HarnessTasksState {
  schemaVersion: 1;
  updatedAtUtc: string; // ISO-8601
  pools: {
    antigravity: { locked: true };
    gcpCreditsUsd: { monthlyCap: 40 | 100; remainingUsd: number; locked: true };
    buildPoolA: { rpdRemainingPct: number; newAppLimitHit: boolean };
    webUltraPoolB: {
      remaining5hPct: number;
      remainingWeeklyPct: number;
      soloProtect5h: 60;
      soloProtectWeekly: 75;
    };
    cliPoolC: {
      remainingMonthlyPct: number;
      minGatePct: 15;
      agents: ('pi' | 'opencode' | 'amp' | 'vercel-fx')[];
    };
  };
  tasks: Array<{
    id: string; // bd task id, e.g. "bd-104"
    externalGoogleTaskId?: string;
    title: string;
    source: 'local' | 'google-tasks';
    slotId: 'dhs-slot-1' | 'dhs-slot-2' | null;
    worktreeBranch: string; // 远程任务强制 "sandbox/<id>"，严禁 "main" | "master"
    status: 'ready' | 'running' | 'gate_pending_nonce' | 'done' | 'failed';
    riskLevel: 'low' | 'medium' | 'high';
    selfGatePassed?: boolean;
    errorSummary?: string;
    updatedAtUtc: string;
    dependsOn?: string[];
    remoteTaskId?: string;
  }>;
}

// 2) tool-telemetry.jsonl (由本机 harness-stdio-shim.mjs 产出，5s 幂等去重)
export interface ToolTelemetryRecord {
  ts: string; // ISO-8601
  sessionId: string;
  tabId: string;
  toolName: 'ctx_execute' | 'ctx_search' | 'edit_file' | 'write_file' | string; // 黄金4工具优先
  workloadType: 'rd' | 'research'; // 研发 vs 调研分桶
  durationMs: number;
  deduplicated: boolean; // 5s 窗口命中去重垫片
  ok: boolean;
  errorPreview?: string; // 截断至 <=160 字符
  server?: string;
  tool?: string;
  status?: 'ok' | 'error';
  isError?: boolean;
  argBytes?: number;
  resultBytes?: number;
}

// 3) token-ledger.jsonl (由 bd_dispatcher.py / watch_worker.py 记录)
export interface TokenLedgerRecord {
  ts: string; // 用于判定 2027-01-12 倍率切换点
  experimentGroup: 'A_baseline' | 'B_harness';
  taskId: string;
  poolId: 'ai-studio-build' | 'gemini-web-ultra' | 'third-party-cli';
  model: 'gemini-4-carbon' | 'gemini-4-neon' | 'gemini-4-helium';
  routeAction: 'REUSE_HOT' | 'ROTATE' | 'HELIUM_DOWNGRADE' | 'QUOTA_BRAKE_100';
  idleSecBeforeTurn: number; // 对比 270s TTL
  cachedInputTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  usagePctDelta?: number; // /usage 实扣百分比增量
}
