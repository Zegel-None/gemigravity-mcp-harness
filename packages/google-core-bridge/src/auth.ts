import fs from 'node:fs';
import path from 'node:path';
import {FetchHttpTransport, type HttpRequest, type HttpTransport, type HttpTransportResponse} from './http-transport.ts';

export const DEFAULT_GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

export interface GoogleOAuthCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  tokenUri?: string;
}

export interface GoogleOAuthTokenProviderOptions {
  credentials?: Partial<GoogleOAuthCredentials>;
  credentialsFilePath?: string;
  env?: NodeJS.ProcessEnv;
  http?: HttpTransport;
  tokenEndpoint?: string;
  expirySkewMs?: number;
  now?: () => number;
}

export interface GoogleAuthStatus {
  ready: boolean;
  source: 'explicit' | 'env' | 'file' | 'none';
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasRefreshToken: boolean;
  missingFields: string[];
  credentialsFilePath?: string;
}

interface CachedAccessToken {
  accessToken: string;
  expiresAtMs: number;
}

function nonEmpty(val: unknown): string | undefined {
  if (typeof val !== 'string') {
    return undefined;
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readCredentialsFile(filePath: string): Partial<GoogleOAuthCredentials> | null {
  try {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      return null;
    }
    const raw = fs.readFileSync(resolved, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      clientId: nonEmpty(parsed.clientId) ?? nonEmpty(parsed.client_id),
      clientSecret: nonEmpty(parsed.clientSecret) ?? nonEmpty(parsed.client_secret),
      refreshToken: nonEmpty(parsed.refreshToken) ?? nonEmpty(parsed.refresh_token),
      tokenUri: nonEmpty(parsed.tokenUri) ?? nonEmpty(parsed.token_uri),
    };
  } catch {
    return null;
  }
}

/**
 * Exchanges a Google OAuth2 refresh_token for short-lived access_tokens and caches them in memory.
 * Supports explicit credentials, environment variables (GOOGLE_CLIENT_ID/SECRET/REFRESH_TOKEN),
 * or a local JSON credentials file (camelCase or Google authorized_user snake_case).
 */
export class GoogleOAuthTokenProvider {
  private readonly explicitCredentials?: Partial<GoogleOAuthCredentials>;
  private readonly credentialsFilePath?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly http: HttpTransport;
  private readonly tokenEndpointOverride?: string;
  private readonly expirySkewMs: number;
  private readonly now: () => number;
  private cachedToken: CachedAccessToken | null = null;

  constructor(options: GoogleOAuthTokenProviderOptions = {}) {
    this.explicitCredentials = options.credentials;
    this.env = options.env ?? process.env;
    this.credentialsFilePath =
      nonEmpty(options.credentialsFilePath) ?? nonEmpty(this.env.GOOGLE_OAUTH_CREDENTIALS_PATH);
    this.http = options.http ?? new FetchHttpTransport();
    this.tokenEndpointOverride = nonEmpty(options.tokenEndpoint);
    this.expirySkewMs = options.expirySkewMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  private resolveInternal(): {
    creds: Partial<GoogleOAuthCredentials>;
    source: 'explicit' | 'env' | 'file' | 'none';
  } {
    const fileCreds = this.credentialsFilePath
      ? readCredentialsFile(this.credentialsFilePath)
      : null;

    const envCreds: Partial<GoogleOAuthCredentials> = {
      clientId: nonEmpty(this.env.GOOGLE_CLIENT_ID),
      clientSecret: nonEmpty(this.env.GOOGLE_CLIENT_SECRET),
      refreshToken: nonEmpty(this.env.GOOGLE_REFRESH_TOKEN),
    };

    const exp = this.explicitCredentials ?? {};
    const merged: Partial<GoogleOAuthCredentials> = {
      clientId: nonEmpty(exp.clientId) ?? envCreds.clientId ?? fileCreds?.clientId,
      clientSecret: nonEmpty(exp.clientSecret) ?? envCreds.clientSecret ?? fileCreds?.clientSecret,
      refreshToken: nonEmpty(exp.refreshToken) ?? envCreds.refreshToken ?? fileCreds?.refreshToken,
      tokenUri: nonEmpty(exp.tokenUri) ?? fileCreds?.tokenUri,
    };

    let source: 'explicit' | 'env' | 'file' | 'none' = 'none';
    if (nonEmpty(exp.clientId) || nonEmpty(exp.clientSecret) || nonEmpty(exp.refreshToken)) {
      source = 'explicit';
    } else if (envCreds.clientId || envCreds.clientSecret || envCreds.refreshToken) {
      source = 'env';
    } else if (fileCreds && (fileCreds.clientId || fileCreds.clientSecret || fileCreds.refreshToken)) {
      source = 'file';
    }

    return {creds: merged, source};
  }

  /**
   * Inspect credential readiness without exposing any secret values.
   */
  getAuthStatus(): GoogleAuthStatus {
    const {creds, source} = this.resolveInternal();
    const missingFields: string[] = [];
    if (!creds.clientId) {
      missingFields.push('GOOGLE_CLIENT_ID');
    }
    if (!creds.clientSecret) {
      missingFields.push('GOOGLE_CLIENT_SECRET');
    }
    if (!creds.refreshToken) {
      missingFields.push('GOOGLE_REFRESH_TOKEN');
    }
    return {
      ready: missingFields.length === 0,
      source,
      hasClientId: Boolean(creds.clientId),
      hasClientSecret: Boolean(creds.clientSecret),
      hasRefreshToken: Boolean(creds.refreshToken),
      missingFields,
      ...(this.credentialsFilePath ? {credentialsFilePath: this.credentialsFilePath} : {}),
    };
  }

  clearCache(): void {
    this.cachedToken = null;
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    const nowMs = this.now();
    if (
      !forceRefresh &&
      this.cachedToken &&
      nowMs < this.cachedToken.expiresAtMs - this.expirySkewMs
    ) {
      return this.cachedToken.accessToken;
    }

    const {creds} = this.resolveInternal();
    if (!creds.clientId || !creds.clientSecret || !creds.refreshToken) {
      const status = this.getAuthStatus();
      throw new Error(
        `Google OAuth credentials incomplete; missing: ${status.missingFields.join(', ')}`,
      );
    }

    const tokenUrl = this.tokenEndpointOverride ?? creds.tokenUri ?? DEFAULT_GOOGLE_TOKEN_ENDPOINT;
    const res = await this.http.request({
      method: 'POST',
      url: tokenUrl,
      headers: {
        'content-type': 'application/json',
      },
      body: {
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: 'refresh_token',
      },
    });

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Google OAuth token exchange failed with HTTP ${res.status}`);
    }

    const payload = (res.body && typeof res.body === 'object' ? res.body : {}) as Record<
      string,
      unknown
    >;
    const accessToken = nonEmpty(payload.access_token);
    if (!accessToken) {
      throw new Error('Google OAuth token response missing access_token');
    }

    const expiresInSec =
      typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) && payload.expires_in > 0
        ? payload.expires_in
        : 3600;

    this.cachedToken = {
      accessToken,
      expiresAtMs: nowMs + expiresInSec * 1000,
    };
    return accessToken;
  }
}

/**
 * Wrap any HttpTransport so outbound Google REST requests automatically carry a fresh Bearer token.
 */
export function createAuthorizedTransport(
  baseTransport: HttpTransport,
  tokenProvider: Pick<GoogleOAuthTokenProvider, 'getAccessToken'>,
): HttpTransport {
  return {
    async request(input: HttpRequest): Promise<HttpTransportResponse> {
      const headers: Record<string, string> = {...(input.headers ?? {})};
      const hasAuth = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');
      if (!hasAuth) {
        const token = await tokenProvider.getAccessToken();
        headers.Authorization = `Bearer ${token}`;
      }
      return baseTransport.request({
        ...input,
        headers,
      });
    },
  };
}
