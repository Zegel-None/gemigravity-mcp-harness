import {describe, expect, it} from 'vitest';
import {createInitialHarnessTasksState} from '@harness/shared-contracts';
import {
  ColabOffloadRunner,
  DriveRcloneArchiver,
  EcosystemRouterEngine,
  GuardrailViolationError,
  MockCliRunner,
  NotebookLmOffloader,
  StitchDesignPipeline,
} from '../src/index.ts';

describe('M3 @harness/ultra-ecosystem-kit', () => {
  it('[M3-T1] DriveRcloneArchiver executes rclone copy followed by rclone check verification', async () => {
    const cli = new MockCliRunner();
    const archiver = new DriveRcloneArchiver(cli, 'gdrive-ultra:harness-archive', 30);

    const res = await archiver.archiveArtifacts([
      'logs/token-ledger.jsonl',
      'checkpoints/model-weights.bin',
    ]);
    expect(res.synced).toBe(2);
    expect(res.verified).toBe(true);
    expect(res.tierTb).toBe(30);
    expect(res.cmdLog).toHaveLength(4);
    expect(res.cmdLog[0].slice(0, 2)).toEqual(['rclone', 'copy']);
    expect(res.cmdLog[1].slice(0, 2)).toEqual(['rclone', 'check']);
    expect(res.cmdLog[2].slice(0, 2)).toEqual(['rclone', 'copy']);
    expect(res.cmdLog[3].slice(0, 2)).toEqual(['rclone', 'check']);
  });

  it('[M3-T2] NotebookLmOffloader offloads only >80KB static docs <=500k words, skips live files, and enforces 500/600 source caps', async () => {
    const cli = new MockCliRunner();
    const offloader5x = new NotebookLmOffloader(cli, 'ultra5x');

    const res5x = await offloader5x.scanAndOffload(
      [
        {path: 'HANDOFF.md', sizeBytes: 120_000, wordCount: 15_000},
        {path: '.harness/tasks.json', sizeBytes: 95_000, wordCount: 8_000},
        {path: 'docs/tiny-readme.md', sizeBytes: 24_000, wordCount: 3_000},
        {path: 'docs/frozen-spec-v1.md', sizeBytes: 150_000, wordCount: 25_000},
        {path: 'docs/over-500k-words.md', sizeBytes: 900_000, wordCount: 510_000},
        {path: 'docs/overflow-source.md', sizeBytes: 120_000, wordCount: 12_000},
      ],
      499,
    );

    expect(res5x.skippedLiveFiles).toEqual(['HANDOFF.md', '.harness/tasks.json']);
    expect(res5x.offloaded).toEqual(['docs/frozen-spec-v1.md']);
    expect(res5x.rejectedOverCap).toEqual(['docs/over-500k-words.md', 'docs/overflow-source.md']);

    // Verify 20x tier allows up to 600 sources
    const offloader20x = new NotebookLmOffloader(new MockCliRunner(), 'ultra20x');
    expect(offloader20x.getSourceCap()).toBe(600);
    const res20x = await offloader20x.scanAndOffload(
      [{path: 'docs/spec-600.md', sizeBytes: 100_000, wordCount: 10_000}],
      599,
    );
    expect(res20x.offloaded).toEqual(['docs/spec-600.md']);
  });

  it('[M3-T3] StitchDesignPipeline validates required 3 DESIGN.md sections and builds export commands', () => {
    const stitch = new StitchDesignPipeline();
    const validMd = [
      '# DESIGN.md',
      '## Color & Typography Tokens',
      '- Canvas #020617, Plus Jakarta Sans + JetBrains Mono',
      '## Layout Skeleton',
      '- 1440px sidebar + main grid',
      '## Component Constraints',
      '- Zero pill enclosures, single-elevation surfaces',
    ].join('\n');

    expect(stitch.validateDesignMd(validMd)).toEqual({valid: true, missingSections: []});

    const incompleteMd = '# DESIGN.md\n## Color Palette\n- Slate 950\n';
    const invalidCheck = stitch.validateDesignMd(incompleteMd);
    expect(invalidCheck.valid).toBe(false);
    expect(invalidCheck.missingSections).toContain('Layout Skeleton');
    expect(invalidCheck.missingSections).toContain('Component Constraints');

    expect(stitch.buildExportCommand('design-md', 'https://example.com')).toEqual([
      'npx',
      '@google/stitch',
      'extract-design-md',
      '--target',
      'https://example.com',
      '--out',
      'DESIGN.md',
    ]);
  });

  it('[M3-T4] ColabOffloadRunner verifies auto-teardown and blocks jobs exceeding 1000/2000 CU cap', async () => {
    const cli = new MockCliRunner();
    const runner = new ColabOffloadRunner(cli, 1000);

    const okRes = await runner.runEphemeralJob({
      scriptPath: 'scripts/run_ocr_batch.py',
      gpu: 'L4',
      estHours: 4,
      usedCu: 200,
    });
    expect(okRes.estCuBurn).toBe(6);
    expect(okRes.autoTeardownVerified).toBe(true);
    expect(okRes.command).toContain('--auto-terminate');

    await expect(
      runner.runEphemeralJob({
        scriptPath: 'scripts/heavy_finetune.py',
        gpu: 'A100',
        estHours: 20, // 130 CU
        usedCu: 900, // 900 + 130 > 1000
      }),
    ).rejects.toThrow(/CU budget exceeded/i);
  });

  it('[M3-T5] EcosystemRouterEngine throws GuardrailViolationError on L2 blacklist & locked pools, skips Pool C <=15%, and runs doctor', () => {
    const router = new EcosystemRouterEngine();

    for (const forbidden of [
      'Jules',
      'Project Mariner',
      'Tabletop',
      'Google Edge Eloquence',
      'Google Keep',
    ]) {
      expect(() => router.assertNotBlacklisted(forbidden)).toThrow(GuardrailViolationError);
    }

    const pools = createInitialHarnessTasksState().pools;

    // Hard-reject auto-dispatch to locked pools
    expect(() => router.resolveRoute('antigravity', pools)).toThrow(GuardrailViolationError);
    expect(() => router.resolveRoute('gcpCreditsUsd', pools)).toThrow(GuardrailViolationError);

    // Pool C <= 15% skipped automatically when Pool A & B unavailable
    const constrainedPools: typeof pools = {
      ...pools,
      buildPoolA: {rpdRemainingPct: 0, newAppLimitHit: true},
      webUltraPoolB: {
        remaining5hPct: 50,
        remainingWeeklyPct: 70,
        soloProtect5h: 60,
        soloProtectWeekly: 75,
      },
      cliPoolC: {
        ...pools.cliPoolC,
        remainingMonthlyPct: 15,
      },
    };
    const route = router.resolveRoute('code-new-module', constrainedPools);
    expect(route.poolCSkipped).toBe(true);
    expect(route.selectedTarget).toContain('MANUAL_HOLD');
    expect(route.warnings.some((w) => w.includes('Pool C skipped'))).toBe(true);

    // Doctor check: optional cloudflared does not make doctor unhealthy
    const healthyDoc = router.doctor(['node', 'bd', 'rg', 'rclone', 'nlm', 'colab', 'cloudflared']);
    expect(healthyDoc.healthy).toBe(true);
    const healthyWithoutCloudflared = router.doctor(['node', 'bd', 'rg', 'rclone', 'nlm', 'colab']);
    expect(healthyWithoutCloudflared.healthy).toBe(true);
    const missingDoc = router.doctor(['node', 'rg']);
    expect(missingDoc.healthy).toBe(false);
  });

  it('[M3-T6] NodeCliRunner executes real Node child processes and returns structured exit code/stdout/stderr', async () => {
    const {NodeCliRunner} = await import('../src/index.ts');
    const runner = new NodeCliRunner({timeoutMs: 10_000});

    const okRes = await runner.exec(process.execPath, ['-e', 'process.stdout.write("hello-runner")']);
    expect(okRes.code).toBe(0);
    expect(okRes.stdout).toBe('hello-runner');

    const failRes = await runner.exec(process.execPath, [
      '-e',
      'process.stderr.write("boom"); process.exit(2);',
    ]);
    expect(failRes.code).toBe(2);
    expect(failRes.stderr).toContain('boom');
  });

  it('[M3-T7] blocks google-vids and notebooklm-mcp in L2 blacklist and parses local ecosystem-doctor.mjs --json output', async () => {
    const {parseLocalDoctorJson, runLocalEcosystemDoctor} = await import('../src/index.ts');
    const router = new EcosystemRouterEngine();

    expect(() => router.assertNotBlacklisted('google-vids')).toThrow(GuardrailViolationError);
    expect(() => router.assertNotBlacklisted('notebooklm-mcp')).toThrow(GuardrailViolationError);

    const sampleDoctorPayload = {
      ok: true,
      schemaVersion: 1,
      summary: {
        total: 3,
        ready: 2,
        dormant_installed: 1,
        missing_optional: 0,
      },
      checks: [
        {id: 'rclone', category: 'storage', status: 'ready', target: 'rclone.exe', detail: 'v1.68'},
        {id: 'nlm', category: 'offload', status: 'ready', target: 'nlm.exe', detail: 'ok'},
        {
          id: 'antigravity-flow',
          category: 'media',
          status: 'dormant_installed',
          target: 'plugins/antigravity-flow',
          detail: 'dormant',
        },
      ],
    };

    const parsed = parseLocalDoctorJson(JSON.stringify(sampleDoctorPayload));
    expect(parsed.ok).toBe(true);
    expect(parsed.summary).toEqual({
      total: 3,
      ready: 2,
      dormant_installed: 1,
      missing_optional: 0,
    });
    expect(parsed.checks).toHaveLength(3);

    const mockCli = new MockCliRunner(() => ({
      code: 0,
      stdout: JSON.stringify(sampleDoctorPayload),
      stderr: '',
    }));
    const runRes = await runLocalEcosystemDoctor(mockCli, 'local-runtime/ecosystem/ecosystem-doctor.mjs');
    expect(runRes.ok).toBe(true);
    expect(mockCli.calls[0]).toEqual({
      bin: 'node',
      args: ['local-runtime/ecosystem/ecosystem-doctor.mjs', '--json'],
      opts: undefined,
    });
  });
});
