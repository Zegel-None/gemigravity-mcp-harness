import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_STATUSES = Object.freeze(['ready', 'dormant_installed', 'missing_optional']);

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function findExecutable(binName, fallbackPaths = []) {
  const whereCmd = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const res = spawnSync(whereCmd, [binName], {
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: 2000
    });
    if (res.status === 0 && res.stdout) {
      const first = res.stdout.trim().split(/\r?\n/).map(s => s.trim()).find(Boolean);
      if (first) return first;
    }
  } catch {
    // fall through
  }
  for (const candidate of fallbackPaths) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return '';
}

function probeCliVersion(execPath, args = ['--version']) {
  if (!execPath) return '';
  try {
    const res = spawnSync(execPath, args, {
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: 2500
    });
    const combined = ((res.stdout || '') + ' ' + (res.stderr || '')).trim();
    const firstLine = combined.split(/\r?\n/)[0]?.trim() || '';
    return firstLine.slice(0, 80);
  } catch {
    return '';
  }
}

function checkCli(id, binName, { args = ['--version'], fallbackPaths = [], skipVersionProbe = false, showPath = false } = {}) {
  const resolvedPath = findExecutable(binName, fallbackPaths);
  if (!resolvedPath) {
    return {
      id,
      category: 'cli',
      status: 'missing_optional',
      target: binName,
      detail: 'Not found in PATH'
    };
  }
  const version = skipVersionProbe ? '' : probeCliVersion(resolvedPath, args);
  const baseDetail = version || 'Executable present';
  return {
    id,
    category: 'cli',
    status: 'ready',
    target: resolvedPath,
    detail: showPath ? (baseDetail + ' (' + resolvedPath + ')') : baseDetail
  };
}

async function checkHttpHealth(id, url, timeoutMs = 1500) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const body = (await res.text()).trim().slice(0, 60);
    if (res.ok) {
      return {
        id,
        category: 'endpoint',
        status: 'ready',
        target: url,
        detail: 'HTTP ' + res.status + (body ? ' (' + body + ')' : '')
      };
    }
    return {
      id,
      category: 'endpoint',
      status: 'missing_optional',
      target: url,
      detail: 'HTTP ' + res.status
    };
  } catch (err) {
    return {
      id,
      category: 'endpoint',
      status: 'missing_optional',
      target: url,
      detail: 'Offline (' + (err?.code || err?.message || 'unreachable') + ')'
    };
  }
}

function checkTcpListen(id, port, host = '127.0.0.1', timeoutMs = 1200) {
  return new Promise(resolveCheck => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (listening, reason) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolveCheck({
        id,
        category: 'endpoint',
        status: listening ? 'ready' : 'missing_optional',
        target: host + ':' + port,
        detail: reason
      });
    };
    const timer = setTimeout(() => finish(false, 'TCP connect timeout'), timeoutMs);
    socket.once('connect', () => finish(true, 'TCP listening'));
    socket.once('error', err => finish(false, 'Not listening (' + (err?.code || 'closed') + ')'));
  });
}

function checkMcpOrPlugin(id, { homeDir, configObj, mcpObj, pluginDirName = '', mcpServerName = '', skillNames = [] }) {
  const pluginsRoot = join(homeDir, '.gemini', 'config', 'plugins');
  const mcpInstallRoot = join(homeDir, '.gemini', 'antigravity', 'mcp');
  const skillsRoot = join(homeDir, '.gemini', 'config', 'skills');

  if (pluginDirName) {
    const pluginPath = join(pluginsRoot, pluginDirName);
    const manifestPath = join(pluginPath, 'plugin.json');
    if (!existsSync(pluginPath)) {
      return {
        id,
        category: 'plugin',
        status: 'missing_optional',
        target: pluginPath,
        detail: 'Plugin directory not installed'
      };
    }
    const manifest = readJsonSafe(manifestPath);
    const ver = manifest?.version ? ('v' + manifest.version) : 'installed';
    const pluginCfg = configObj?.plugins?.[pluginDirName];
    const explicitlyDisabled = pluginCfg && pluginCfg.enabled === false;
    return {
      id,
      category: 'plugin',
      status: explicitlyDisabled ? 'dormant_installed' : 'ready',
      target: pluginPath,
      detail: explicitlyDisabled ? (ver + ' (installed, disabled in config.json)') : (ver + ' (enabled)')
    };
  }

  if (mcpServerName) {
    const serverCfg = mcpObj?.mcpServers?.[mcpServerName];
    const mcpDir = join(mcpInstallRoot, mcpServerName);
    const dirExists = existsSync(mcpDir);
    const matchedSkills = skillNames.filter(s => existsSync(join(skillsRoot, s)));
    if (!serverCfg && !dirExists) {
      return {
        id,
        category: 'mcp',
        status: 'missing_optional',
        target: mcpServerName,
        detail: 'Not found in mcp_config.json or antigravity/mcp'
      };
    }
    const isDisabled = serverCfg ? serverCfg.disabled === true : true;
    const endpoint = serverCfg?.command || serverCfg?.url || serverCfg?.serverUrl || mcpDir;
    const skillSuffix = matchedSkills.length > 0 ? (' + ' + matchedSkills.length + ' skills') : '';
    return {
      id,
      category: 'mcp',
      status: isDisabled ? 'dormant_installed' : 'ready',
      target: String(endpoint),
      detail: (isDisabled ? 'Installed but disabled in mcp_config.json' : 'Active in mcp_config.json') + skillSuffix
    };
  }

  return {
    id,
    category: 'plugin',
    status: 'missing_optional',
    target: id,
    detail: 'Unknown check target'
  };
}

export async function runEcosystemDoctor({ homeDir = os.homedir() } = {}) {
  const configObj = readJsonSafe(join(homeDir, '.gemini', 'config', 'config.json'));
  const mcpObj = readJsonSafe(join(homeDir, '.gemini', 'config', 'mcp_config.json'));

  const cliChecks = [
    checkCli('node', 'node', { args: ['--version'] }),
    checkCli('py', 'py', { args: ['-3.14', '--version'], fallbackPaths: ['C:\\Windows\\py.exe'] }),
    checkCli('rg', 'rg', { args: ['--version'], fallbackPaths: [join(homeDir, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links', 'rg.exe')] }),
    checkCli('bd', 'bd', { args: ['--version'], fallbackPaths: [join(homeDir, 'go', 'bin', 'bd.exe')] }),
    checkCli('nlm', 'nlm', { args: ['--version'], fallbackPaths: [join(homeDir, '.local', 'bin', 'nlm.exe')] }),
    checkCli('rclone', 'rclone', {
      args: ['--version'],
      showPath: true,
      fallbackPaths: [
        'D:\\Agent-Studio\\_tools\\rclone\\rclone.exe',
        'D:\\Tools\\rclone\\rclone.exe',
        'C:\\Program Files\\rclone\\rclone.exe',
        join(homeDir, 'scoop', 'shims', 'rclone.exe'),
        join(homeDir, '.local', 'bin', 'rclone.exe')
      ]
    }),
    checkCli('colab', 'colab', { args: ['--help'], skipVersionProbe: true, fallbackPaths: [join(homeDir, '.local', 'bin', 'colab.exe')] })
  ];

  const endpointChecks = await Promise.all([
    checkHttpHealth(':3006/healthz', 'http://127.0.0.1:3006/healthz'),
    checkHttpHealth(':17881/healthz', 'http://127.0.0.1:17881/healthz'),
    checkTcpListen(':17755', 17755, '127.0.0.1')
  ]);

  const integrationChecks = [
    checkMcpOrPlugin('stitch', {
      homeDir,
      configObj,
      mcpObj,
      mcpServerName: 'stitch',
      skillNames: ['stitch-design-md', 'stitch-extract-static-html', 'stitch-generate-design', 'stitch-react-components']
    }),
    checkMcpOrPlugin('colab-mcp', {
      homeDir,
      configObj,
      mcpObj,
      mcpServerName: 'colab-mcp'
    }),
    checkMcpOrPlugin('antigravity-flow', {
      homeDir,
      configObj,
      mcpObj,
      pluginDirName: 'antigravity-flow'
    }),
    checkMcpOrPlugin('agy-powertools', {
      homeDir,
      configObj,
      mcpObj,
      pluginDirName: 'agy-powertools'
    }),
    checkMcpOrPlugin('gemini-notebook-mcp', {
      homeDir,
      configObj,
      mcpObj,
      mcpServerName: 'gemini-notebook-mcp'
    })
  ];

  const checks = [...cliChecks, ...endpointChecks, ...integrationChecks];
  const summary = {
    total: checks.length,
    ready: checks.filter(c => c.status === 'ready').length,
    dormant_installed: checks.filter(c => c.status === 'dormant_installed').length,
    missing_optional: checks.filter(c => c.status === 'missing_optional').length
  };

  return {
    ok: true,
    schemaVersion: 1,
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    nodeVersion: process.version,
    summary,
    checks
  };
}

export function formatDoctorTable(report) {
  const pad = (str, len) => String(str).padEnd(len, ' ');
  const lines = [
    '=== Harness & Google Ultra Ecosystem Doctor ===',
    'Checked At : ' + report.checkedAt + ' (Node ' + report.nodeVersion + ')',
    'Summary    : ready=' + report.summary.ready + ', dormant_installed=' + report.summary.dormant_installed + ', missing_optional=' + report.summary.missing_optional + ' (total=' + report.summary.total + ')',
    '',
    pad('ID', 22) + pad('CATEGORY', 11) + pad('STATUS', 20) + 'DETAIL',
    '-'.repeat(88)
  ];
  for (const item of report.checks) {
    lines.push(
      pad(item.id, 22) +
      pad(item.category, 11) +
      pad(item.status, 20) +
      item.detail
    );
  }
  return lines.join('\n');
}

async function main() {
  const jsonMode = process.argv.includes('--json');
  const report = await runEcosystemDoctor();
  if (jsonMode) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(formatDoctorTable(report) + '\n');
  }
  process.exit(0);
}

const selfPath = fileURLToPath(import.meta.url);
const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]).toLowerCase() === resolve(selfPath).toLowerCase();
if (isMain) {
  main();
}
