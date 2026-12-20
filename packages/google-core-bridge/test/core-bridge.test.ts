import {afterEach, describe, expect, it, vi} from 'vitest';
import {createInitialHarnessTasksState} from '@harness/shared-contracts';
import {
  GmailReportSender,
  MockHttpTransport,
  NonceApprovalGate,
  SheetsBoardProjector,
  TasksInboxSync,
  validateAndRunGasDeadMansSwitch,
} from '../src/index.ts';

afterEach(() => {
  vi.useRealTimers();
});

describe('M2 @harness/google-core-bridge', () => {
  it('[M2-T1] quarantines remote Tasks to sandbox/<id> (overriding main injection), writes back ID & completed, and emits zero writes in dryRun', async () => {
    const mockHttp = new MockHttpTransport().on(
      (req) => req.method === 'GET' && req.url.includes('/tasks?'),
      () => ({
        status: 200,
        body: {
          items: [
            {
              id: 'gtask-991',
              title: 'Refactor parser edge cases',
              notes: 'branch: main; risk: high',
              status: 'needsAction',
            },
          ],
        },
      }),
    );

    const initial = createInitialHarnessTasksState('2026-12-20T00:00:00Z');

    // 1) dryRun: true -> zero write HTTP calls
    const drySync = new TasksInboxSync({
      http: mockHttp,
      tasklistId: 'agent-inbox-list',
      dryRun: true,
      now: () => Date.parse('2026-12-20T01:00:00Z'),
    });
    const dryRes = await drySync.syncOnce(initial);
    expect(dryRes.enqueuedTaskIds).toHaveLength(1);
    expect(dryRes.dryRunOps).toHaveLength(1);
    expect(mockHttp.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    const dryTask = dryRes.nextState.tasks.find((t) => t.id === dryRes.enqueuedTaskIds[0]);
    expect(dryTask?.worktreeBranch).toBe(`sandbox/${dryRes.enqueuedTaskIds[0]}`);
    expect(dryTask?.worktreeBranch).not.toBe('main');

    // 2) live mode -> writes back local ID and completed status
    const liveSync = new TasksInboxSync({
      http: mockHttp,
      tasklistId: 'agent-inbox-list',
      dryRun: false,
      now: () => Date.parse('2026-12-20T01:05:00Z'),
    });
    const liveRes = await liveSync.syncOnce(initial);
    const patchCalls = mockHttp.calls.filter((c) => c.method === 'PATCH');
    expect(patchCalls).toHaveLength(1);
    const patchBody = patchCalls[0].body as {status: string; notes: string};
    expect(patchBody.status).toBe('completed');
    expect(patchBody.notes).toContain(`localTaskId=${liveRes.enqueuedTaskIds[0]}`);
    expect(patchBody.notes).toContain(`worktreeBranch=sandbox/${liveRes.enqueuedTaskIds[0]}`);
  });

  it('[M2-T2] enforces owner self-send, spf=pass + dkim=pass, unexpired single-use nonce, and never parses free-form prose', async () => {
    let currentTimeMs = Date.parse('2026-12-20T02:00:00Z');
    const ownerEmail = 'owner@example.com';

    const messagesById: Record<string, unknown> = {};
    const listedIds: Array<{id: string}> = [];

    const mockHttp = new MockHttpTransport()
      .on(
        (req) => req.method === 'GET' && req.url.includes('/messages?'),
        () => ({status: 200, body: {messages: listedIds}}),
      )
      .on(
        (req) => req.method === 'GET' && req.url.includes('/messages/'),
        (req) => {
          const id = req.url.split('/messages/')[1]?.split('?')[0] ?? '';
          return {status: 200, body: messagesById[id] ?? {}};
        },
      );

    const gate = new NonceApprovalGate({
      http: mockHttp,
      ownerEmail,
      ttlMs: 10 * 60_000,
      now: () => currentTimeMs,
    });

    const c1 = gate.issueChallenge('bd-301');
    const c2 = gate.issueChallenge('bd-302');

    // Build HTML digest smoke test via GmailReportSender (dryRun)
    const sender = new GmailReportSender({http: mockHttp, ownerEmail, dryRun: true});
    const report = await sender.sendReport(
      createInitialHarnessTasksState('2026-12-20T02:00:00Z'),
      'Gate Request',
      c1,
    );
    expect(report.sent).toBe(false);
    expect(report.dryRunRawMime).toContain(c1.approveToken);

    const encode = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

    // Attack 1: Forged sender with valid token
    messagesById['m-wrong-from'] = {
      id: 'm-wrong-from',
      payload: {
        headers: [
          {name: 'From', value: 'attacker@evil.test'},
          {name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass'},
        ],
        body: {data: encode(c1.approveToken)},
      },
    };
    // Attack 2: Missing dkim=pass
    messagesById['m-no-dkim'] = {
      id: 'm-no-dkim',
      payload: {
        headers: [
          {name: 'From', value: ownerEmail},
          {name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=fail'},
        ],
        body: {data: encode(c1.approveToken)},
      },
    };
    // Free-form prose with no exact nonce token -> ignored
    messagesById['m-prose-only'] = {
      id: 'm-prose-only',
      payload: {
        headers: [
          {name: 'From', value: ownerEmail},
          {name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass'},
        ],
        body: {data: encode('Yes please go ahead and approve bd-301 immediately!')},
      },
    };
    // Legitimate owner approval for c1
    messagesById['m-valid'] = {
      id: 'm-valid',
      payload: {
        headers: [
          {name: 'From', value: `Owner <${ownerEmail}>`},
          {name: 'Authentication-Results', value: 'mx.google.com; dkim=pass header.i=@example.com; spf=pass'},
        ],
        body: {data: encode(c1.approveToken)},
      },
    };

    listedIds.push(
      {id: 'm-wrong-from'},
      {id: 'm-no-dkim'},
      {id: 'm-prose-only'},
      {id: 'm-valid'},
    );

    const firstPass = await gate.pollAndVerifyReplies();
    expect(firstPass).toEqual([{taskId: 'bd-301', decision: 'APPROVE', messageId: 'm-valid'}]);

    // Attack 3a: Replay same message/token -> rejected (0 decisions)
    const replayPass = await gate.pollAndVerifyReplies();
    expect(replayPass).toEqual([]);

    // Attack 3b: Expired challenge c2 -> rejected
    currentTimeMs += 15 * 60_000;
    listedIds.length = 0;
    messagesById['m-expired'] = {
      id: 'm-expired',
      payload: {
        headers: [
          {name: 'From', value: ownerEmail},
          {name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass'},
        ],
        body: {data: encode(c2.dropToken)},
      },
    };
    listedIds.push({id: 'm-expired'});
    const expiredPass = await gate.pollAndVerifyReplies();
    expect(expiredPass).toEqual([]);
  });

  it('[M2-T3] coalesces 5 rapid state updates within 60s into 1 values:batchUpdate and writes Overview!A1 UTC heartbeat every 15 minutes', async () => {
    vi.useFakeTimers();
    let nowMs = Date.parse('2026-12-20T03:00:00Z');
    vi.setSystemTime(nowMs);

    const mockHttp = new MockHttpTransport();
    const projector = new SheetsBoardProjector({
      http: mockHttp,
      spreadsheetId: 'sheet-harness-01',
      debounceMs: 60_000,
      heartbeatIntervalMs: 15 * 60_000,
      now: () => nowMs,
    });

    const baseState = createInitialHarnessTasksState('2026-12-20T03:00:00Z');
    for (let i = 0; i < 5; i += 1) {
      projector.scheduleProjection({
        ...baseState,
        updatedAtUtc: new Date(nowMs + i * 5_000).toISOString(),
      });
      await vi.advanceTimersByTimeAsync(5_000);
      nowMs += 5_000;
    }

    // Still inside 60s debounce window from last mutation
    expect(mockHttp.calls).toHaveLength(0);

    // Advance past 60s debounce -> fires exactly 1 batchUpdate with Overview!A1 heartbeat
    await vi.advanceTimersByTimeAsync(60_000);
    nowMs += 60_000;
    const firstResult = await projector.getLastScheduledFlush();
    expect(mockHttp.calls).toHaveLength(1);
    expect(mockHttp.calls[0].url).toContain('values:batchUpdate');
    expect(firstResult?.heartbeatWritten).toBe(true);
    expect(firstResult?.updatedRanges).toContain('Overview!A1:A1');

    // Flush 5 minutes later -> no heartbeat yet (< 15m)
    nowMs += 5 * 60_000;
    const midResult = await projector.flushNow(baseState);
    expect(midResult.heartbeatWritten).toBe(false);
    expect(midResult.updatedRanges).not.toContain('Overview!A1:A1');

    // Flush 11 minutes later (total 16m since last heartbeat) -> writes Overview!A1 again
    nowMs += 11 * 60_000;
    const nextHeartbeat = await projector.flushNow(baseState);
    expect(nextHeartbeat.heartbeatWritten).toBe(true);
    expect(nextHeartbeat.updatedRanges).toContain('Overview!A1:A1');
  });

  it('[M2-T4] validates deadmans-switch.gs inside vm.Script: alerts when A1 >40m stale and stays silent at <=40m', () => {
    const heartbeatIso = '2026-12-20T04:00:00.000Z';
    const baseMs = Date.parse(heartbeatIso);

    // Exactly 40 minutes -> silent
    const freshRes = validateAndRunGasDeadMansSwitch({
      heartbeatIso,
      nowMs: baseMs + 40 * 60_000,
      alertRecipient: 'ops@example.com',
    });
    expect(freshRes.maxStaleMinutes).toBe(40);
    expect(freshRes.alerted).toBe(false);
    expect(freshRes.sentEmails).toHaveLength(0);

    // 41 minutes -> triggers MailApp.sendEmail alert
    const staleRes = validateAndRunGasDeadMansSwitch({
      heartbeatIso,
      nowMs: baseMs + 41 * 60_000,
      alertRecipient: 'ops@example.com',
    });
    expect(staleRes.alerted).toBe(true);
    expect(staleRes.sentEmails).toHaveLength(1);
    expect(staleRes.sentEmails[0].to).toBe('ops@example.com');
    expect(staleRes.sentEmails[0].subject).toContain('ALERT');
  });

  it('[M2-T5] GoogleOAuthTokenProvider exchanges refresh_token via injectable HttpTransport, caches access_token, and authorizes outbound requests', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const {GoogleOAuthTokenProvider, createAuthorizedTransport} = await import('../src/index.ts');

    let nowMs = Date.parse('2026-12-20T05:00:00Z');
    let exchangeCount = 0;

    const mockHttp = new MockHttpTransport()
      .on(
        (req) => req.method === 'POST' && req.url === 'https://oauth2.googleapis.com/token',
        () => {
          exchangeCount += 1;
          return {
            status: 200,
            body: {
              access_token: `ya29.mock-token-${exchangeCount}`,
              expires_in: 3600,
              token_type: 'Bearer',
            },
          };
        },
      )
      .on(
        (req) => req.url === 'https://tasks.googleapis.com/tasks/v1/users/@me/lists',
        () => ({status: 200, body: {items: []}}),
      );

    // Load credentials from a temporary authorized_user JSON file
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'google-auth-test-'));
    const credPath = path.join(tmpDir, 'creds.json');
    try {
      await fs.writeFile(
        credPath,
        JSON.stringify({
          client_id: 'cid-file-123',
          client_secret: 'csec-file-secret',
          refresh_token: '1//refresh-file-token',
        }),
        'utf8',
      );

      const provider = new GoogleOAuthTokenProvider({
        credentialsFilePath: credPath,
        env: {},
        http: mockHttp,
        now: () => nowMs,
      });

      const status = provider.getAuthStatus();
      expect(status.ready).toBe(true);
      expect(status.source).toBe('file');

      const authorizedHttp = createAuthorizedTransport(mockHttp, provider);
      await authorizedHttp.request({
        method: 'GET',
        url: 'https://tasks.googleapis.com/tasks/v1/users/@me/lists',
      });
      await authorizedHttp.request({
        method: 'GET',
        url: 'https://tasks.googleapis.com/tasks/v1/users/@me/lists',
      });
      // Cached token reused on second call
      expect(exchangeCount).toBe(1);
      const apiCalls = mockHttp.calls.filter((c) => c.url.includes('tasks.googleapis.com'));
      expect(apiCalls[0].headers?.Authorization).toBe('Bearer ya29.mock-token-1');
      expect(apiCalls[1].headers?.Authorization).toBe('Bearer ya29.mock-token-1');

      // Advance past expiry -> refreshes automatically
      nowMs += 3600 * 1000;
      const refreshedToken = await provider.getAccessToken();
      expect(exchangeCount).toBe(2);
      expect(refreshedToken).toBe('ya29.mock-token-2');
    } finally {
      await fs.rm(tmpDir, {recursive: true, force: true});
    }
  });

  it('[M2-T6] runGoogleBridgeCli validates deadmans-switch.gs (--dry-run-gas) and reports auth readiness (--check-auth) with zero secret leakage', async () => {
    const {runGoogleBridgeCli} = await import('../src/index.ts');

    const gasRes = await runGoogleBridgeCli(['--dry-run-gas'], {});
    expect(gasRes.ok).toBe(true);
    expect(gasRes.gasDryRun).toEqual({
      ok: true,
      maxStaleMinutes: 40,
      freshAlerted: false,
      staleAlerted: true,
    });

    const secretValue = 'super-secret-value-never-print';
    const authRes = await runGoogleBridgeCli(['--check-auth'], {
      GOOGLE_CLIENT_ID: 'my-client-id',
      GOOGLE_CLIENT_SECRET: secretValue,
      GOOGLE_REFRESH_TOKEN: '1//my-refresh-token',
    });
    expect(authRes.ok).toBe(true);
    expect(authRes.authStatus?.ready).toBe(true);
    expect(authRes.output).not.toContain(secretValue);
    expect(authRes.output).not.toContain('1//my-refresh-token');
  });
});
