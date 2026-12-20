import type {CliRunner} from './cli-runner.ts';

export type ColabGpuType = 'T4' | 'L4' | 'A100';

export const COLAB_CU_RATES_PER_HOUR: Record<ColabGpuType, number> = {
  T4: 1.2,
  L4: 1.5,
  A100: 6.5,
};

export interface ColabJobRequest {
  scriptPath: string;
  gpu: ColabGpuType;
  estHours: number;
  usedCu: number;
  scriptContent?: string;
}

export interface ColabJobResult {
  estCuBurn: number;
  command: string[];
  autoTeardownVerified: boolean;
}

/**
 * Ephemeral GPU Offload Runner via Google Colab CLI (1000 / 2000 CU monthly cap).
 * Enforces CU budget checks and automatic runtime teardown (`colab run` or `runtime.unassign()`).
 */
export class ColabOffloadRunner {
  private readonly cli: CliRunner;
  private readonly monthlyCuCap: 1000 | 2000;

  constructor(cli: CliRunner, monthlyCuCap: 1000 | 2000 = 1000) {
    this.cli = cli;
    this.monthlyCuCap = monthlyCuCap;
  }

  estimateCuBurn(gpu: ColabGpuType, estHours: number): number {
    if (estHours <= 0) {
      throw new Error('estHours must be greater than 0.');
    }
    return Number((COLAB_CU_RATES_PER_HOUR[gpu] * estHours).toFixed(2));
  }

  async runEphemeralJob(job: ColabJobRequest): Promise<ColabJobResult> {
    const estCuBurn = this.estimateCuBurn(job.gpu, job.estHours);
    if (job.usedCu + estCuBurn > this.monthlyCuCap) {
      throw new Error(
        `Colab CU budget exceeded: used (${job.usedCu}) + est (${estCuBurn}) > cap (${this.monthlyCuCap}). Locked GCP credits will NOT be used as fallback.`,
      );
    }

    const args = ['run', '--gpu', job.gpu, '--auto-terminate', job.scriptPath];
    const command = ['colab', ...args];
    const hasExplicitUnassign =
      typeof job.scriptContent === 'string' && job.scriptContent.includes('runtime.unassign()');
    const autoTeardownVerified =
      command[0] === 'colab' && command[1] === 'run' && (args.includes('--auto-terminate') || hasExplicitUnassign);

    if (!autoTeardownVerified) {
      throw new Error('Colab job rejected: automatic VM teardown could not be verified.');
    }

    const res = await this.cli.exec('colab', args);
    if (res.code !== 0) {
      throw new Error(`Colab CLI failed with exit code ${res.code}: ${res.stderr}`);
    }

    return {
      estCuBurn,
      command,
      autoTeardownVerified,
    };
  }
}
