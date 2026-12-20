import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {TokenLedgerRecord, ToolTelemetryRecord} from '@harness/shared-contracts';
import {evaluateAbBenchmark, type AbBenchmarkResult} from './evaluator.ts';
import {parseMixedJsonl} from './normalize.ts';
import {formatAbJsonReport} from './reporter.ts';

export interface AbBenchmarkCliOptions {
  ledgerPath?: string;
  telemetryPath?: string;
  tail?: number;
  cutoffIso?: string;
  defaultGroup?: 'A_baseline' | 'B_harness';
  json: boolean;
}

export interface AbBenchmarkCliResult {
  options: AbBenchmarkCliOptions;
  ledgersCount: number;
  telemetryCount: number;
  skippedLines: number;
  result: AbBenchmarkResult;
  output: string;
}

export function parseAbBenchmarkCliArgs(argv: readonly string[]): AbBenchmarkCliOptions {
  let ledgerPath: string | undefined;
  let telemetryPath: string | undefined;
  let tail: number | undefined;
  let cutoffIso: string | undefined;
  let defaultGroup: 'A_baseline' | 'B_harness' | undefined;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--ledger' && argv[i + 1]) {
      ledgerPath = argv[i + 1];
      i += 1;
    } else if (arg === '--telemetry' && argv[i + 1]) {
      telemetryPath = argv[i + 1];
      i += 1;
    } else if (arg === '--tail' && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) {
        tail = Math.floor(parsed);
      }
      i += 1;
    } else if (arg === '--cutoff-iso' && argv[i + 1]) {
      cutoffIso = argv[i + 1];
      i += 1;
    } else if (arg === '--default-group' && argv[i + 1]) {
      const val = argv[i + 1];
      if (val === 'A_baseline' || val === 'B_harness') {
        defaultGroup = val;
      }
      i += 1;
    } else if (arg === '--json') {
      json = true;
    }
  }

  return {
    ledgerPath,
    telemetryPath,
    tail,
    cutoffIso,
    defaultGroup,
    json,
  };
}

function sliceTailLines(rawText: string, tail?: number): string {
  const nonEmpty = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const selected = tail && tail > 0 ? nonEmpty.slice(-tail) : nonEmpty;
  return selected.join('\n');
}

export async function runAbBenchmarkCli(argv: readonly string[]): Promise<AbBenchmarkCliResult> {
  const options = parseAbBenchmarkCliArgs(argv);
  const ledgers: TokenLedgerRecord[] = [];
  const telemetry: ToolTelemetryRecord[] = [];
  let skippedLines = 0;

  const normOpts = {
    cutoffIso: options.cutoffIso,
    defaultGroup: options.defaultGroup,
  };

  if (options.ledgerPath) {
    const raw = await fs.readFile(path.resolve(options.ledgerPath), 'utf8');
    const sliced = sliceTailLines(raw, options.tail);
    if (sliced.length > 0) {
      const parsed = parseMixedJsonl(sliced, normOpts);
      if (parsed.parseError) {
        throw new Error(`Failed parsing ledger "${options.ledgerPath}": ${parsed.parseError}`);
      }
      ledgers.push(...parsed.ledgers);
      telemetry.push(...parsed.telemetry);
      skippedLines += parsed.skippedLines;
    }
  }

  if (options.telemetryPath) {
    const raw = await fs.readFile(path.resolve(options.telemetryPath), 'utf8');
    const sliced = sliceTailLines(raw, options.tail);
    if (sliced.length > 0) {
      const parsed = parseMixedJsonl(sliced, normOpts);
      if (parsed.parseError) {
        throw new Error(`Failed parsing telemetry "${options.telemetryPath}": ${parsed.parseError}`);
      }
      ledgers.push(...parsed.ledgers);
      telemetry.push(...parsed.telemetry);
      skippedLines += parsed.skippedLines;
    }
  }

  const result = evaluateAbBenchmark(ledgers, telemetry);
  const output = options.json
    ? formatAbJsonReport({
        groupA: result.groupA,
        groupB: result.groupB,
        creuReductionPct: result.creuReductionPct,
        usageDeltaReductionPct: result.usageDeltaReductionPct,
        dedupStats: result.dedupStats,
      })
    : result.markdownReport;

  return {
    options,
    ledgersCount: ledgers.length,
    telemetryCount: telemetry.length,
    skippedLines,
    result,
    output,
  };
}

const isDirectRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  runAbBenchmarkCli(process.argv.slice(2))
    .then((res) => {
      process.stdout.write(`${res.output}\n`);
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`${msg}\n`);
      process.exitCode = 1;
    });
}
