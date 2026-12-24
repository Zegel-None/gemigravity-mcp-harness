import fs from 'node:fs';
import { normalizeProjectId, resolveDoctorTargets, resolveEndpoint } from './config.mjs';
import { StitchCliError, callStitchTool, stitchRpc } from './rpc.mjs';
import { compactPayload, saveToolResultToDir, slugifyName } from './artifacts.mjs';
import { runDownloadCommand, runPullCommand, runRenderCommand } from './pull.mjs';

const V1_HINT_TOOLS = new Set(['list_projects', 'create_project', 'get_project', 'list_screens', 'get_screen', 'download_file', 'generate_screen_from_text', 'edit_screens']);
const V2_HINT_TOOLS = new Set(['project_list', 'project_create', 'project_get', 'canvas_list', 'file_list', 'file_get', 'file_render', 'conversation_send_message', 'conversation_list']);

function splitCsv(val) {
  if (!val) return undefined;
  const arr = String(val).split(',').map((s) => s.trim()).filter(Boolean);
  return arr.length > 0 ? arr : undefined;
}

export async function runDoctor(ctx, opts) {
  const targets = resolveDoctorTargets({ api: opts.api, url: opts.url, baseUrl: opts.baseUrl, env: ctx.env });
  const endpoints = await Promise.all(
    targets.map(async (target) => {
      const started = Date.now();
      try {
        const initRes = await stitchRpc({
          url: target.url,
          apiKey: ctx.apiKey,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'gemigravity-stitch-cli', version: '1.0.0' } },
          timeoutMs: opts.timeoutMs || 15_000,
          fetchImpl: ctx.fetchImpl,
        });
        const listRes = await stitchRpc({ url: target.url, apiKey: ctx.apiKey, method: 'tools/list', params: {}, timeoutMs: opts.timeoutMs || 15_000, fetchImpl: ctx.fetchImpl });
        const tools = Array.isArray(listRes?.tools) ? listRes.tools : [];
        return { api: target.api, url: target.url, ok: true, latencyMs: Date.now() - started, protocolVersion: initRes?.protocolVersion || null, toolCount: tools.length };
      } catch (err) {
        return { api: target.api, url: target.url, ok: false, latencyMs: Date.now() - started, error: err.message, code: err.code || 'STITCH_ERROR' };
      }
    })
  );
  return {
    ok: endpoints.every((e) => e.ok),
    defaultApi: 'v2',
    auth: { present: true, source: ctx.cred.source, keyLength: ctx.cred.keyLength },
    endpoints,
  };
}

export async function runTools(ctx, opts) {
  const listRes = await stitchRpc({ url: ctx.url, apiKey: ctx.apiKey, method: 'tools/list', params: {}, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
  let tools = Array.isArray(listRes?.tools) ? listRes.tools : [];
  if (opts.filter) {
    const q = String(opts.filter).toLowerCase();
    tools = tools.filter((t) => String(t.name).toLowerCase().includes(q) || String(t.description || '').toLowerCase().includes(q));
  }
  return {
    ok: true,
    api: ctx.api,
    url: ctx.url,
    count: tools.length,
    tools: tools.map((t) => ({
      name: t.name,
      required: t.inputSchema?.required || [],
      params: Object.keys(t.inputSchema?.properties || {}),
      summary: String(t.description || '').split(/\r?\n/)[0].slice(0, 110),
    })),
  };
}

export async function runSchema(ctx, opts) {
  const toolName = String(opts.positionals[0] || opts.tool || '').trim();
  if (!toolName) throw new StitchCliError('STITCH_BAD_ARGS', 'Usage: stitch-cli schema <toolName>');
  const listRes = await stitchRpc({ url: ctx.url, apiKey: ctx.apiKey, method: 'tools/list', params: {}, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
  const found = (listRes?.tools || []).find((t) => t.name === toolName);
  if (!found) {
    let hint = '';
    if (ctx.api === 'v2' && V1_HINT_TOOLS.has(toolName)) hint = ' (Hint: this is a Stitch V1 tool; pass --api v1)';
    if (ctx.api === 'v1' && V2_HINT_TOOLS.has(toolName)) hint = ' (Hint: this is a Stitch V2 tool; omit --api v1 or pass --api v2)';
    throw new StitchCliError('STITCH_TOOL_NOT_FOUND', `Tool "${toolName}" not found in Stitch ${ctx.api.toUpperCase()}.${hint}`);
  }
  return { ok: true, api: ctx.api, name: found.name, description: found.description || '', inputSchema: found.inputSchema || {} };
}

export async function runCall(ctx, opts) {
  const toolName = String(opts.positionals[0] || opts.tool || '').trim();
  if (!toolName) throw new StitchCliError('STITCH_BAD_ARGS', 'Usage: stitch-cli call <toolName> [--json <jsonStr> | --json-file <path>] [--out-dir <dir>]');
  let args = {};
  if (opts.jsonFile) {
    args = JSON.parse(fs.readFileSync(opts.jsonFile, 'utf8'));
  } else if (opts.argsJson) {
    args = JSON.parse(opts.argsJson);
  }
  const res = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: toolName, args, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
  if (opts.outDir) {
    const saved = saveToolResultToDir({ outDir: opts.outDir, toolResult: res, defaultBaseName: slugifyName(toolName, 'call-output') });
    return { ok: true, api: ctx.api, tool: toolName, saved };
  }
  return { ok: true, api: ctx.api, tool: toolName, imageCount: res.imageBlocks.length, result: opts.raw ? res.parsed : compactPayload(res.parsed) };
}

export async function dispatchCommand(cmd, ctx, opts) {
  if (cmd === 'doctor') return runDoctor(ctx, opts);
  if (cmd === 'tools') return runTools(ctx, opts);
  if (cmd === 'schema') return runSchema(ctx, opts);
  if (cmd === 'call') return runCall(ctx, opts);
  if (cmd === 'pull') return runPullCommand(ctx, opts);
  if (cmd === 'download') return runDownloadCommand(ctx, opts);
  if (cmd === 'render') return runRenderCommand(ctx, opts);

  const pageSize = opts.limit ? Number(opts.limit) : 20;
  if (cmd === 'projects') {
    const name = ctx.api === 'v1' ? 'list_projects' : 'project_list';
    const res = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name, args: { pageSize, ...(opts.filter ? { filter: opts.filter } : {}) }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
    const projects = res.parsed?.projects || [];
    return { ok: true, api: ctx.api, count: projects.length, projects };
  }
  if (cmd === 'project-get') {
    const name = normalizeProjectId(opts.project || opts.positionals[0], { prefixed: true });
    const tool = ctx.api === 'v1' ? 'get_project' : 'project_get';
    const res = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: tool, args: { name }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
    return { ok: true, api: ctx.api, project: res.parsed };
  }
  if (cmd === 'project-create') {
    const title = opts.title || opts.positionals[0];
    const tool = ctx.api === 'v1' ? 'create_project' : 'project_create';
    const res = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: tool, args: title ? { title } : {}, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
    return { ok: true, api: ctx.api, project: res.parsed };
  }
  if (cmd === 'send' || cmd === 'chat') {
    const projectId = normalizeProjectId(opts.project);
    const prompt = String(opts.prompt || opts.text || opts.positionals.join(' ') || '').trim();
    if (!prompt) throw new StitchCliError('STITCH_BAD_ARGS', 'Missing required --prompt <text> for send/chat.');
    if (ctx.api === 'v1') {
      const res = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: 'generate_screen_from_text', args: { projectId, prompt, ...(opts.device ? { deviceType: opts.device } : {}), ...(opts.model ? { modelId: opts.model } : {}), ...(opts.designSystem ? { designSystem: opts.designSystem } : {}) }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
      return { ok: true, api: 'v1', tool: 'generate_screen_from_text', result: opts.raw ? res.parsed : compactPayload(res.parsed) };
    }
    const res = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: 'conversation_send_message', args: { projectId, text: prompt, ...(opts.conversation ? { conversationId: opts.conversation } : {}), ...(splitCsv(opts.nodes) ? { canvasNodeIds: splitCsv(opts.nodes) } : {}), ...(splitCsv(opts.context) ? { contextPaths: splitCsv(opts.context) } : {}), ...(opts.model ? { modelId: opts.model } : {}), ...(opts.messageId ? { conversationMessageId: opts.messageId } : {}), ...(opts.noWait ? { waitForCompletion: false } : {}) }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
    return { ok: true, api: 'v2', tool: 'conversation_send_message', result: opts.raw ? res.parsed : compactPayload(res.parsed) };
  }
  if (cmd === 'conversations') {
    const res = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: 'conversation_list', args: { projectId: normalizeProjectId(opts.project), pageSize }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
    return { ok: true, api: ctx.api, result: res.parsed };
  }
  if (cmd === 'messages') {
    if (!opts.conversation) throw new StitchCliError('STITCH_BAD_ARGS', 'Missing --conversation <conversationId> for messages.');
    const res = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: 'conversation_list_messages', args: { projectId: normalizeProjectId(opts.project), conversationId: opts.conversation, pageSize }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
    return { ok: true, api: ctx.api, result: res.parsed };
  }
  if (cmd === 'canvas') {
    const res = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: 'canvas_list', args: { projectId: normalizeProjectId(opts.project), pageSize }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
    return { ok: true, api: ctx.api, result: res.parsed };
  }
  if (cmd === 'files' || cmd === 'screens') {
    const projectId = normalizeProjectId(opts.project);
    if (cmd === 'screens' || ctx.api === 'v1') {
      const target = ctx.api === 'v1' ? ctx : resolveEndpoint({ api: 'v1', url: opts.url, baseUrl: opts.baseUrl, env: ctx.env });
      const res = await callStitchTool({ url: target.url, apiKey: ctx.apiKey, name: 'list_screens', args: { projectId }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
      return { ok: true, api: 'v1', result: compactPayload(res.parsed) };
    }
    const res = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: 'file_list', args: { projectId, ...(opts.dir ? { directoryPath: opts.dir } : {}), pageSize }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
    return { ok: true, api: 'v2', result: res.parsed };
  }
  throw new StitchCliError('STITCH_BAD_ARGS', `Unknown command "${cmd}". Run with --help for usage.`);
}
