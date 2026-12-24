import { redactSecrets } from './config.mjs';

export const MUTATING_GENERATION_TOOLS = new Set([
  'conversation_send_message',
  'generate_screen_from_text',
  'edit_screens',
  'generate_variants',
]);

export const DEFAULT_READ_TIMEOUT_MS = 30_000;
export const DEFAULT_ASSET_TIMEOUT_MS = 60_000;
export const DEFAULT_GENERATION_TIMEOUT_MS = 180_000;

export class StitchCliError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'StitchCliError';
    this.code = code;
    Object.assign(this, extra);
  }
}

export function defaultTimeoutFor(method, toolName) {
  if (method === 'tools/call' && MUTATING_GENERATION_TOOLS.has(toolName)) {
    return DEFAULT_GENERATION_TIMEOUT_MS;
  }
  if (method === 'tools/call' && (toolName === 'file_render' || toolName === 'download_file' || toolName === 'file_get')) {
    return DEFAULT_ASSET_TIMEOUT_MS;
  }
  return DEFAULT_READ_TIMEOUT_MS;
}

function parseSseOrJson(rawBody, secrets) {
  const trimmed = rawBody.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return JSON.parse(trimmed);
  }
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter(Boolean);
  if (dataLines.length > 0) {
    return JSON.parse(dataLines[dataLines.length - 1]);
  }
  throw new StitchCliError('STITCH_INVALID_RESPONSE', `Non-JSON response from Stitch: ${redactSecrets(trimmed.slice(0, 240), secrets)}`);
}

function buildTimeoutHint(toolName, args = {}) {
  const pid = args.projectId || args.name || '<projectId>';
  if (toolName === 'conversation_send_message') {
    return `Mutating generation call was NOT auto-retried (prefer --no-wait on :3006 90s gateway, or ctx_execute timeoutMs>=210000 on :3008). Inspect progress via: stitch-cli conversations --project ${pid} | stitch-cli messages --project ${pid} --conversation <id> | stitch-cli canvas --project ${pid}`;
  }
  if (MUTATING_GENERATION_TOOLS.has(toolName)) {
    return `Mutating generation call was NOT auto-retried. Inspect screens via: stitch-cli --api v1 screens --project ${pid}`;
  }
  return 'Increase --timeout-ms if the endpoint is slow.';
}

export async function stitchRpc({
  url,
  apiKey,
  method,
  params = {},
  timeoutMs,
  fetchImpl = globalThis.fetch,
  secrets = [],
} = {}) {
  const allSecrets = [apiKey, ...secrets].filter(Boolean);
  const toolName = method === 'tools/call' ? params?.name : undefined;
  const isMutatingGen = Boolean(toolName && MUTATING_GENERATION_TOOLS.has(toolName));
  const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : defaultTimeoutFor(method, toolName);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('RPC_TIMEOUT')), effectiveTimeout);
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'X-Goog-Api-Key': apiKey,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const aborted = controller.signal.aborted || err?.name === 'AbortError' || err?.message === 'RPC_TIMEOUT';
    if (aborted) {
      const hint = buildTimeoutHint(toolName, params?.arguments);
      throw new StitchCliError(
        'STITCH_TIMEOUT',
        `Stitch ${toolName || method} timed out after ${effectiveTimeout}ms (retried=false). ${hint}`,
        { timeoutMs: effectiveTimeout, tool: toolName || null, mutatingGeneration: isMutatingGen, retried: false, recoveryHint: hint }
      );
    }
    throw new StitchCliError('STITCH_NETWORK_ERROR', `Stitch network request failed: ${redactSecrets(err?.message || err, allSecrets)}`, {
      retried: false,
      mutatingGeneration: isMutatingGen,
    });
  }

  let rawBody = '';
  try {
    rawBody = await res.text();
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new StitchCliError(
      'STITCH_HTTP_ERROR',
      `Stitch HTTP ${res.status} on ${toolName || method}: ${redactSecrets(rawBody.slice(0, 320), allSecrets)}`,
      { status: res.status, retried: false }
    );
  }

  const payload = parseSseOrJson(rawBody, allSecrets);
  if (payload?.error) {
    throw new StitchCliError(
      'STITCH_RPC_ERROR',
      `Stitch RPC error (${payload.error.code ?? 'unknown'}): ${redactSecrets(payload.error.message || JSON.stringify(payload.error), allSecrets)}`,
      { rpcCode: payload.error.code, retried: false }
    );
  }
  return payload?.result ?? {};
}

export async function callStitchTool({ url, apiKey, name, args = {}, timeoutMs, fetchImpl, secrets = [] }) {
  const allSecrets = [apiKey, ...secrets].filter(Boolean);
  const result = await stitchRpc({ url, apiKey, method: 'tools/call', params: { name, arguments: args }, timeoutMs, fetchImpl, secrets });
  const content = Array.isArray(result?.content) ? result.content : [];
  const textBlocks = content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text);
  const imageBlocks = content.filter((c) => c?.type === 'image' && typeof c.data === 'string');
  if (result?.isError) {
    const msg = redactSecrets(textBlocks.join('\n') || JSON.stringify(result), allSecrets);
    throw new StitchCliError('STITCH_TOOL_ERROR', `Stitch tool "${name}" failed: ${msg}`, { tool: name });
  }
  let parsed = null;
  if (textBlocks.length > 0) {
    try { parsed = JSON.parse(textBlocks[0]); } catch { parsed = textBlocks.join('\n'); }
  } else if (result?.structuredContent) {
    parsed = result.structuredContent;
  }
  return { tool: name, parsed, textBlocks, imageBlocks };
}
