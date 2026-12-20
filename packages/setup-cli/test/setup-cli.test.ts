import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {GOLDEN_FOUR_TOOLS} from '@harness/shared-contracts';
import {
  buildWorkspaceArtifacts,
  generateWorkspaceInit,
  parseSetupCliArgs,
  runSetupCli,
} from '../src/index.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, {recursive: true, force: true});
    }
  }
});

interface SupergatewaySlotConfig {
  host: string;
  port: number;
  healthEndpoint: string[];
  mcpServers: Record<
    string,
    {
      path: string;
      outputTransport: string;
      stateful: boolean;
      cors: boolean;
      requestTimeout: number;
      mcpServers: {
        ctx: {command: string; args: string[]; tools: string[]};
        fs: {command: string; args: string[]; tools: string[]};
      };
    }
  >;
}

describe('M5 @harness/setup-cli', () => {
  it('[M5-T1] generates real supergateway v4.5.0 dual-slot configs (17881/17882), positional lean-fs-mcp args without --root, and Edge worker script without --start-minimized', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-init-test-'));
    tempDirs.push(tmpDir);

    // 1) dry-run writes 0 files while returning all 5 artifacts
    const dryRes = await runSetupCli([
      '--target-dir',
      tmpDir,
      '--tunnel-hostname',
      'mcp.ultra-workbench.dev',
      '--dry-run',
    ]);
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.writtenPaths).toHaveLength(0);
    expect(dryRes.artifacts).toHaveLength(5);

    // 2) actual write into temporary directory
    const parsed = parseSetupCliArgs([
      '--target-dir',
      tmpDir,
      '--tunnel-hostname',
      'mcp.ultra-workbench.dev',
    ]);
    const writeRes = await generateWorkspaceInit(parsed);
    expect(writeRes.writtenPaths).toHaveLength(5);

    const slot1 = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'gateway-slot1.json'), 'utf8'),
    ) as SupergatewaySlotConfig;
    const slot2 = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'gateway-slot2.json'), 'utf8'),
    ) as SupergatewaySlotConfig;

    expect(slot1.host).toBe('127.0.0.1');
    expect(slot1.port).toBe(17881);
    expect(slot1.healthEndpoint).toEqual(['/healthz']);
    expect(slot2.port).toBe(17882);

    const s1 = slot1.mcpServers['dhs-slot-1'];
    const s2 = slot2.mcpServers['dhs-slot-2'];
    expect(s1.path).toBe('/');
    expect(s1.outputTransport).toBe('streamableHttp');
    expect(s1.stateful).toBe(true);
    expect(s1.cors).toBe(true);
    expect(s1.requestTimeout).toBe(90000);

    // ctx sub-server
    expect(s1.mcpServers.ctx.tools).toEqual(['ctx_execute', 'ctx_search']);
    expect(s1.mcpServers.ctx.args.join(' ')).toContain(
      '--server-name slot1-ctx --dedup-ms 5000 -- node',
    );
    expect(s1.mcpServers.ctx.args.slice(-3)).toEqual(['server', '--agent', 'codex']);

    // fs sub-server: positional slotRoot, NEVER --root
    expect(s1.mcpServers.fs.tools).toEqual(['edit_file', 'write_file']);
    expect(s1.mcpServers.fs.args).not.toContain('--root');
    expect(s1.mcpServers.fs.args.at(-1)).toBe('_slots/dhs-slot-1');
    expect(s1.mcpServers.fs.args.join(' ')).toContain(
      '--server-name slot1-fs --dedup-ms 5000 -- node .harness/lean-fs-mcp.mjs _slots/dhs-slot-1',
    );
    expect(s2.mcpServers.fs.args).not.toContain('--root');
    expect(s2.mcpServers.fs.args.at(-1)).toBe('_slots/dhs-slot-2');

    // Edge worker PowerShell script alignment
    const ps1 = await fs.readFile(path.join(tmpDir, 'start-worker-edge.ps1'), 'utf8');
    expect(ps1).toContain('-WatchMinimize');
    expect(ps1).toContain('ProgramFiles(x86)');
    expect(ps1).toContain('$env:ProgramFiles');
    expect(ps1).toContain('$env:LOCALAPPDATA');
    expect(ps1).toContain('https://gemini.google.com/app');
    expect(ps1).toContain('--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling');
    expect(ps1).not.toContain('--start-minimized');
    expect(ps1).toContain('toggle-stealth-worker.py');
    expect(ps1).toContain('watch-minimize');
    expect(ps1).toContain('-WindowStyle Hidden');

    const tunnelYml = await fs.readFile(path.join(tmpDir, 'cloudflared-tunnel.yml'), 'utf8');
    expect(tunnelYml).toContain('hostname: mcp.ultra-workbench.dev');
    expect(tunnelYml).toContain('http_status:404');

    const quickstart = await fs.readFile(path.join(tmpDir, 'QUICKSTART.md'), 'utf8');
    expect(quickstart).toContain('17881');
    expect(quickstart).toContain('17882');
    expect(quickstart).toContain('write_file');
  });

  it('[M5-T2] defaults missing tunnelHostname safely and aligns GOLDEN_FOUR_TOOLS to real 4 tools', () => {
    expect([...GOLDEN_FOUR_TOOLS]).toEqual([
      'ctx_execute',
      'ctx_search',
      'edit_file',
      'write_file',
    ]);

    const artifacts = buildWorkspaceArtifacts({targetDir: '.harness-init'});
    const tunnelYml = artifacts.find((a) => a.relativePath === 'cloudflared-tunnel.yml')?.content ?? '';
    expect(tunnelYml).toContain('hostname: mcp.harness.local');
  });
});
