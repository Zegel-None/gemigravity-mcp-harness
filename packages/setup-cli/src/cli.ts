import {generateWorkspaceInit, type SetupInitOptions, type WorkspaceInitResult} from './generators.ts';

export function parseSetupCliArgs(argv: readonly string[]): SetupInitOptions {
  let targetDir = '.harness-init';
  let tunnelHostname = 'mcp.harness.local';
  let dryRun = false;
  let proxyAddress = '127.0.0.1:7897';
  let harnessDir: string | undefined;
  let contextModeCli: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target-dir' && argv[i + 1]) {
      targetDir = argv[i + 1];
      i += 1;
    } else if (arg === '--tunnel-hostname' && argv[i + 1]) {
      tunnelHostname = argv[i + 1];
      i += 1;
    } else if (arg === '--proxy' && argv[i + 1]) {
      proxyAddress = argv[i + 1];
      i += 1;
    } else if (arg === '--harness-dir' && argv[i + 1]) {
      harnessDir = argv[i + 1];
      i += 1;
    } else if (arg === '--context-mode-cli' && argv[i + 1]) {
      contextModeCli = argv[i + 1];
      i += 1;
    } else if (arg === '--dry-run') {
      dryRun = true;
    }
  }

  return {
    targetDir,
    tunnelHostname,
    dryRun,
    proxyAddress,
    harnessDir,
    contextModeCli,
  };
}

export async function runSetupCli(argv: readonly string[]): Promise<WorkspaceInitResult> {
  const options = parseSetupCliArgs(argv);
  return generateWorkspaceInit(options);
}

if (
  typeof window === 'undefined' &&
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  typeof process.getBuiltinModule === 'function'
) {
  const pathMod = process.getBuiltinModule('node:path') as typeof import('node:path') | undefined;
  const urlMod = process.getBuiltinModule('node:url') as typeof import('node:url') | undefined;
  if (pathMod && urlMod) {
    const isDirectRun =
      pathMod.resolve(process.argv[1]) === pathMod.resolve(urlMod.fileURLToPath(import.meta.url));
    if (isDirectRun) {
      runSetupCli(process.argv.slice(2))
        .then((result) => {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          process.stderr.write(`${msg}\n`);
          process.exitCode = 1;
        });
    }
  }
}
