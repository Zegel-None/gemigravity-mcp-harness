import fs from 'node:fs/promises';
import path from 'node:path';
import {GATEWAY_SLOT1_TIMEOUT_MS, GOLDEN_FOUR_TOOLS, HOT_CACHE_TTL_SECONDS} from '@harness/shared-contracts';

export const DUAL_SLOT_PORTS = {
  slot1: 17881,
  slot2: 17882,
} as const;

export interface SetupInitOptions {
  targetDir: string;
  tunnelHostname?: string;
  dryRun?: boolean;
  proxyAddress?: string;
  oauthPort?: number;
  harnessDir?: string;
  contextModeCli?: string;
}

export interface GeneratedFileArtifact {
  relativePath: string;
  content: string;
}

export interface WorkspaceInitResult {
  targetDir: string;
  dryRun: boolean;
  writtenPaths: string[];
  artifacts: GeneratedFileArtifact[];
}

export function buildGatewaySlotConfig(
  slotNumber: 1 | 2,
  harnessDir = '.harness',
  contextModeCli?: string,
): string {
  const port = slotNumber === 1 ? DUAL_SLOT_PORTS.slot1 : DUAL_SLOT_PORTS.slot2;
  const slotKey = `dhs-slot-${slotNumber}`;
  const slotPrefix = `slot${slotNumber}`;
  const slotRoot = `_slots/${slotKey}`;
  const cleanHarnessDir = harnessDir.replace(/[\\/]+$/, '');
  const resolvedContextModeCli = contextModeCli ?? `${cleanHarnessDir}/node_modules/context-mode/cli.mjs`;
  const shimPath = `${cleanHarnessDir}/harness-stdio-shim.mjs`;
  const leanFsPath = `${cleanHarnessDir}/lean-fs-mcp.mjs`;
  const dataDir = `${cleanHarnessDir}/data/${slotPrefix}`;

  const config = {
    host: '127.0.0.1',
    port,
    healthEndpoint: ['/healthz'],
    mcpServers: {
      [slotKey]: {
        path: '/',
        outputTransport: 'streamableHttp',
        stateful: true,
        cors: true,
        requestTimeout: GATEWAY_SLOT1_TIMEOUT_MS,
        mcpServers: {
          ctx: {
            command: 'node',
            args: [
              shimPath,
              '--server-name',
              `${slotPrefix}-ctx`,
              '--dedup-ms',
              '5000',
              '--',
              'node',
              resolvedContextModeCli,
              'server',
              '--agent',
              'codex',
            ],
            cwd: slotRoot,
            env: {
              CONTEXT_MODE_DATA_DIR: dataDir,
            },
            tools: ['ctx_execute', 'ctx_search'],
          },
          fs: {
            command: 'node',
            args: [
              shimPath,
              '--server-name',
              `${slotPrefix}-fs`,
              '--dedup-ms',
              '5000',
              '--',
              'node',
              leanFsPath,
              slotRoot,
            ],
            cwd: slotRoot,
            env: {
              CONTEXT_MODE_DATA_DIR: dataDir,
            },
            tools: ['edit_file', 'write_file'],
          },
        },
      },
    },
  };

  return `${JSON.stringify(config, null, 2)}\n`;
}

export function buildEdgeWorkerScript(proxyAddress: string): string {
  return [
    '<#',
    '.SYNOPSIS',
    '  Single-monitor Microsoft Edge worker launcher for Harness Google Workbench.',
    '  Prevents background tab occlusion/throttling and optionally launches stealth watch-minimize.',
    '.EXAMPLE',
    `  ./start-worker-edge.ps1 -WatchMinimize -ProxyServer "${proxyAddress}"`,
    '#>',
    'param(',
    '  [switch]$WatchMinimize,',
    `  [string]$ProxyServer = "${proxyAddress}",`,
    '  [string]$Url = "https://gemini.google.com/app",',
    '  [string]$UserDataDir = "$PSScriptRoot\\.edge-worker-profile"',
    ')',
    '',
    '$edgeCandidates = @(',
    '  (Join-Path ${env:ProgramFiles(x86)} "Microsoft\\Edge\\Application\\msedge.exe"),',
    '  (Join-Path $env:ProgramFiles "Microsoft\\Edge\\Application\\msedge.exe"),',
    '  (Join-Path $env:LOCALAPPDATA "Microsoft\\Edge\\Application\\msedge.exe")',
    ')',
    '$edgePath = $edgeCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1',
    'if (-not $edgePath) {',
    '  throw "Microsoft Edge (msedge.exe) was not found in ProgramFiles(x86), ProgramFiles, or LocalAppData."',
    '}',
    '',
    '$edgeArgs = @(',
    '  "--user-data-dir=$UserDataDir",',
    '  "--disable-background-timer-throttling",',
    '  "--disable-renderer-backgrounding",',
    '  "--disable-backgrounding-occluded-windows",',
    '  "--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling",',
    '  "--no-first-run"',
    ')',
    '',
    'if (-not [string]::IsNullOrWhiteSpace($ProxyServer)) {',
    '  $edgeArgs += "--proxy-server=$ProxyServer"',
    '}',
    '',
    '$edgeArgs += $Url',
    'Write-Host "Launching Edge Worker -> $Url (WatchMinimize=$WatchMinimize, Proxy=$ProxyServer)"',
    'Start-Process -FilePath $edgePath -ArgumentList $edgeArgs',
    '',
    'if ($WatchMinimize) {',
    '  $stealthScript = "$PSScriptRoot\\stealth\\toggle-stealth-worker.py"',
    '  Start-Process -FilePath "py" -ArgumentList @("-3.14", $stealthScript, "watch-minimize") -WindowStyle Hidden',
    '}',
    '',
  ].join('\n');
}

function buildCloudflaredYaml(tunnelHostname: string, oauthPort: number): string {
  const sanitizedHost = tunnelHostname.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  return [
    '# Cloudflare Named Tunnel configuration for Harness Remote MCP OAuth 2.1 Gateway',
    'tunnel: harness-google-workbench',
    'credentials-file: ~/.cloudflared/harness-google-workbench.json',
    '',
    'ingress:',
    `  - hostname: ${sanitizedHost}`,
    `    service: http://127.0.0.1:${oauthPort}`,
    '    originRequest:',
    '      noTLSVerify: false',
    '      connectTimeout: 10s',
    '  - service: http_status:404',
    '',
  ].join('\n');
}

function buildQuickstartMarkdown(tunnelHostname: string, oauthPort: number, proxyAddress: string): string {
  return [
    '# Harness Google Workbench — Single-Monitor Quickstart',
    '',
    '## 1. Dual-Slot Isolated MCP Gateways (Golden 4 Tools + 5s Dedup Shim)',
    `- **Slot 1 (\`dhs-slot-1\`)**: \`127.0.0.1:${DUAL_SLOT_PORTS.slot1}\` -> \`gateway-slot1.json\` jailed to \`_slots/dhs-slot-1\``,
    `- **Slot 2 (\`dhs-slot-2\`)**: \`127.0.0.1:${DUAL_SLOT_PORTS.slot2}\` -> \`gateway-slot2.json\` jailed to \`_slots/dhs-slot-2\``,
    `- **Golden 4 Tools**: ${GOLDEN_FOUR_TOOLS.join(', ')}`,
    '',
    '## 2. Start Local Worker & Dispatcher (270s Hot Cache TTL)',
    '```powershell',
    `./start-worker-edge.ps1 -WatchMinimize -ProxyServer "${proxyAddress}"`,
    'bd --no-daemon create --title "Example sandbox task" --json',
    `py -3.14 bd_dispatcher.py --repo . --ttl-sec ${HOT_CACHE_TTL_SECONDS} --dry-run`,
    '```',
    '',
    '## 3. Expose OAuth 2.1 Remote MCP Gateway via Cloudflare Named Tunnel',
    '```bash',
    'cloudflared tunnel --config cloudflared-tunnel.yml run',
    '```',
    `- Public HTTPS Issuer: \`https://${tunnelHostname.replace(/^https?:\/\//i, '')}\` -> \`http://127.0.0.1:${oauthPort}\``,
    '- Security: PKCE S256 mandatory, DCR disabled (403), 7-range Google outbound CIDR allowlist, non-rotating `refresh_token`.',
    '',
    '## 4. Quota Guardrails',
    '- **Antigravity** and **GCP $40/$100 Credits** are permanently LOCKED from unattended auto-dispatch.',
    '- **Pool B (Web Ultra)** protects 60% (5h) and 75% (weekly) watermarks.',
    '- **Pool C (Third-Party CLI)** skips dispatch whenever monthly remaining quota <= 15%.',
    '',
  ].join('\n');
}

export function buildWorkspaceArtifacts(opts: SetupInitOptions): GeneratedFileArtifact[] {
  const tunnelHostname = (opts.tunnelHostname ?? 'mcp.harness.local').trim() || 'mcp.harness.local';
  const proxyAddress = opts.proxyAddress ?? '127.0.0.1:7897';
  const oauthPort = opts.oauthPort ?? 17900;
  const harnessDir = opts.harnessDir ?? '.harness';
  const contextModeCli = opts.contextModeCli ?? 'context-mode';

  return [
    {
      relativePath: 'gateway-slot1.json',
      content: buildGatewaySlotConfig(1, harnessDir, contextModeCli),
    },
    {
      relativePath: 'gateway-slot2.json',
      content: buildGatewaySlotConfig(2, harnessDir, contextModeCli),
    },
    {
      relativePath: 'start-worker-edge.ps1',
      content: buildEdgeWorkerScript(proxyAddress),
    },
    {
      relativePath: 'cloudflared-tunnel.yml',
      content: buildCloudflaredYaml(tunnelHostname, oauthPort),
    },
    {
      relativePath: 'QUICKSTART.md',
      content: buildQuickstartMarkdown(tunnelHostname, oauthPort, proxyAddress),
    },
  ];
}

/**
 * Generate all 5 single-monitor workbench configuration artifacts into `opts.targetDir`.
 * When `dryRun: true`, validates paths and returns all artifacts without writing to disk.
 */
export async function generateWorkspaceInit(opts: SetupInitOptions): Promise<WorkspaceInitResult> {
  const resolvedBase = path.resolve(opts.targetDir);
  const dryRun = opts.dryRun ?? false;
  const artifacts = buildWorkspaceArtifacts(opts);
  const writtenPaths: string[] = [];

  if (!dryRun) {
    await fs.mkdir(resolvedBase, {recursive: true});
  }

  for (const artifact of artifacts) {
    const fullPath = path.resolve(resolvedBase, artifact.relativePath);
    if (!fullPath.startsWith(resolvedBase + path.sep)) {
      throw new Error(`Path traversal rejected for artifact "${artifact.relativePath}"`);
    }
    if (!dryRun) {
      await fs.writeFile(fullPath, artifact.content, 'utf8');
      writtenPaths.push(fullPath);
    }
  }

  return {
    targetDir: resolvedBase,
    dryRun,
    writtenPaths,
    artifacts,
  };
}
