import path from 'node:path';
import type {CliRunner} from './cli-runner.ts';

export interface ArchiveArtifactsResult {
  synced: number;
  verified: boolean;
  cmdLog: string[][];
  tierTb: 20 | 30;
}

/**
 * L1 Asynchronous Cold Archive over Google One 20TB / 30TB Drive via rclone.
 * Always performs `rclone copy` followed by `rclone check` bidirectional verification.
 */
export class DriveRcloneArchiver {
  private readonly cli: CliRunner;
  private readonly remoteRoot: string;
  private readonly tierTb: 20 | 30;

  constructor(cli: CliRunner, remoteRoot: string, tierTb: 20 | 30 = 20) {
    this.cli = cli;
    this.remoteRoot = remoteRoot.replace(/\/+$/, '');
    this.tierTb = tierTb;
  }

  async archiveArtifacts(paths: string[], dryRun = false): Promise<ArchiveArtifactsResult> {
    const cmdLog: string[][] = [];
    let synced = 0;
    let allVerified = true;

    for (const localPath of paths) {
      const normalized = localPath.trim();
      if (!normalized) {
        continue;
      }
      const leaf = path.basename(normalized);
      const remoteTarget = `${this.remoteRoot}/${leaf}`;

      const copyArgs = ['copy', normalized, remoteTarget, '--checksum'];
      if (dryRun) {
        copyArgs.push('--dry-run');
      }
      cmdLog.push(['rclone', ...copyArgs]);
      const copyRes = await this.cli.exec('rclone', copyArgs);
      if (copyRes.code !== 0) {
        allVerified = false;
        continue;
      }

      const checkArgs = ['check', normalized, remoteTarget, '--one-way'];
      if (dryRun) {
        checkArgs.push('--dry-run');
      }
      cmdLog.push(['rclone', ...checkArgs]);
      const checkRes = await this.cli.exec('rclone', checkArgs);
      if (checkRes.code === 0) {
        synced += 1;
      } else {
        allVerified = false;
      }
    }

    return {
      synced,
      verified: allVerified && synced === paths.filter((p) => p.trim().length > 0).length,
      cmdLog,
      tierTb: this.tierTb,
    };
  }
}
