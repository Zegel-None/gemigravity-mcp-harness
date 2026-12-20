import {GoogleOAuthTokenProvider, type GoogleAuthStatus} from './auth.ts';
import {validateAndRunGasDeadMansSwitch} from './gas-validator.ts';

export interface GoogleBridgeCliOptions {
  dryRunGas: boolean;
  checkAuth: boolean;
  credentialsFilePath?: string;
  alertRecipient: string;
}

export interface GoogleBridgeCliResult {
  ok: boolean;
  gasDryRun?: {
    ok: boolean;
    maxStaleMinutes: number;
    freshAlerted: boolean;
    staleAlerted: boolean;
  };
  authStatus?: GoogleAuthStatus;
  output: string;
}

export function parseGoogleBridgeCliArgs(argv: readonly string[]): GoogleBridgeCliOptions {
  let dryRunGas = false;
  let checkAuth = false;
  let credentialsFilePath: string | undefined;
  let alertRecipient = 'ops@example.com';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run-gas') {
      dryRunGas = true;
    } else if (arg === '--check-auth') {
      checkAuth = true;
    } else if (arg === '--credentials-file' && argv[i + 1]) {
      credentialsFilePath = argv[i + 1];
      i += 1;
    } else if (arg === '--alert-recipient' && argv[i + 1]) {
      alertRecipient = argv[i + 1];
      i += 1;
    }
  }

  if (!dryRunGas && !checkAuth) {
    checkAuth = true;
  }

  return {
    dryRunGas,
    checkAuth,
    credentialsFilePath,
    alertRecipient,
  };
}

export async function runGoogleBridgeCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<GoogleBridgeCliResult> {
  const options = parseGoogleBridgeCliArgs(argv);
  const result: Omit<GoogleBridgeCliResult, 'output'> = {ok: true};

  if (options.dryRunGas) {
    const baseIso = '2026-12-20T04:00:00.000Z';
    const baseMs = Date.parse(baseIso);
    const fresh = validateAndRunGasDeadMansSwitch({
      heartbeatIso: baseIso,
      nowMs: baseMs + 40 * 60_000,
      alertRecipient: options.alertRecipient,
    });
    const stale = validateAndRunGasDeadMansSwitch({
      heartbeatIso: baseIso,
      nowMs: baseMs + 41 * 60_000,
      alertRecipient: options.alertRecipient,
    });
    const gasOk =
      fresh.maxStaleMinutes === 40 &&
      fresh.alerted === false &&
      stale.alerted === true &&
      stale.sentEmails.length === 1;
    result.gasDryRun = {
      ok: gasOk,
      maxStaleMinutes: fresh.maxStaleMinutes,
      freshAlerted: fresh.alerted,
      staleAlerted: stale.alerted,
    };
    if (!gasOk) {
      result.ok = false;
    }
  }

  if (options.checkAuth) {
    const provider = new GoogleOAuthTokenProvider({
      credentialsFilePath: options.credentialsFilePath,
      env,
    });
    const authStatus = provider.getAuthStatus();
    result.authStatus = authStatus;
    if (!authStatus.ready) {
      result.ok = false;
    }
  }

  const output = JSON.stringify(result, null, 2);
  return {
    ...result,
    output,
  };
}

if (
  typeof window === 'undefined' &&
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string'
) {
  void Promise.all([import('node:path'), import('node:url')]).then(([pathMod, urlMod]) => {
    const isDirectRun =
      pathMod.resolve(process.argv[1]) === pathMod.resolve(urlMod.fileURLToPath(import.meta.url));
    if (isDirectRun) {
      runGoogleBridgeCli(process.argv.slice(2))
        .then((res) => {
          process.stdout.write(`${res.output}\n`);
          if (!res.ok) {
            process.exitCode = 1;
          }
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          process.stderr.write(`${msg}\n`);
          process.exitCode = 1;
        });
    }
  });
}
