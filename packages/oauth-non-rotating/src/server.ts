import {createServer, type IncomingMessage, type Server, type ServerResponse} from 'node:http';
import {CidrAllowlist, resolveAllowedCidrs} from './cidr.ts';
import {createStreamableHttpUpstream, forwardMcpRequest} from './mcp-proxy.ts';
import {assertS256Method, constantTimeStringEqual} from './pkce.ts';
import {NonRotatingTokenStore} from './token-store.ts';

export interface OAuthServerConfig {
  issuerUrl: string;
  staticClientId: string;
  staticClientSecret: string;
  staticRefreshToken?: string;
  allowedCidrs?: readonly string[];
  trustCloudflareHeader?: boolean;
  upstreamMcpHandler?: (jsonRpcReq: unknown) => Promise<unknown>;
  upstreamMcpUrl?: string;
  upstreamFetch?: typeof fetch;
  tokenPersistPath?: string;
  now?: () => number;
}

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    pragma: 'no-cache',
  });
  res.end(body);
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function resolveClientIp(req: IncomingMessage, trustCloudflareHeader: boolean): string | undefined {
  if (trustCloudflareHeader) {
    const cfHeader = req.headers['cf-connecting-ip'];
    if (typeof cfHeader === 'string' && cfHeader.trim().length > 0) {
      return cfHeader.trim();
    }
  }
  return req.socket.remoteAddress;
}

function isSafeRedirectUri(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function extractClientCredentials(
  req: IncomingMessage,
  params: URLSearchParams,
): {clientId: string; clientSecret: string} {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Basic ')) {
    const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
    const sepIdx = decoded.indexOf(':');
    if (sepIdx !== -1) {
      return {
        clientId: decoded.slice(0, sepIdx),
        clientSecret: decoded.slice(sepIdx + 1),
      };
    }
  }
  return {
    clientId: params.get('client_id') ?? '',
    clientSecret: params.get('client_secret') ?? '',
  };
}

export function createOAuthMcpServer(cfg: OAuthServerConfig): Server {
  const issuer = cfg.issuerUrl.replace(/\/+$/, '');
  const cidrs = resolveAllowedCidrs(cfg.allowedCidrs);
  const allowlist = new CidrAllowlist(cidrs);
  const trustCf = cfg.trustCloudflareHeader ?? false;
  const store = new NonRotatingTokenStore({
    staticRefreshToken: cfg.staticRefreshToken,
    persistFilePath: cfg.tokenPersistPath,
    now: cfg.now,
  });
  const streamableUpstream = cfg.upstreamMcpUrl
    ? createStreamableHttpUpstream(cfg.upstreamMcpUrl, cfg.upstreamFetch)
    : null;

  return createServer(async (req, res) => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname;

      // 1) RFC 8414 Authorization Server Metadata (no registration_endpoint; S256 only)
      if (method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
        sendJson(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
          scopes_supported: ['mcp:tools'],
        });
        return;
      }

      // 2) Explicitly block Dynamic Client Registration (DCR)
      if (pathname === '/register') {
        sendJson(res, 403, {
          error: 'dcr_disabled',
          error_description: 'Dynamic client registration is disabled on this gateway.',
        });
        return;
      }

      // 3) Authorization Endpoint (PKCE S256 mandatory)
      if (method === 'GET' && pathname === '/authorize') {
        const responseType = url.searchParams.get('response_type');
        const clientId = url.searchParams.get('client_id') ?? '';
        const redirectUri = url.searchParams.get('redirect_uri') ?? '';
        const state = url.searchParams.get('state') ?? '';
        const codeChallenge = url.searchParams.get('code_challenge') ?? '';
        const codeChallengeMethod = url.searchParams.get('code_challenge_method');
        const scope = url.searchParams.get('scope') ?? 'mcp:tools';

        if (responseType !== 'code') {
          sendJson(res, 400, {error: 'unsupported_response_type'});
          return;
        }
        if (!constantTimeStringEqual(clientId, cfg.staticClientId)) {
          sendJson(res, 401, {error: 'invalid_client'});
          return;
        }
        if (!isSafeRedirectUri(redirectUri)) {
          sendJson(res, 400, {error: 'invalid_request', error_description: 'Unsafe or missing redirect_uri'});
          return;
        }
        if (!codeChallenge) {
          sendJson(res, 400, {error: 'invalid_request', error_description: 'Missing code_challenge'});
          return;
        }
        try {
          assertS256Method(codeChallengeMethod);
        } catch {
          sendJson(res, 400, {
            error: 'invalid_request',
            error_description: 'code_challenge_method must be S256',
          });
          return;
        }

        const authCode = store.issueAuthorizationCode({
          clientId,
          redirectUri,
          codeChallenge,
          scope,
        });
        const redirectTarget = new URL(redirectUri);
        redirectTarget.searchParams.set('code', authCode.code);
        if (state) {
          redirectTarget.searchParams.set('state', state);
        }

        res.writeHead(302, {
          location: redirectTarget.toString(),
          'cache-control': 'no-store',
        });
        res.end();
        return;
      }

      // 4) Token Endpoint (CIDR + static client secret timingSafeEqual + non-rotating refresh_token)
      if (method === 'POST' && pathname === '/token') {
        const clientIp = resolveClientIp(req, trustCf);
        if (!allowlist.isAllowed(clientIp)) {
          sendJson(res, 403, {
            error: 'forbidden_ip',
            error_description: 'Client IP is outside the permitted CIDR allowlist.',
          });
          return;
        }

        const rawBody = await readRequestBody(req);
        const contentType = (req.headers['content-type'] ?? '').toLowerCase();
        const params = contentType.includes('application/json')
          ? new URLSearchParams(
              Object.entries(JSON.parse(rawBody || '{}') as Record<string, string>).map(([k, v]) => [
                k,
                String(v ?? ''),
              ]),
            )
          : new URLSearchParams(rawBody);

        const {clientId, clientSecret} = extractClientCredentials(req, params);
        if (
          !constantTimeStringEqual(clientId, cfg.staticClientId) ||
          !constantTimeStringEqual(clientSecret, cfg.staticClientSecret)
        ) {
          sendJson(res, 401, {error: 'invalid_client'});
          return;
        }

        const grantType = params.get('grant_type');
        if (grantType === 'authorization_code') {
          const code = params.get('code') ?? '';
          const redirectUri = params.get('redirect_uri') ?? '';
          const codeVerifier = params.get('code_verifier') ?? '';
          const grant = store.exchangeAuthorizationCode({
            code,
            clientId,
            redirectUri,
            codeVerifier,
          });
          if (!grant) {
            sendJson(res, 400, {error: 'invalid_grant'});
            return;
          }
          sendJson(res, 200, grant);
          return;
        }

        if (grantType === 'refresh_token') {
          const refreshToken = params.get('refresh_token') ?? '';
          const scope = params.get('scope') ?? undefined;
          const grant = store.exchangeRefreshToken({
            refreshToken,
            clientId,
            scope,
          });
          if (!grant) {
            sendJson(res, 400, {error: 'invalid_grant'});
            return;
          }
          sendJson(res, 200, grant);
          return;
        }

        sendJson(res, 400, {error: 'unsupported_grant_type'});
        return;
      }

      // 5) MCP Streamable HTTP Proxy Endpoint (2025-11-25: GET 405, DELETE session close, POST JSON/SSE + mcp-session-id)
      if (pathname === '/mcp') {
        if (method === 'GET') {
          res.writeHead(405, {
            allow: 'POST, DELETE',
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          });
          res.end(JSON.stringify({error: 'method_not_allowed'}));
          return;
        }

        if (method !== 'POST' && method !== 'DELETE') {
          res.writeHead(405, {
            allow: 'POST, DELETE',
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          });
          res.end(JSON.stringify({error: 'method_not_allowed'}));
          return;
        }

        const clientIp = resolveClientIp(req, trustCf);
        if (!allowlist.isAllowed(clientIp)) {
          sendJson(res, 403, {
            error: 'forbidden_ip',
            error_description: 'Client IP is outside the permitted CIDR allowlist.',
          });
          return;
        }

        const authHeader = req.headers.authorization;
        const bearerToken =
          typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
            ? authHeader.slice(7).trim()
            : '';
        if (!bearerToken || !store.verifyAccessToken(bearerToken)) {
          res.writeHead(401, {
            'content-type': 'application/json; charset=utf-8',
            'www-authenticate': 'Bearer realm="harness-mcp", error="invalid_token"',
          });
          res.end(JSON.stringify({error: 'invalid_token'}));
          return;
        }

        const sessionIdHeader = req.headers['mcp-session-id'];
        const clientSessionId =
          typeof sessionIdHeader === 'string' && sessionIdHeader.trim().length > 0
            ? sessionIdHeader.trim()
            : undefined;

        if (method === 'DELETE') {
          if (streamableUpstream) {
            const upstreamRes = await streamableUpstream.forward({
              method: 'DELETE',
              sessionId: clientSessionId,
              accept: typeof req.headers.accept === 'string' ? req.headers.accept : undefined,
            });
            const responseHeaders: Record<string, string> = {
              'cache-control': 'no-store',
            };
            if (upstreamRes.contentType) {
              responseHeaders['content-type'] = upstreamRes.contentType;
            }
            if (upstreamRes.sessionId) {
              responseHeaders['mcp-session-id'] = upstreamRes.sessionId;
            }
            res.writeHead(upstreamRes.status, responseHeaders);
            if (upstreamRes.status === 204 || upstreamRes.status === 304) {
              res.end();
            } else {
              res.end(upstreamRes.body);
            }
            return;
          }
          res.writeHead(204, {'cache-control': 'no-store'});
          res.end();
          return;
        }

        const rawBody = await readRequestBody(req);
        let parsedBody: unknown = null;
        if (rawBody.trim().length > 0) {
          try {
            parsedBody = JSON.parse(rawBody);
          } catch {
            sendJson(res, 400, {error: 'invalid_json'});
            return;
          }
        }

        if (streamableUpstream) {
          const upstreamRes = await streamableUpstream.forward({
            method: 'POST',
            body: rawBody,
            sessionId: clientSessionId,
            accept: typeof req.headers.accept === 'string' ? req.headers.accept : undefined,
            contentType:
              typeof req.headers['content-type'] === 'string'
                ? req.headers['content-type']
                : 'application/json',
          });
          const responseHeaders: Record<string, string> = {
            'cache-control': 'no-store',
            'content-type': upstreamRes.contentType || 'application/json; charset=utf-8',
          };
          if (upstreamRes.sessionId) {
            responseHeaders['mcp-session-id'] = upstreamRes.sessionId;
          }
          res.writeHead(upstreamRes.status, responseHeaders);
          res.end(upstreamRes.body);
          return;
        }

        if (!cfg.upstreamMcpHandler) {
          sendJson(res, 502, {error: 'upstream_not_configured'});
          return;
        }

        const mcpResponse = await forwardMcpRequest(cfg.upstreamMcpHandler, parsedBody);
        sendJson(res, 200, mcpResponse);
        return;
      }

      sendJson(res, 404, {error: 'not_found'});
    } catch (error) {
      if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, {error: 'payload_too_large'});
        return;
      }
      sendJson(res, 500, {error: 'server_error'});
    }
  });
}
