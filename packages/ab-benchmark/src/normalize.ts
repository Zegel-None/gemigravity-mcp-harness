import type {TokenLedgerRecord, ToolTelemetryRecord} from '@harness/shared-contracts';

export interface NormalizeTokenLedgerOptions {
  defaultGroup?: 'A_baseline' | 'B_harness';
  cutoffIso?: string;
}

export interface MixedJsonlParseResult {
  ledgers: TokenLedgerRecord[];
  telemetry: ToolTelemetryRecord[];
  skippedLines: number;
  parseError: string | null;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}

/**
 * Collapse all whitespace/newlines into single spaces and truncate to <= maxLen characters.
 */
export function truncateSingleLine(text: string, maxLen = 160): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (maxLen <= 0) {
    return '';
  }
  if (collapsed.length <= maxLen) {
    return collapsed;
  }
  if (maxLen === 1) {
    return '…';
  }
  return `${collapsed.slice(0, maxLen - 1)}…`;
}

function resolvePoolId(raw: Record<string, unknown>): TokenLedgerRecord['poolId'] {
  const explicit = asTrimmedString(raw.poolId);
  if (
    explicit === 'ai-studio-build' ||
    explicit === 'gemini-web-ultra' ||
    explicit === 'third-party-cli'
  ) {
    return explicit;
  }

  const site = (asTrimmedString(raw.site) ?? '').toLowerCase();
  if (
    site.includes('studio') ||
    site.includes('aistudio') ||
    site.includes('build')
  ) {
    return 'ai-studio-build';
  }
  if (
    site.includes('cli') ||
    site.includes('codex') ||
    site.includes('opencode') ||
    site.includes('amp') ||
    site.includes('vercel')
  ) {
    return 'third-party-cli';
  }
  if (site.includes('gemini')) {
    return 'gemini-web-ultra';
  }

  if (asTrimmedString(raw.applet_id)) {
    return 'ai-studio-build';
  }
  return 'gemini-web-ultra';
}

function resolveModel(raw: Record<string, unknown>): TokenLedgerRecord['model'] {
  const rawModel = (asTrimmedString(raw.model) ?? '').toLowerCase();
  if (
    rawModel === 'gemini-4-carbon' ||
    rawModel === 'gemini-4-neon' ||
    rawModel === 'gemini-4-helium'
  ) {
    return rawModel;
  }
  if (rawModel.includes('carbon')) {
    return 'gemini-4-carbon';
  }
  if (rawModel.includes('helium')) {
    return 'gemini-4-helium';
  }
  return 'gemini-4-neon';
}

function resolveExperimentGroup(
  raw: Record<string, unknown>,
  ts: string,
  opts?: NormalizeTokenLedgerOptions,
): TokenLedgerRecord['experimentGroup'] {
  const explicit = asTrimmedString(raw.experimentGroup);
  if (explicit === 'A_baseline' || explicit === 'B_harness') {
    return explicit;
  }
  if (opts?.cutoffIso) {
    const rowMs = Date.parse(ts);
    const cutoffMs = Date.parse(opts.cutoffIso);
    if (Number.isFinite(rowMs) && Number.isFinite(cutoffMs)) {
      return rowMs < cutoffMs ? 'A_baseline' : 'B_harness';
    }
  }
  return opts?.defaultGroup ?? 'B_harness';
}

function resolveRouteAction(
  raw: Record<string, unknown>,
  cachedInputTokens: number,
): TokenLedgerRecord['routeAction'] {
  const explicit = asTrimmedString(raw.routeAction);
  if (
    explicit === 'REUSE_HOT' ||
    explicit === 'ROTATE' ||
    explicit === 'HELIUM_DOWNGRADE' ||
    explicit === 'QUOTA_BRAKE_100'
  ) {
    return explicit;
  }
  return cachedInputTokens > 0 ? 'REUSE_HOT' : 'ROTATE';
}

/**
 * Normalize either standard camelCase TokenLedgerRecord or real local snake_case token-ledger.jsonl rows.
 */
export function normalizeTokenLedgerRow(
  raw: Record<string, unknown>,
  opts?: NormalizeTokenLedgerOptions,
): TokenLedgerRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  // Distinguish token ledger rows from tool telemetry or unrelated metadata rows.
  const hasCamelTokens =
    asFiniteNumber(raw.cachedInputTokens) !== undefined ||
    asFiniteNumber(raw.uncachedInputTokens) !== undefined ||
    asFiniteNumber(raw.outputTokens) !== undefined;
  const hasSnakeTokens =
    asFiniteNumber(raw.cached_input_tokens) !== undefined ||
    asFiniteNumber(raw.uncached_input_tokens) !== undefined ||
    asFiniteNumber(raw.prompt_tokens) !== undefined ||
    asFiniteNumber(raw.output_tokens) !== undefined ||
    asFiniteNumber(raw.total_tokens) !== undefined;
  const isModelTurn = asTrimmedString(raw.kind) === 'model_turn';

  if (!hasCamelTokens && !hasSnakeTokens && !isModelTurn) {
    return null;
  }

  const ts = asTrimmedString(raw.ts) ?? new Date(0).toISOString();

  const cachedInputTokens = Math.max(
    0,
    asFiniteNumber(raw.cachedInputTokens) ?? asFiniteNumber(raw.cached_input_tokens) ?? 0,
  );

  const promptTokens = asFiniteNumber(raw.prompt_tokens);
  const uncachedInputTokens = Math.max(
    0,
    asFiniteNumber(raw.uncachedInputTokens) ??
      asFiniteNumber(raw.uncached_input_tokens) ??
      (promptTokens !== undefined ? Math.max(0, promptTokens - cachedInputTokens) : 0),
  );

  let outputTokens: number;
  const camelOutput = asFiniteNumber(raw.outputTokens);
  if (camelOutput !== undefined) {
    outputTokens = Math.max(0, camelOutput);
  } else {
    const baseOutput = Math.max(
      0,
      asFiniteNumber(raw.output_tokens) ?? asFiniteNumber(raw.reply_tokens) ?? 0,
    );
    const thoughtsTokens = Math.max(0, asFiniteNumber(raw.thoughts_tokens) ?? 0);
    const thoughtsSource = (asTrimmedString(raw.thoughts_source) ?? '').toLowerCase();
    const extraThoughts = thoughtsSource === 'bundled_in_output' ? 0 : thoughtsTokens;
    outputTokens = baseOutput + extraThoughts;
  }

  const tabIdRaw = raw.tab_id ?? raw.tabId;
  const tabIdFallback =
    tabIdRaw !== undefined && tabIdRaw !== null && String(tabIdRaw).trim().length > 0
      ? `tab-${String(tabIdRaw).trim()}`
      : undefined;
  const taskId =
    asTrimmedString(raw.taskId) ??
    asTrimmedString(raw.turn_uid) ??
    tabIdFallback ??
    'unknown-task';

  const idleSecBeforeTurn = Math.max(
    0,
    asFiniteNumber(raw.idleSecBeforeTurn) ?? asFiniteNumber(raw.idle_sec_before_turn) ?? 0,
  );

  const usagePctDelta =
    asFiniteNumber(raw.usagePctDelta) ?? asFiniteNumber(raw.usage_pct_delta);

  const record: TokenLedgerRecord = {
    ts,
    experimentGroup: resolveExperimentGroup(raw, ts, opts),
    taskId,
    poolId: resolvePoolId(raw),
    model: resolveModel(raw),
    routeAction: resolveRouteAction(raw, cachedInputTokens),
    idleSecBeforeTurn,
    cachedInputTokens,
    uncachedInputTokens,
    outputTokens,
  };

  if (usagePctDelta !== undefined) {
    record.usagePctDelta = usagePctDelta;
  }

  return record;
}

function inferWorkloadType(toolName: string): 'rd' | 'research' {
  const lower = toolName.toLowerCase();
  if (
    lower === 'ctx_search' ||
    lower.startsWith('browser_') ||
    lower.includes('search')
  ) {
    return 'research';
  }
  return 'rd';
}

/**
 * Normalize either standard ToolTelemetryRecord or real local tool-telemetry.jsonl rows.
 */
export function normalizeToolTelemetryRow(
  raw: Record<string, unknown>,
): ToolTelemetryRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const toolName = asTrimmedString(raw.toolName) ?? asTrimmedString(raw.tool);
  if (!toolName) {
    return null;
  }

  const ts = asTrimmedString(raw.ts) ?? new Date(0).toISOString();
  const server = asTrimmedString(raw.server);
  const sessionId =
    asTrimmedString(raw.sessionId) ??
    asTrimmedString(raw.session_id) ??
    server ??
    'local';
  const tabId =
    asTrimmedString(raw.tabId) ??
    asTrimmedString(raw.tab_id) ??
    server ??
    'local';

  const durationMs = Math.max(
    0,
    asFiniteNumber(raw.durationMs) ?? asFiniteNumber(raw.duration_ms) ?? 0,
  );
  const deduplicated = Boolean(raw.deduplicated);

  const statusRaw = asTrimmedString(raw.status)?.toLowerCase();
  const normalizedStatus: 'ok' | 'error' | undefined =
    statusRaw === 'ok' || statusRaw === 'error' ? statusRaw : undefined;
  const isError = typeof raw.isError === 'boolean' ? raw.isError : undefined;

  const ok =
    typeof raw.ok === 'boolean'
      ? raw.ok
      : isError !== true && (statusRaw === 'ok' || statusRaw === undefined);

  const explicitWorkload = asTrimmedString(raw.workloadType);
  const workloadType: 'rd' | 'research' =
    explicitWorkload === 'rd' || explicitWorkload === 'research'
      ? explicitWorkload
      : inferWorkloadType(toolName);

  const rawErrorPreview =
    asTrimmedString(raw.errorPreview) ??
    asTrimmedString(raw.error_preview) ??
    asTrimmedString(raw.error);
  const errorPreview = rawErrorPreview ? truncateSingleLine(rawErrorPreview, 160) : undefined;

  const record: ToolTelemetryRecord = {
    ts,
    sessionId,
    tabId,
    toolName,
    workloadType,
    durationMs,
    deduplicated,
    ok,
  };

  if (errorPreview) {
    record.errorPreview = errorPreview;
  }
  if (server) {
    record.server = server;
  }
  const rawTool = asTrimmedString(raw.tool);
  if (rawTool) {
    record.tool = rawTool;
  }
  if (normalizedStatus) {
    record.status = normalizedStatus;
  }
  if (isError !== undefined) {
    record.isError = isError;
  }
  const argBytes = asFiniteNumber(raw.argBytes);
  if (argBytes !== undefined) {
    record.argBytes = argBytes;
  }
  const resultBytes = asFiniteNumber(raw.resultBytes);
  if (resultBytes !== undefined) {
    record.resultBytes = resultBytes;
  }

  return record;
}

/**
 * Parse mixed JSONL text containing standard or real local token-ledger and tool-telemetry rows.
 * Unknown valid JSON helper lines are skipped instead of crashing the entire import batch.
 */
export function parseMixedJsonl(
  rawText: string,
  opts?: NormalizeTokenLedgerOptions,
): MixedJsonlParseResult {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return {
      ledgers: [],
      telemetry: [],
      skippedLines: 0,
      parseError: 'Paste at least one JSONL line before importing.',
    };
  }

  const ledgers: TokenLedgerRecord[] = [];
  const telemetry: ToolTelemetryRecord[] = [];
  let skippedLines = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[idx]);
    } catch {
      return {
        ledgers: [],
        telemetry: [],
        skippedLines: 0,
        parseError: `Line ${idx + 1} is not valid JSON.`,
      };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ledgers: [],
        telemetry: [],
        skippedLines: 0,
        parseError: `Line ${idx + 1} must be a JSON object.`,
      };
    }

    const row = parsed as Record<string, unknown>;
    const normalizedLedger = normalizeTokenLedgerRow(row, opts);
    if (normalizedLedger) {
      ledgers.push(normalizedLedger);
      continue;
    }

    const normalizedTelemetry = normalizeToolTelemetryRow(row);
    if (normalizedTelemetry) {
      telemetry.push(normalizedTelemetry);
      continue;
    }

    skippedLines += 1;
  }

  if (ledgers.length === 0 && telemetry.length === 0) {
    return {
      ledgers: [],
      telemetry: [],
      skippedLines,
      parseError: 'No recognized TokenLedgerRecord or ToolTelemetryRecord lines found.',
    };
  }

  return {
    ledgers,
    telemetry,
    skippedLines,
    parseError: null,
  };
}
