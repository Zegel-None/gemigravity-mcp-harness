import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STITCH_DEFAULT_ORIGIN = 'https://stitch.googleapis.com';
export const STITCH_V2_URL = `${STITCH_DEFAULT_ORIGIN}/mcp/v2`;
export const STITCH_V1_URL = `${STITCH_DEFAULT_ORIGIN}/mcp`;

export function redactSecrets(input, secrets = []) {
  let text = typeof input === 'string' ? input : String(input ?? '');
  for (const raw of secrets) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (s.length >= 4) {
      text = text.split(s).join('[REDACTED]');
      const enc = encodeURIComponent(s);
      if (enc !== s) text = text.split(enc).join('[REDACTED]');
    }
  }
  text = text.replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED]');
  text = text.replace(/(x-goog-api-key\s*[:=]\s*["']?)([^"'\s,}]+)/gi, '$1[REDACTED]');
  text = text.replace(/((?:api[_-]?key|key)\s*[=:]\s*["']?)([0-9A-Za-z_-]{12,})/gi, '$1[REDACTED]');
  return text;
}

export function resolveEndpoint({ api = 'v2', url, baseUrl, env = process.env } = {}) {
  const normApi = String(api || 'v2').trim().toLowerCase();
  if (normApi !== 'v1' && normApi !== 'v2') {
    const err = new Error(`Unsupported --api "${api}". Expected "v2" (default) or "v1".`);
    err.code = 'STITCH_BAD_ARGS';
    throw err;
  }
  if (url && String(url).trim()) {
    return { api: normApi, url: String(url).trim() };
  }
  const origin = String(baseUrl || env.STITCH_BASE_URL || STITCH_DEFAULT_ORIGIN).trim().replace(/\/+$/, '');
  return {
    api: normApi,
    url: normApi === 'v2' ? `${origin}/mcp/v2` : `${origin}/mcp`,
  };
}

export function resolveDoctorTargets({ api, url, baseUrl, env = process.env } = {}) {
  if (url && String(url).trim()) {
    return [resolveEndpoint({ api: api || 'v2', url, baseUrl, env })];
  }
  return [
    resolveEndpoint({ api: 'v2', baseUrl, env }),
    resolveEndpoint({ api: 'v1', baseUrl, env }),
  ];
}

export function resolveCredentials({
  apiKeyEnv,
  mcpConfigPath,
  env = process.env,
  homeDir = os.homedir(),
} = {}) {
  if (apiKeyEnv) {
    const envName = String(apiKeyEnv).trim();
    const val = String(env[envName] || '').trim();
    if (!val) {
      const err = new Error(`Environment variable ${envName} (from --api-key-env) is empty or unset.`);
      err.code = 'STITCH_AUTH_MISSING';
      throw err;
    }
    return { apiKey: val, source: `env:${envName}`, keyLength: val.length, configPath: null };
  }

  const defaultEnvVal = String(env.STITCH_API_KEY || '').trim();
  if (defaultEnvVal) {
    return { apiKey: defaultEnvVal, source: 'env:STITCH_API_KEY', keyLength: defaultEnvVal.length, configPath: null };
  }

  const cfgPath = path.resolve(
    mcpConfigPath || env.STITCH_MCP_CONFIG || path.join(homeDir, '.gemini', 'config', 'mcp_config.json')
  );
  if (fs.existsSync(cfgPath)) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    } catch (e) {
      const err = new Error(`Failed to parse MCP config JSON at ${cfgPath}: ${e.message}`);
      err.code = 'STITCH_CONFIG_INVALID';
      throw err;
    }
    const stitchSrv = parsed?.mcpServers?.stitch ?? parsed?.mcpServers?.['stitch-v2'] ?? null;
    const headers = stitchSrv?.headers ?? {};
    const headerKey = Object.keys(headers).find((k) => k.toLowerCase() === 'x-goog-api-key');
    const keyVal = headerKey ? String(headers[headerKey] || '').trim() : '';
    if (keyVal) {
      return {
        apiKey: keyVal,
        source: 'mcp_config',
        keyLength: keyVal.length,
        configPath: cfgPath,
        configuredUrl: typeof stitchSrv?.url === 'string' ? stitchSrv.url : null,
      };
    }
  }

  const err = new Error(
    `No Stitch API key found. Set STITCH_API_KEY (or --api-key-env <VAR>) or configure mcpServers.stitch.headers["X-Goog-Api-Key"] in ${cfgPath}.`
  );
  err.code = 'STITCH_AUTH_MISSING';
  throw err;
}

export function normalizeProjectId(raw, { prefixed = false } = {}) {
  const s = String(raw || '').trim();
  if (!s) {
    const err = new Error('Missing required --project <projectId>.');
    err.code = 'STITCH_BAD_ARGS';
    throw err;
  }
  const bare = s.replace(/^projects\/+/, '');
  return prefixed ? `projects/${bare}` : bare;
}
