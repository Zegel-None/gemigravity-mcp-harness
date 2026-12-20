import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {constantTimeStringEqual, verifyPkceS256} from './pkce.ts';

export interface AuthorizationCodeRecord {
  code: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  expiresAtMs: number;
  used: boolean;
}

export interface AccessTokenRecord {
  token: string;
  clientId: string;
  scope: string;
  issuedAtMs: number;
  expiresAtMs: number;
}

export interface PersistedTokenSnapshot {
  refreshToken: string;
  accessTokens: AccessTokenRecord[];
}

export interface TokenStoreOptions {
  staticRefreshToken?: string;
  accessTokenTtlMs?: number;
  authCodeTtlMs?: number;
  persistFilePath?: string;
  now?: () => number;
}

export interface TokenGrantResult {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/**
 * OAuth 2.1 Token Store with single-use authorization codes and NON-ROTATING refresh_token.
 */
export class NonRotatingTokenStore {
  private readonly authCodes = new Map<string, AuthorizationCodeRecord>();
  private readonly accessTokens = new Map<string, AccessTokenRecord>();
  private readonly refreshToken: string;
  private readonly accessTokenTtlMs: number;
  private readonly authCodeTtlMs: number;
  private readonly persistFilePath?: string;
  private readonly now: () => number;

  constructor(options: TokenStoreOptions = {}) {
    this.accessTokenTtlMs = options.accessTokenTtlMs ?? 3600 * 1000;
    this.authCodeTtlMs = options.authCodeTtlMs ?? 5 * 60 * 1000;
    this.persistFilePath = options.persistFilePath?.trim() || undefined;
    this.now = options.now ?? (() => Date.now());

    const loaded = this.loadFromDisk();
    if (options.staticRefreshToken && options.staticRefreshToken.trim().length > 0) {
      this.refreshToken = options.staticRefreshToken.trim();
    } else if (loaded?.refreshToken && loaded.refreshToken.trim().length > 0) {
      this.refreshToken = loaded.refreshToken.trim();
    } else {
      this.refreshToken = `rt_${randomBytes(32).toString('base64url')}`;
    }

    if (loaded?.accessTokens && Array.isArray(loaded.accessTokens)) {
      const nowMs = this.now();
      for (const rec of loaded.accessTokens) {
        if (rec && typeof rec.token === 'string' && rec.expiresAtMs > nowMs) {
          this.accessTokens.set(rec.token, {...rec});
        }
      }
    }

    if (this.persistFilePath && !loaded) {
      this.persistToDisk();
    }
  }

  getRefreshToken(): string {
    return this.refreshToken;
  }

  issueAuthorizationCode(params: {
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    scope?: string;
  }): AuthorizationCodeRecord {
    const code = `ac_${randomBytes(24).toString('base64url')}`;
    const record: AuthorizationCodeRecord = {
      code,
      clientId: params.clientId,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      scope: params.scope ?? 'mcp:tools',
      expiresAtMs: this.now() + this.authCodeTtlMs,
      used: false,
    };
    this.authCodes.set(code, record);
    return record;
  }

  /**
   * Atomically exchange a single-use authorization code + PKCE S256 verifier for an access_token
   * and the persistent non-rotating refresh_token.
   */
  exchangeAuthorizationCode(params: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  }): TokenGrantResult | null {
    const record = this.authCodes.get(params.code);
    if (!record) {
      return null;
    }
    if (record.used) {
      return null;
    }
    // Mark used immediately to prevent concurrent or sequential replay.
    record.used = true;

    if (this.now() > record.expiresAtMs) {
      return null;
    }
    if (record.clientId !== params.clientId || record.redirectUri !== params.redirectUri) {
      return null;
    }
    if (!verifyPkceS256(params.codeVerifier, record.codeChallenge)) {
      return null;
    }

    return this.mintAccessToken(record.clientId, record.scope);
  }

  /**
   * Issue a brand-new access_token from the constant non-rotating refresh_token.
   * The refresh_token itself is NEVER rotated or invalidated.
   */
  exchangeRefreshToken(params: {
    refreshToken: string;
    clientId: string;
    scope?: string;
  }): TokenGrantResult | null {
    if (!params.refreshToken || !constantTimeStringEqual(params.refreshToken, this.refreshToken)) {
      return null;
    }
    return this.mintAccessToken(params.clientId, params.scope ?? 'mcp:tools');
  }

  verifyAccessToken(bearerToken: string): AccessTokenRecord | null {
    if (!bearerToken) {
      return null;
    }
    const nowMs = this.now();
    for (const [storedToken, rec] of this.accessTokens.entries()) {
      if (rec.expiresAtMs <= nowMs) {
        this.accessTokens.delete(storedToken);
        continue;
      }
      if (constantTimeStringEqual(storedToken, bearerToken)) {
        return rec;
      }
    }
    return null;
  }

  exportSnapshot(): PersistedTokenSnapshot {
    const nowMs = this.now();
    const active: AccessTokenRecord[] = [];
    for (const rec of this.accessTokens.values()) {
      if (rec.expiresAtMs > nowMs) {
        active.push({...rec});
      }
    }
    return {
      refreshToken: this.refreshToken,
      accessTokens: active,
    };
  }

  restoreSnapshot(snapshot: PersistedTokenSnapshot): void {
    this.accessTokens.clear();
    for (const rec of snapshot.accessTokens) {
      this.accessTokens.set(rec.token, {...rec});
    }
  }

  private mintAccessToken(clientId: string, scope: string): TokenGrantResult {
    const issuedAtMs = this.now();
    const expiresAtMs = issuedAtMs + this.accessTokenTtlMs;
    const token = `at_${randomBytes(32).toString('base64url')}`;
    this.accessTokens.set(token, {
      token,
      clientId,
      scope,
      issuedAtMs,
      expiresAtMs,
    });
    this.persistToDisk();
    return {
      access_token: token,
      token_type: 'Bearer',
      expires_in: Math.floor(this.accessTokenTtlMs / 1000),
      refresh_token: this.refreshToken,
      scope,
    };
  }

  private loadFromDisk(): PersistedTokenSnapshot | null {
    if (!this.persistFilePath) {
      return null;
    }
    try {
      if (!fs.existsSync(this.persistFilePath)) {
        return null;
      }
      const raw = fs.readFileSync(this.persistFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedTokenSnapshot>;
      if (typeof parsed.refreshToken !== 'string') {
        return null;
      }
      return {
        refreshToken: parsed.refreshToken,
        accessTokens: Array.isArray(parsed.accessTokens) ? parsed.accessTokens : [],
      };
    } catch {
      return null;
    }
  }

  private persistToDisk(): void {
    if (!this.persistFilePath) {
      return;
    }
    const targetPath = path.resolve(this.persistFilePath);
    const parentDir = path.dirname(targetPath);
    fs.mkdirSync(parentDir, {recursive: true});
    const tmpPath = `${targetPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const payload = JSON.stringify(this.exportSnapshot(), null, 2);
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, targetPath);
  }
}
