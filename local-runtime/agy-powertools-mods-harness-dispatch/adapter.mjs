import { spawn, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __ADAPTER_DIR = dirname(fileURLToPath(import.meta.url));
export const MONOREPO_ROOT = resolve(__ADAPTER_DIR, '..', '..');
export const ADAPTER_VERSION = '0.1.0';
export const DEFAULT_DISPATCHER_SCRIPT = join(MONOREPO_ROOT, 'supervisor', 'mcp', 'bd_dispatcher.py');
export const DEFAULT_SANDBOX_REPO = join(MONOREPO_ROOT, '.runtime', 'e2e-sandbox-repo');

const PYTHON_CANDIDATES = [
  { command: 'py', prefixArgs: ['-3.14'], label: 'py -3.14' },
  { command: 'C:\\Python315\\python.exe', prefixArgs: [], label: 'C:\\Python315\\python.exe' }
];

const SESSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;

function emit(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

async function readStdinRequest() {
  if (process.stdin.isTTY) return {};
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    raw += chunk;
  }
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const firstLine = trimmed.split(/\r?\n/)[0].trim();
  return JSON.parse(firstLine);
}

const SAFE_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

function isRegularFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isExistingDirectory(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isSafeBranchName(branch) {
  if (typeof branch !== 'string' || !SAFE_BRANCH_RE.test(branch)) return false;
  if (branch.includes('..') || branch.includes('//') || branch.endsWith('/') || branch.endsWith('.lock')) return false;
  return true;
}

export function resolveDispatcherScript(env = process.env) {
  const override = typeof env?.HARNESS_DISPATCHER_SCRIPT === 'string'
    ? env.HARNESS_DISPATCHER_SCRIPT.trim()
    : '';
  return override ? resolve(override) : DEFAULT_DISPATCHER_SCRIPT;
}

export function resolvePythonRuntime() {
  for (const candidate of PYTHON_CANDIDATES) {
    if (candidate.command.includes('\\') && !isRegularFile(candidate.command)) {
      continue;
    }
    try {
      const res = spawnSync(candidate.command, [...candidate.prefixArgs, '--version'], {
        encoding: 'utf8',
        shell: false,
        windowsHide: true,
        timeout: 2500
      });
      if (res.status === 0 && !res.error) {
        const ver = ((res.stdout || '') + ' ' + (res.stderr || '')).trim();
        return { ...candidate, pythonVersion: ver };
      }
    } catch {
      // try next
    }
  }
  return null;
}

export function buildDispatcherArgs(req = {}) {
  const rawModel = typeof req.model === 'string' && req.model.trim() && req.model.trim() !== 'default'
    ? req.model.trim()
    : 'auto';
  const permission = typeof req.permission === 'string' && req.permission.trim()
    ? req.permission.trim()
    : 'read-only';
  const rawCwd = typeof req.cwd === 'string' && req.cwd.trim()
    ? resolve(req.cwd.trim())
    : DEFAULT_SANDBOX_REPO;
  const prompt = typeof req.prompt === 'string' ? req.prompt : '';

  let maxTasks = 1;
  const maxMatch = prompt.match(/--max-tasks(?:=|\s+)(\d+)/i);
  if (maxMatch) {
    const parsed = Number.parseInt(maxMatch[1], 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 50) {
      maxTasks = parsed;
    }
  }

  const forceDryRun = rawModel === 'dry-run' || permission === 'read-only' || /(?:^|\s)--dry-run(?:\s|$)/i.test(prompt);
  const noJudge = /(?:^|\s)--no-judge(?:\s|$)/i.test(prompt);

  const tokens = prompt.split(/\s+/).filter(Boolean);
  let baseBranch = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '--base-branch' && tokens[i + 1]) {
      if (isSafeBranchName(tokens[i + 1])) baseBranch = tokens[i + 1];
    } else if (tok.startsWith('--base-branch=')) {
      const candidate = tok.slice('--base-branch='.length);
      if (isSafeBranchName(candidate)) baseBranch = candidate;
    }
  }
  const newSession = tokens.includes('--new-session');

  const args = ['--repo', rawCwd, '--max-tasks', String(maxTasks)];
  if (baseBranch) args.push('--base-branch', baseBranch);
  if (newSession) args.push('--new-session');
  if (noJudge) args.push('--no-judge');
  if (forceDryRun) args.push('--dry-run');

  return {
    model: rawModel,
    permission,
    repoDir: rawCwd,
    maxTasks,
    baseBranch,
    newSession,
    dryRun: forceDryRun,
    args
  };
}

function handleProbe() {
  const pyRuntime = resolvePythonRuntime();
  const scriptPath = resolveDispatcherScript(process.env);
  const scriptExists = isRegularFile(scriptPath);
  const available = Boolean(pyRuntime && scriptExists);

  let error = '';
  if (!pyRuntime) {
    error = 'Python runtime not found (checked py -3.14 and C:\\Python315\\python.exe)';
  } else if (!scriptExists) {
    error = 'Dispatcher script not found: ' + scriptPath;
  }

  emit({
    available,
    version: ADAPTER_VERSION,
    defaultModel: 'auto',
    defaultEffort: 'medium',
    models: [
      {
        model: 'auto',
        displayName: 'Auto Multi-Pool Dispatch',
        description: 'Dispatch ready Beads tasks across eligible worker pools via bd_dispatcher.py.',
        contextWindow: 200000,
        supportedEfforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium'
      },
      {
        model: 'dry-run',
        displayName: 'Dry-Run Plan Inspector',
        description: 'Inspect ready Beads tasks and pool quota routing without writing to disk (--dry-run).',
        contextWindow: 200000,
        supportedEfforts: ['low', 'medium', 'high'],
        defaultEffort: 'low'
      }
    ],
    ...(error ? { error } : {})
  });
}

function handleRun(req) {
  const plan = buildDispatcherArgs(req);
  const sessionId = typeof req.sessionId === 'string' && SESSION_ID_RE.test(req.sessionId)
    ? req.sessionId
    : ('hd_' + Date.now());
  const toolId = 'tool_bd_dispatcher_1';

  emit({
    type: 'init',
    sessionId,
    model: plan.model,
    contextWindow: 200000
  });
  emit({
    type: 'phase',
    phase: 'starting'
  });
  emit({
    type: 'phase',
    phase: 'tool'
  });
  emit({
    type: 'tool_start',
    id: toolId,
    name: 'bd_dispatcher'
  });

  if (!isExistingDirectory(plan.repoDir)) {
    const msg = 'Target repository directory not found: ' + plan.repoDir;
    emit({ type: 'tool_end', id: toolId, name: 'bd_dispatcher', ok: false, output: msg });
    emit({ type: 'error', code: 'repo-not-found', message: msg });
    process.exit(1);
  }

  const pyRuntime = resolvePythonRuntime();
  const scriptPath = resolveDispatcherScript(process.env);

  if (!pyRuntime) {
    const msg = 'Python runtime not found (checked py -3.14 and C:\\Python315\\python.exe)';
    emit({ type: 'tool_end', id: toolId, name: 'bd_dispatcher', ok: false, output: msg });
    emit({ type: 'error', code: 'python-not-found', message: msg });
    process.exit(1);
  }
  if (!isRegularFile(scriptPath)) {
    const msg = 'Dispatcher script not found: ' + scriptPath;
    emit({ type: 'tool_end', id: toolId, name: 'bd_dispatcher', ok: false, output: msg });
    emit({ type: 'error', code: 'script-not-found', message: msg });
    process.exit(1);
  }

  const childEnv = {
    ...process.env,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    BEADS_USE_DAEMON: '0'
  };
  const spawnCwd = plan.repoDir;
  const fullArgs = [...pyRuntime.prefixArgs, scriptPath, ...plan.args];

  let child;
  try {
    child = spawn(pyRuntime.command, fullArgs, {
      cwd: spawnCwd,
      env: childEnv,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (err) {
    const msg = 'Failed to spawn bd_dispatcher: ' + (err?.message || String(err));
    emit({ type: 'tool_end', id: toolId, name: 'bd_dispatcher', ok: false, output: msg });
    emit({ type: 'error', code: 'spawn-failed', message: msg });
    process.exit(1);
  }

  let stdoutFull = '';
  let stderrFull = '';
  let settled = false;

  child.stdout.setEncoding('utf8').on('data', chunk => {
    if (!chunk) return;
    stdoutFull += chunk;
    emit({ type: 'delta', text: chunk });
  });

  child.stderr.setEncoding('utf8').on('data', chunk => {
    if (!chunk) return;
    stderrFull += chunk;
  });

  child.once('error', err => {
    if (settled) return;
    settled = true;
    const msg = 'bd_dispatcher process error: ' + (err?.message || String(err));
    emit({ type: 'tool_end', id: toolId, name: 'bd_dispatcher', ok: false, output: msg });
    emit({ type: 'error', code: 'process-error', message: msg });
    process.exit(1);
  });

  child.once('close', code => {
    if (settled) return;
    settled = true;
    if (code !== 0) {
      const detail = (stderrFull.trim() || stdoutFull.trim() || ('bd_dispatcher exited with code ' + code)).slice(0, 3500);
      emit({ type: 'tool_end', id: toolId, name: 'bd_dispatcher', ok: false, output: detail });
      emit({ type: 'error', code: 'dispatcher-failed', message: detail });
      process.exit(typeof code === 'number' && code > 0 ? code : 1);
    }
    const finalText = stdoutFull.trim() || stderrFull.trim() || JSON.stringify({ ok: true, dryRun: plan.dryRun });
    if (!stdoutFull) {
      emit({ type: 'delta', text: finalText + '\n' });
    }
    emit({
      type: 'tool_end',
      id: toolId,
      name: 'bd_dispatcher',
      ok: true,
      output: finalText.slice(0, 3500)
    });
    emit({
      type: 'phase',
      phase: 'finishing'
    });
    emit({
      type: 'done',
      text: finalText,
      sessionId,
      model: plan.model
    });
    process.exit(0);
  });
}

async function main() {
  let req;
  try {
    req = await readStdinRequest();
  } catch (err) {
    emit({
      type: 'error',
      code: 'invalid-request-json',
      message: 'Invalid JSON on stdin: ' + (err?.message || String(err))
    });
    process.exit(1);
  }

  const action = typeof req?.action === 'string' && req.action.trim()
    ? req.action.trim()
    : (process.argv[2] || '').trim();

  if (action === 'probe') {
    handleProbe();
    return;
  }
  if (action === 'run') {
    handleRun(req || {});
    return;
  }

  emit({
    type: 'error',
    code: 'unsupported-action',
    message: 'Unsupported or missing action: ' + (action || '<empty>')
  });
  process.exit(1);
}

const selfPath = fileURLToPath(import.meta.url);
const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]).toLowerCase() === resolve(selfPath).toLowerCase();
if (isMain) {
  main();
}
