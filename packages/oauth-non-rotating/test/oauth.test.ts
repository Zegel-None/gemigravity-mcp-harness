import type {AddressInfo} from 'node:net';
import {afterEach, describe, expect, it} from 'vitest';
import {
  CidrAllowlist,
  DEFAULT_GOOGLE_OUTBOUND_CIDRS,
  computeS256CodeChallenge,
  createOAuthMcpServer,
  stripStructuredContent,
} from '../src/index.ts';

const serversToClose: Array<import('node:http').Server> = [];

afterEach(async () => {
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
});

async function startTestServer(overrides?: Partial<Parameters<typeof createOAuthMcpServer>[0]>) {
  const server = createOAuthMcpServer({
    issuerUrl: 'https://mcp.harness.example.com',
    staticClientId: 'gemini-remote-mcp-client',
    staticClientSecret: 'super-secret-client-credential-2026',
    staticRefreshToken: 'rt_fixed_non_rotating_token_v1',
    trustCloudflareHeader: true,
    upstreamMcpHandler: async (req) => ({
      jsonrpc: '2.0',
      id: (req as {id?: number})?.id ?? 1,
      result: {
        content: [{type: 'text', text: 'Patched file successfully'}],
        structuredContent: {diff: '--- a\n+++ b\n', rawLines: [1, 2, 3]},
        nested: {
          keep: true,
          structuredContent: {shouldBeStripped: true},
        },
      },
    }),
    ...overrides,
  });

  serversToClose.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const {port} = server.address() as AddressInfo;
  return {baseUrl: `http://127.0.0.1:${port}`, server};
}

describe('M1 @harness/oauth-non-rotating', () => {
  it('[M1-T1] serves RFC 8414 S256 metadata without registration_endpoint and blocks POST /register with 403 dcr_disabled', async () => {
    const {baseUrl} = await startTestServer();

    const metaRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    expect(metaRes.status).toBe(200);
    const meta = (await metaRes.json()) as Record<string, unknown>;
    expect(meta.code_challenge_methods_supported).toEqual(['S256']);
    expect(meta.registration_endpoint).toBeUndefined();
    expect(meta.issuer).toBe('https://mcp.harness.example.com');

    const dcrRes = await fetch(`${baseUrl}/register`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({client_name: 'anon-attacker'}),
    });
    expect(dcrRes.status).toBe(403);
    const dcrBody = (await dcrRes.json()) as {error: string};
    expect(dcrBody.error).toBe('dcr_disabled');

    // Also verify plain PKCE method is strictly rejected
    const plainRes = await fetch(
      `${baseUrl}/authorize?response_type=code&client_id=gemini-remote-mcp-client&redirect_uri=${encodeURIComponent(
        'https://gemini.google.com/oauth/callback',
      )}&code_challenge=plainchallenge&code_challenge_method=plain`,
      {redirect: 'manual'},
    );
    expect(plainRes.status).toBe(400);
  });

  it('[M1-T2] keeps refresh_token non-rotating across 3 consecutive grants and rejects replayed authorization_code with 400 invalid_grant', async () => {
    const {baseUrl} = await startTestServer();
    const googleIp = '108.177.64.42';
    const verifier = 'a'.repeat(48) + '_verifier_pkce_s256_entropy';
    const challenge = computeS256CodeChallenge(verifier);
    const redirectUri = 'https://gemini.google.com/oauth/callback';

    // 1) Authorize with S256
    const authRes = await fetch(
      `${baseUrl}/authorize?response_type=code&client_id=gemini-remote-mcp-client&redirect_uri=${encodeURIComponent(
        redirectUri,
      )}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&state=xyz`,
      {redirect: 'manual'},
    );
    expect(authRes.status).toBe(302);
    const location = authRes.headers.get('location') ?? '';
    const code = new URL(location).searchParams.get('code') ?? '';
    expect(code.length).toBeGreaterThan(10);

    // 2) Exchange code once -> succeeds
    const tokenRes = await fetch(`${baseUrl}/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': googleIp,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'gemini-remote-mcp-client',
        client_secret: 'super-secret-client-credential-2026',
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const firstGrant = (await tokenRes.json()) as {access_token: string; refresh_token: string};
    expect(firstGrant.refresh_token).toBe('rt_fixed_non_rotating_token_v1');

    // 3) Replay used authorization_code -> 400 invalid_grant
    const replayRes = await fetch(`${baseUrl}/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': googleIp,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'gemini-remote-mcp-client',
        client_secret: 'super-secret-client-credential-2026',
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    });
    expect(replayRes.status).toBe(400);
    expect((await replayRes.json()) as {error: string}).toEqual({error: 'invalid_grant'});

    // 4) Refresh 3 consecutive times with the SAME refresh_token -> each mints a fresh access_token while preserving refresh_token
    const issuedAccessTokens = new Set<string>([firstGrant.access_token]);
    for (let i = 0; i < 3; i += 1) {
      const refreshRes = await fetch(`${baseUrl}/token`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'cf-connecting-ip': googleIp,
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: 'gemini-remote-mcp-client',
          client_secret: 'super-secret-client-credential-2026',
          refresh_token: firstGrant.refresh_token,
        }),
      });
      expect(refreshRes.status).toBe(200);
      const nextGrant = (await refreshRes.json()) as {access_token: string; refresh_token: string};
      expect(nextGrant.refresh_token).toBe(firstGrant.refresh_token);
      expect(issuedAccessTokens.has(nextGrant.access_token)).toBe(false);
      issuedAccessTokens.add(nextGrant.access_token);
    }
    expect(issuedAccessTokens.size).toBe(4);
  });

  it('[M1-T3] enforces 7-range Google CIDR allowlist on /token & /mcp and recursively strips structuredContent while keeping content', async () => {
    const allowlist = new CidrAllowlist(DEFAULT_GOOGLE_OUTBOUND_CIDRS);
    expect(allowlist.ranges).toHaveLength(7);
    const sampleAllowedIps = [
      '108.177.64.1',
      '142.250.88.55',
      '172.217.80.200',
      '192.178.20.10',
      '192.179.15.254',
      '74.125.232.99',
      '136.121.40.7',
    ];
    for (const ip of sampleAllowedIps) {
      expect(allowlist.isAllowed(ip)).toBe(true);
    }
    expect(allowlist.isAllowed('203.0.113.10')).toBe(false);
    expect(allowlist.isAllowed('198.51.100.77')).toBe(false);

    const {baseUrl} = await startTestServer();

    // Non-allowlisted IP on /token -> 403
    const blockedTokenRes = await fetch(`${baseUrl}/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': '203.0.113.10',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: 'gemini-remote-mcp-client',
        client_secret: 'super-secret-client-credential-2026',
        refresh_token: 'rt_fixed_non_rotating_token_v1',
      }),
    });
    expect(blockedTokenRes.status).toBe(403);

    // Acquire valid Bearer token from allowlisted Google IP
    const tokenRes = await fetch(`${baseUrl}/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': '142.250.88.12',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: 'gemini-remote-mcp-client',
        client_secret: 'super-secret-client-credential-2026',
        refresh_token: 'rt_fixed_non_rotating_token_v1',
      }),
    });
    const {access_token: accessToken} = (await tokenRes.json()) as {access_token: string};

    // Non-allowlisted IP on /mcp -> 403 even with valid Bearer token
    const blockedMcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${accessToken}`,
        'cf-connecting-ip': '198.51.100.5',
      },
      body: JSON.stringify({jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'edit_file'}}),
    });
    expect(blockedMcpRes.status).toBe(403);

    // Allowlisted Google IP + valid Bearer token -> 200 with structuredContent stripped
    const mcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${accessToken}`,
        'cf-connecting-ip': '74.125.232.18',
      },
      body: JSON.stringify({jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'edit_file'}}),
    });
    expect(mcpRes.status).toBe(200);
    const mcpJson = (await mcpRes.json()) as {
      result: {content: unknown[]; structuredContent?: unknown; nested: {keep: boolean; structuredContent?: unknown}};
    };
    expect(mcpJson.result.content).toEqual([{type: 'text', text: 'Patched file successfully'}]);
    expect('structuredContent' in mcpJson.result).toBe(false);
    expect(mcpJson.result.nested.keep).toBe(true);
    expect('structuredContent' in mcpJson.result.nested).toBe(false);

    // Direct unit check on stripStructuredContent
    const stripped = stripStructuredContent({
      result: {content: ['ok'], structuredContent: {secret: 1}},
    });
    expect(stripped).toEqual({result: {content: ['ok']}});
  });

  it('[M1-T4] returns 405 on GET /mcp, proxies POST/DELETE to Streamable HTTP SSE upstream with mcp-session-id and strips structuredContent from SSE frames', async () => {
    const {stripStructuredContentFromSse} = await import('../src/index.ts');

    const rawSse = [
      'event: message',
      `data: ${JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        result: {
          content: [{type: 'text', text: 'edited'}],
          structuredContent: {shouldDisappear: true},
        },
      })}`,
      '',
      'event: ping',
      'data: keep-alive-non-json',
      '',
      '',
    ].join('\n');

    const cleanedSse = stripStructuredContentFromSse(rawSse);
    expect(cleanedSse).toContain('event: message\n');
    expect(cleanedSse).toContain('event: ping\ndata: keep-alive-non-json');
    expect(cleanedSse).toContain('"text":"edited"');
    expect(cleanedSse).not.toContain('structuredContent');

    const upstreamRequests: Array<{method: string; sessionId: string | null; accept: string | null}> = [];
    const mockUpstreamFetch: typeof fetch = async (_url, init) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method ?? 'GET').toUpperCase();
      upstreamRequests.push({
        method,
        sessionId: headers.get('mcp-session-id'),
        accept: headers.get('accept'),
      });
      if (method === 'DELETE') {
        return new Response(null, {
          status: 204,
          headers: {'mcp-session-id': headers.get('mcp-session-id') ?? ''},
        });
      }
      return new Response(rawSse, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'mcp-session-id': headers.get('mcp-session-id') ?? 'sess-supergateway-001',
        },
      });
    };

    const {baseUrl} = await startTestServer({
      upstreamMcpHandler: undefined,
      upstreamMcpUrl: 'http://127.0.0.1:17881/mcp',
      upstreamFetch: mockUpstreamFetch,
    });

    // GET /mcp -> 405 Method Not Allowed with Allow: POST, DELETE
    const getRes = await fetch(`${baseUrl}/mcp`, {method: 'GET'});
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('allow')).toBe('POST, DELETE');
    expect((await getRes.json()) as {error: string}).toEqual({error: 'method_not_allowed'});

    // Obtain valid Bearer token from allowlisted Google IP
    const tokenRes = await fetch(`${baseUrl}/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': '108.177.64.9',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: 'gemini-remote-mcp-client',
        client_secret: 'super-secret-client-credential-2026',
        refresh_token: 'rt_fixed_non_rotating_token_v1',
      }),
    });
    const {access_token: accessToken} = (await tokenRes.json()) as {access_token: string};

    // POST /mcp -> receives SSE response with mcp-session-id and stripped structuredContent
    const postRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${accessToken}`,
        'cf-connecting-ip': '108.177.64.9',
      },
      body: JSON.stringify({jsonrpc: '2.0', id: 11, method: 'tools/call'}),
    });
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get('content-type')).toContain('text/event-stream');
    expect(postRes.headers.get('mcp-session-id')).toBe('sess-supergateway-001');
    const sseBody = await postRes.text();
    expect(sseBody).toContain('event: message');
    expect(sseBody).not.toContain('structuredContent');
    expect(upstreamRequests[0].accept).toContain('application/json');
    expect(upstreamRequests[0].accept).toContain('text/event-stream');

    // DELETE /mcp -> forwards session teardown to upstream with mcp-session-id
    const deleteRes = await fetch(`${baseUrl}/mcp`, {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'cf-connecting-ip': '108.177.64.9',
        'mcp-session-id': 'sess-supergateway-001',
      },
    });
    expect(deleteRes.status).toBe(204);
    expect(upstreamRequests[1]).toMatchObject({
      method: 'DELETE',
      sessionId: 'sess-supergateway-001',
    });
  });

  it('[M1-T5] persists non-rotating refresh_token and access tokens atomically across restarts and parses --allow-localhost CLI args', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const {NonRotatingTokenStore, parseOAuthCliArgs} = await import('../src/index.ts');

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oauth-persist-test-'));
    const tokenFile = path.join(tmpDir, 'nested', 'oauth-tokens.json');
    try {
      const store1 = new NonRotatingTokenStore({persistFilePath: tokenFile});
      const initialRt = store1.getRefreshToken();
      const grant1 = store1.exchangeRefreshToken({
        refreshToken: initialRt,
        clientId: 'client-a',
      });
      expect(grant1).not.toBeNull();

      // Simulate restart with a fresh NonRotatingTokenStore pointed at the same file
      const store2 = new NonRotatingTokenStore({persistFilePath: tokenFile});
      expect(store2.getRefreshToken()).toBe(initialRt);
      expect(store2.verifyAccessToken(grant1!.access_token)).not.toBeNull();
      const grant2 = store2.exchangeRefreshToken({
        refreshToken: initialRt,
        clientId: 'client-a',
      });
      expect(grant2?.refresh_token).toBe(initialRt);

      // Verify CLI arg parsing with --allow-localhost appends 127.0.0.1/32 after Google's 7 ranges
      const cliOpts = parseOAuthCliArgs([
        '--port',
        '17900',
        '--host',
        '127.0.0.1',
        '--upstream',
        'http://127.0.0.1:17881/mcp',
        '--issuer',
        'https://mcp.example.com',
        '--client-id',
        'cid',
        '--client-secret',
        'csec',
        '--token-file',
        tokenFile,
        '--allow-localhost',
      ]);
      expect(cliOpts.port).toBe(17900);
      expect(cliOpts.allowedCidrs).toHaveLength(DEFAULT_GOOGLE_OUTBOUND_CIDRS.length + 1);
      expect(cliOpts.allowedCidrs.at(-1)).toBe('127.0.0.1/32');
    } finally {
      await fs.rm(tmpDir, {recursive: true, force: true});
    }
  });
});
