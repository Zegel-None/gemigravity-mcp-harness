import type {CliRunner} from './cli-runner.ts';

export const NOTEBOOK_MIN_SIZE_BYTES = 81_920; // 80 KB
export const NOTEBOOK_MAX_WORDS_PER_SOURCE = 500_000;
export const NOTEBOOK_SOURCE_CAPS = {
  ultra5x: 500,
  ultra20x: 600,
} as const;

export interface OffloadCandidateFile {
  path: string;
  sizeBytes: number;
  wordCount: number;
}

export interface NotebookOffloadResult {
  offloaded: string[];
  skippedLiveFiles: string[];
  rejectedOverCap: string[];
}

function isLiveOperationalFile(filePath: string): boolean {
  const normalized = filePath.replaceAll('\\', '/').toLowerCase();
  const base = normalized.split('/').pop() ?? '';
  if (base === 'handoff.md') {
    return true;
  }
  if (normalized.endsWith('.harness/tasks.json') || base === 'tasks.json') {
    return true;
  }
  if (normalized.includes('tool-telemetry.jsonl') || normalized.includes('token-ledger.jsonl')) {
    return true;
  }
  return false;
}

/**
 * Gemini Notebook (NotebookLM / nlm CLI) Static Knowledge Offloader.
 * Enforces L2 rule: NEVER syncs live HANDOFF.md or .harness/tasks.json.
 * Only offloads static documents > 81,920 bytes (80KB) and <= 500,000 words within 500/600 source cap.
 */
export class NotebookLmOffloader {
  private readonly cli: CliRunner;
  private readonly tier: 'ultra5x' | 'ultra20x';

  constructor(cli: CliRunner, tier: 'ultra5x' | 'ultra20x' = 'ultra5x') {
    this.cli = cli;
    this.tier = tier;
  }

  getSourceCap(): number {
    return NOTEBOOK_SOURCE_CAPS[this.tier];
  }

  async scanAndOffload(
    files: Array<OffloadCandidateFile>,
    currentSourceCount: number,
  ): Promise<NotebookOffloadResult> {
    const offloaded: string[] = [];
    const skippedLiveFiles: string[] = [];
    const rejectedOverCap: string[] = [];

    const cap = this.getSourceCap();
    let count = currentSourceCount;

    for (const file of files) {
      if (isLiveOperationalFile(file.path)) {
        skippedLiveFiles.push(file.path);
        continue;
      }

      if (file.sizeBytes <= NOTEBOOK_MIN_SIZE_BYTES) {
        continue;
      }

      if (file.wordCount > NOTEBOOK_MAX_WORDS_PER_SOURCE) {
        rejectedOverCap.push(file.path);
        continue;
      }

      if (count >= cap) {
        rejectedOverCap.push(file.path);
        continue;
      }

      const res = await this.cli.exec('nlm', ['source', 'add', '--file', file.path]);
      if (res.code === 0) {
        offloaded.push(file.path);
        count += 1;
      }
    }

    return {
      offloaded,
      skippedLiveFiles,
      rejectedOverCap,
    };
  }
}
