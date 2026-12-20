import {execFile} from 'node:child_process';

export interface CliRunnerOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface CliRunnerResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CliRunner {
  exec(bin: string, args: readonly string[], opts?: CliRunnerOptions): Promise<CliRunnerResult>;
}

export interface RecordedCliCall {
  bin: string;
  args: string[];
  opts?: CliRunnerOptions;
}

export type MockCliResponder = (
  bin: string,
  args: readonly string[],
  opts?: CliRunnerOptions,
) => CliRunnerResult | Promise<CliRunnerResult>;

export class MockCliRunner implements CliRunner {
  readonly calls: RecordedCliCall[] = [];
  private readonly responder?: MockCliResponder;

  constructor(responder?: MockCliResponder) {
    this.responder = responder;
  }

  async exec(
    bin: string,
    args: readonly string[],
    opts?: CliRunnerOptions,
  ): Promise<CliRunnerResult> {
    this.calls.push({bin, args: [...args], opts});
    if (this.responder) {
      return this.responder(bin, args, opts);
    }
    return {code: 0, stdout: 'ok', stderr: ''};
  }
}

export interface NodeCliRunnerOptions {
  timeoutMs?: number;
  cwd?: string;
  env?: Record<string, string>;
}

/**
 * Production CliRunner backed by Node's `child_process.execFile`.
 * Handles Windows `.cmd`/`.bat` shell compatibility and enforces a bounded execution timeout.
 */
export class NodeCliRunner implements CliRunner {
  private readonly defaultTimeoutMs: number;
  private readonly defaultCwd?: string;
  private readonly defaultEnv?: Record<string, string>;

  constructor(options: NodeCliRunnerOptions = {}) {
    this.defaultTimeoutMs = options.timeoutMs ?? 30_000;
    this.defaultCwd = options.cwd;
    this.defaultEnv = options.env;
  }

  async exec(
    bin: string,
    args: readonly string[],
    opts?: CliRunnerOptions,
  ): Promise<CliRunnerResult> {
    const timeout = opts?.timeoutMs ?? this.defaultTimeoutMs;
    const cwd = opts?.cwd ?? this.defaultCwd;
    const mergedEnv =
      this.defaultEnv || opts?.env
        ? {...process.env, ...(this.defaultEnv ?? {}), ...(opts?.env ?? {})}
        : process.env;
    const lowerBin = bin.toLowerCase();
    const needsWinShell =
      process.platform === 'win32' && (lowerBin.endsWith('.cmd') || lowerBin.endsWith('.bat'));

    return new Promise<CliRunnerResult>((resolve) => {
      execFile(
        bin,
        [...args],
        {
          cwd,
          env: mergedEnv,
          timeout,
          windowsHide: true,
          shell: needsWinShell,
          maxBuffer: 4 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          const outText = typeof stdout === 'string' ? stdout : String(stdout ?? '');
          const errText = typeof stderr === 'string' ? stderr : String(stderr ?? '');

          if (!error) {
            resolve({code: 0, stdout: outText, stderr: errText});
            return;
          }

          const errObj = error as NodeJS.ErrnoException & {code?: number | string};
          const numericCode =
            typeof errObj.code === 'number' && Number.isInteger(errObj.code) ? errObj.code : 1;
          resolve({
            code: numericCode,
            stdout: outText,
            stderr: errText || error.message,
          });
        },
      );
    });
  }
}
