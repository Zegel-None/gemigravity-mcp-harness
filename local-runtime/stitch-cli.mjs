#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSecrets, resolveCredentials, resolveEndpoint } from './stitch/config.mjs';
import { dispatchCommand } from './stitch/commands.mjs';

const BOOL_FLAGS = new Set(['help', 'h', 'raw', 'no-wait', 'no-screenshots']);
const VALUE_FLAGS = {
  '--api': 'api',
  '--url': 'url',
  '--base-url': 'baseUrl',
  '--api-key-env': 'apiKeyEnv',
  '--mcp-config': 'mcpConfigPath',
  '--timeout-ms': 'timeoutMs',
  '--args': 'argsJson',
  '--json-file': 'jsonFile',
  '--out-dir': 'outDir',
  '--out-file': 'outFile',
  '--project': 'project',
  '--title': 'title',
  '--prompt': 'prompt',
  '--text': 'text',
  '--conversation': 'conversation',
  '--nodes': 'nodes',
  '--context': 'context',
  '--model': 'model',
  '--message-id': 'messageId',
  '--device': 'device',
  '--design-system': 'designSystem',
  '--dir': 'dir',
  '--path': 'path',
  '--paths': 'paths',
  '--name': 'name',
  '--screen': 'screen',
  '--width': 'width',
  '--height': 'height',
  '--render-width': 'renderWidth',
  '--render-height': 'renderHeight',
  '--limit': 'limit',
  '--filter': 'filter',
  '--format': 'format',
};

export function parseStitchArgs(argv = []) {
  const opts = { api: 'v2', positionals: [], jsonOutput: false };
  let command = '';
  for (let i = 0; i < argv.length; i++) {
    const tok = String(argv[i]);
    if (tok === '--help' || tok === '-h') { opts.help = true; continue; }
    if (tok === '--raw') { opts.raw = true; continue; }
    if (tok === '--no-wait') { opts.noWait = true; continue; }
    if (tok === '--no-screenshots') { opts.noScreenshots = true; continue; }
    if (tok === '--json') {
      const next = argv[i + 1];
      if (command === 'call' && typeof next === 'string' && next.trim().startsWith('{') && !opts.argsJson) {
        opts.argsJson = next;
        i++;
      } else {
        opts.jsonOutput = true;
      }
      continue;
    }
    const eqIdx = tok.indexOf('=');
    if (tok.startsWith('--') && eqIdx > 2) {
      const flag = tok.slice(0, eqIdx);
      const val = tok.slice(eqIdx + 1);
      if (flag === '--json' && val.trim().startsWith('{')) { opts.argsJson = val; continue; }
      const mapped = VALUE_FLAGS[flag];
      if (mapped) { opts[mapped] = val; continue; }
    }
    if (VALUE_FLAGS[tok]) {
      const val = argv[++i];
      if (val === undefined) {
        const err = new Error(`Flag ${tok} requires a value.`);
        err.code = 'STITCH_BAD_ARGS';
        throw err;
      }
      opts[VALUE_FLAGS[tok]] = val;
      continue;
    }
    if (tok.startsWith('-') && !BOOL_FLAGS.has(tok.replace(/^-+/, ''))) {
      const err = new Error(`Unknown flag: ${tok}`);
      err.code = 'STITCH_BAD_ARGS';
      throw err;
    }
    if (!command) command = tok;
    else opts.positionals.push(tok);
  }
  if (opts.format === 'json') opts.jsonOutput = true;
  if (opts.timeoutMs !== undefined) opts.timeoutMs = Number(opts.timeoutMs);
  return { command, opts };
}

export function formatHumanOutput(command, data) {
  if (command === 'doctor') {
    const lines = [`Stitch CLI Doctor (auth=${data.auth.source}, keyLen=${data.auth.keyLength}, ok=${data.ok})`];
    for (const ep of data.endpoints) {
      lines.push(ep.ok
        ? `  [${ep.api.toUpperCase()}] READY ${ep.url} -> ${ep.toolCount} tools (${ep.latencyMs}ms)`
        : `  [${ep.api.toUpperCase()}] FAIL  ${ep.url} -> ${ep.error}`);
    }
    return lines.join('\n');
  }
  if (command === 'tools') {
    const lines = [`Stitch ${data.api.toUpperCase()} Tools (${data.count}) — ${data.url}`];
    for (const t of data.tools) {
      const sig = t.params.map((p) => (t.required.includes(p) ? `*${p}` : p)).join(', ');
      lines.push(`  - ${t.name}(${sig}): ${t.summary}`);
    }
    return lines.join('\n');
  }
  if (command === 'projects') {
    const lines = [`Stitch ${data.api.toUpperCase()} Projects (${data.count})`];
    for (const p of data.projects) {
      lines.push(`  - ${p.name} | ${p.projectType || 'V1'} | ${p.title || '(untitled)'} | updated=${p.updateTime || '-'}`);
    }
    return lines.join('\n');
  }
  return JSON.stringify(data, null, 2);
}

export const USAGE_TEXT = `stitch-cli — Zero-MCP-Schema Google Stitch V2/V1 Local CLI
Usage:
  node local-runtime/stitch-cli.mjs [--api v2|v1] [--json] <command> [options]
Commands:
  doctor                                         Probe auth & V2 (32 tools) + V1 (18 tools)
  tools [--filter <q>]                           List available tools & signatures
  schema <tool>                                  Print exact JSON Schema for <tool>
  call <tool> [--json '{...}'|--json-file <p>] [--out-dir <dir>]  Call any Stitch tool
  projects [--limit 20] [--filter <expr>]        List Stitch projects
  project-get <id> | project-create --title <t>  Inspect or create a Stitch project
  send --project <id> --prompt <text> [--no-wait] Send prompt to V2 agent (or V1 screen gen)
  conversations | messages | canvas | files | screens --project <id>
  pull --project <id> --out-dir <dir> [--paths p1,p2] [--render-width 1280]
  download --project <id> --path <p> --out-dir <dir>  (V1: --name projects/.../files/...)
  render --project <id> --path <htmlPath> --out-dir <dir> [--width 1280]`;

export async function runCli(argv = process.argv.slice(2), deps = {}) {
  const env = deps.env || process.env;
  const stdout = deps.stdout || ((s) => process.stdout.write(s));
  const stderr = deps.stderr || ((s) => process.stderr.write(s));
  const knownSecrets = [];
  let jsonMode = argv.includes('--json') || argv.includes('--format=json');
  try {
    const { command, opts } = parseStitchArgs(argv);
    jsonMode = opts.jsonOutput;
    if (opts.help || !command || command === 'help') { stdout(USAGE_TEXT + '\n'); return 0; }
    const cred = resolveCredentials({ apiKeyEnv: opts.apiKeyEnv, mcpConfigPath: opts.mcpConfigPath, env, homeDir: deps.homeDir });
    knownSecrets.push(cred.apiKey);
    const endpoint = resolveEndpoint({ api: opts.api, url: opts.url, baseUrl: opts.baseUrl, env });
    const data = await dispatchCommand(command, { api: endpoint.api, url: endpoint.url, apiKey: cred.apiKey, cred, env, fetchImpl: deps.fetchImpl }, opts);
    const rendered = opts.jsonOutput ? JSON.stringify(data, null, 2) : formatHumanOutput(command, data);
    stdout(redactSecrets(rendered, knownSecrets) + '\n');
    return data?.ok === false ? 1 : 0;
  } catch (err) {
    const code = err?.code || 'STITCH_ERROR';
    const safeMsg = redactSecrets(err?.message || String(err), knownSecrets);
    if (jsonMode) {
      stderr(JSON.stringify({ ok: false, code, error: safeMsg, ...(err?.recoveryHint ? { recoveryHint: err.recoveryHint } : {}), ...(err?.mutatingGeneration !== undefined ? { mutatingGeneration: err.mutatingGeneration, retried: Boolean(err.retried) } : {}) }, null, 2) + '\n');
    } else {
      stderr(`[${code}] ${safeMsg}\n`);
    }
    return code === 'STITCH_BAD_ARGS' ? 2 : 1;
  }
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  runCli().then((code) => process.exit(code));
}
