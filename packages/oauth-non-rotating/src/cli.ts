import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {DEFAULT_GOOGLE_OUTBOUND_CIDRS} from './cidr.ts';
import {createOAuthMcpServer} from './server.ts';

export interface OAuthCliOptions {
  port: number;
  host: string;
  upstream: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  staticRefreshToken?: string;
  tokenFile?: string;
  allowLocalhost: boolean;
  trustCloudflareHeader: boolean;
  allowedCidrs: string[];
}

export interface StartedOAuthMcpCli {
  server: Server;
  options: OAuthCliOptions;
  listenUrl: string;
}

export function parseOAuthCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): OAuthCliOptions {
  let port = 17900;
  let host = '127.0.0.1';
  let upstream = 'http://127.0.0.1:17881/mcp';
  let issuer = 'https://mcp.example.com';
  let clientId = env.HARNESS_OAUTH_CLIENT_ID ?? 'harness-mcp-client';
  let clientSecret = env.HARNESS_OAUTH_CLIENT_SECRET ?? 'harness-dev-secret';
  let staticRefreshToken = env.HARNESS_OAUTH_REFRESH_TOKEN;
  let tokenFile: string | undefined = '.harness/oauth-tokens.json';
  let allowLocalhost = false;
  let trustCloudflareHeader = true;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
        port = parsed;
      }
      i += 1;
    } else if (arg === '--host' && argv[i + 1]) {
      host = argv[i + 1];
      i += 1;
    } else if (arg === '--upstream' && argv[i + 1]) {
      upstream = argv[i + 1];
      i += 1;
    } else if (arg === '--issuer' && argv[i + 1]) {
      issuer = argv[i + 1];
      i += 1;
    } else if (arg === '--client-id' && argv[i + 1]) {
      clientId = argv[i + 1];
      i += 1;
    } else if (arg === '--client-secret' && argv[i + 1]) {
      clientSecret = argv[i + 1];
      i += 1;
    } else if (arg === '--static-refresh-token' && argv[i + 1]) {
      staticRefreshToken = argv[i + 1];
      i += 1;
    } else if (arg === '--token-file' && argv[i + 1]) {
      tokenFile = argv[i + 1];
      i += 1;
    } else if (arg === '--allow-localhost') {
      allowLocalhost = true;
    } else if (arg === '--no-trust-cloudflare') {
      trustCloudflareHeader = false;
    }
  }

  const allowedCidrs: string[] = [...DEFAULT_GOOGLE_OUTBOUND_CIDRS];
  if (allowLocalhost && !allowedCidrs.includes('127.0.0.1/32')) {
    allowedCidrs.push('127.0.0.1/32');
  }

  return {
    port,
    host,
    upstream,
    issuer,
    clientId,
    clientSecret,
    staticRefreshToken,
    tokenFile,
    allowLocalhost,
    trustCloudflareHeader,
    allowedCidrs,
  };
}

export async function startOAuthMcpCli(
  argv: readonly string[],
  fetchImpl?: typeof fetch,
): Promise<StartedOAuthMcpCli> {
  const options = parseOAuthCliArgs(argv);
  const server = createOAuthMcpServer({
    issuerUrl: options.issuer,
    staticClientId: options.clientId,
    staticClientSecret: options.clientSecret,
    staticRefreshToken: options.staticRefreshToken,
    allowedCidrs: options.allowedCidrs,
    trustCloudflareHeader: options.trustCloudflareHeader,
    upstreamMcpUrl: options.upstream,
    upstreamFetch: fetchImpl,
    tokenPersistPath: options.tokenFile,
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo | null;
  const boundPort = addr?.port ?? options.port;
  const listenUrl = `http://${options.host}:${boundPort}`;

  return {
    server,
    options,
    listenUrl,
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
      startOAuthMcpCli(process.argv.slice(2))
        .then(({listenUrl, options}) => {
          process.stdout.write(
            `OAuth 2.1 non-rotating MCP gateway listening at ${listenUrl} -> ${options.upstream} (cidrs=${options.allowedCidrs.length})\n`,
          );
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          process.stderr.write(`${msg}\n`);
          process.exitCode = 1;
        });
    }
  });
}
