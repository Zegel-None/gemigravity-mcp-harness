import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {defineConfig, type Plugin} from 'vite';
import type {TokenLedgerRecord, ToolTelemetryRecord} from './packages/shared-contracts/src/types.ts';
import {
  normalizeTokenLedgerRow,
  normalizeToolTelemetryRow,
} from './packages/ab-benchmark/src/normalize.ts';
import {
  parseLocalDoctorJson,
  type LocalEcosystemDoctorReport,
} from './packages/ultra-ecosystem-kit/src/router-engine.ts';

const DOCTOR_CACHE_TTL_MS = 15_000;

interface BridgeWorkerSummary {
  id: string;
  status: string;
  label?: string;
}

async function fetchWithTimeout(url: string, timeoutMs = 1500): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {method: 'GET', signal: controller.signal});
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readTailJsonlLines(filePath: string, maxLines = 50): string[] {
  try {
    if (!fs.existsSync(filePath)) {
      return [];
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const nonEmpty = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    return nonEmpty.slice(-maxLines);
  } catch {
    return [];
  }
}

function parseBridgeWorkers(payload: unknown): BridgeWorkerSummary[] {
  if (!payload || typeof payload !== 'object') {
    return [];
  }
  const obj = payload as {workers?: unknown; tabs?: unknown};
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(obj.workers)
      ? obj.workers
      : Array.isArray(obj.tabs)
        ? obj.tabs
        : [];
  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .slice(0, 16)
    .map((item, idx) => {
      const id =
        typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : typeof item.tabId === 'number'
            ? `tab-${item.tabId}`
            : `worker-${idx + 1}`;
      const status =
        typeof item.status === 'string' && item.status.trim()
          ? item.status.trim()
          : item.active === true
            ? 'active'
            : 'online';
      const label =
        typeof item.label === 'string' && item.label.trim()
          ? item.label.trim()
          : typeof item.title === 'string' && item.title.trim()
            ? item.title.trim()
            : typeof item.site === 'string' && item.site.trim()
              ? item.site.trim()
              : undefined;
      return {
        id,
        status,
        ...(label ? {label} : {}),
      };
    });
}

async function probeBridge17755(): Promise<{
  bridge17755Online: boolean;
  bridgeWorkers: BridgeWorkerSummary[];
}> {
  const atpHealthRes = await fetchWithTimeout('http://127.0.0.1:17755/atp/health', 1500);
  if (atpHealthRes && atpHealthRes.ok) {
    let workers: BridgeWorkerSummary[] = [];
    try {
      const json = (await atpHealthRes.json()) as unknown;
      workers = parseBridgeWorkers(json);
    } catch {
      // ignore non-JSON body
    }
    return {bridge17755Online: true, bridgeWorkers: workers};
  }

  const healthRes = await fetchWithTimeout('http://127.0.0.1:17755/health', 1500);
  if (healthRes && healthRes.ok) {
    let workers: BridgeWorkerSummary[] = [];
    try {
      const json = (await healthRes.json()) as unknown;
      workers = parseBridgeWorkers(json);
    } catch {
      // ignore non-JSON health body
    }
    if (workers.length === 0) {
      const workersRes = await fetchWithTimeout('http://127.0.0.1:17755/workers', 1500);
      if (workersRes && workersRes.ok) {
        try {
          workers = parseBridgeWorkers((await workersRes.json()) as unknown);
        } catch {
          // ignore
        }
      }
    }
    return {bridge17755Online: true, bridgeWorkers: workers};
  }

  const workersRes = await fetchWithTimeout('http://127.0.0.1:17755/workers', 1500);
  if (workersRes && workersRes.ok) {
    let workers: BridgeWorkerSummary[] = [];
    try {
      workers = parseBridgeWorkers((await workersRes.json()) as unknown);
    } catch {
      // ignore
    }
    return {bridge17755Online: true, bridgeWorkers: workers};
  }

  return {bridge17755Online: false, bridgeWorkers: []};
}

function runDoctorScript(scriptPath: string, timeoutMs = 3000): Promise<LocalEcosystemDoctorReport | null> {
  return new Promise((resolve) => {
    try {
      if (!fs.existsSync(scriptPath)) {
        resolve(null);
        return;
      }
      execFile(
        process.execPath,
        [scriptPath, '--json'],
        {timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024},
        (_error, stdout) => {
          try {
            const text = typeof stdout === 'string' ? stdout.trim() : '';
            if (!text) {
              resolve(null);
              return;
            }
            resolve(parseLocalDoctorJson(text));
          } catch {
            resolve(null);
          }
        },
      );
    } catch {
      resolve(null);
    }
  });
}

function createLocalSnapshotPlugin(rootDir: string): Plugin {
  let cachedDoctor: {atMs: number; report: LocalEcosystemDoctorReport | null} | null = null;

  return {
    name: 'harness-local-readonly-snapshot',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/local-snapshot', async (req, res, next) => {
        if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
          next();
          return;
        }
        try {
          const doctorScriptPath = path.resolve(rootDir, 'local-runtime/ecosystem/ecosystem-doctor.mjs');
          const defaultLogDir = path.join(os.homedir(), 'mcp-superassistant');
          const ledgerPath = process.env.HARNESS_LEDGER_PATH || path.join(defaultLogDir, 'token-ledger.jsonl');
          const telemetryPath =
            process.env.HARNESS_TELEMETRY_PATH || path.join(defaultLogDir, 'tool-telemetry.jsonl');

          const nowMs = Date.now();
          const doctorPromise =
            cachedDoctor && nowMs - cachedDoctor.atMs < DOCTOR_CACHE_TTL_MS
              ? Promise.resolve(cachedDoctor.report)
              : runDoctorScript(doctorScriptPath, 3000).then((report) => {
                  cachedDoctor = {atMs: Date.now(), report};
                  return report;
                });

          const [gatewayRes, bridgeState, doctor] = await Promise.all([
            fetchWithTimeout('http://127.0.0.1:17881/healthz', 1500),
            probeBridge17755(),
            doctorPromise,
          ]);

          const gateway17881Ok = Boolean(gatewayRes && gatewayRes.ok);

          const ledgers: TokenLedgerRecord[] = [];
          for (const line of readTailJsonlLines(ledgerPath, 50)) {
            try {
              const parsed = JSON.parse(line) as Record<string, unknown>;
              const normalized = normalizeTokenLedgerRow(parsed);
              if (normalized) {
                ledgers.push(normalized);
              }
            } catch {
              // ignore malformed lines
            }
          }

          const telemetry: ToolTelemetryRecord[] = [];
          for (const line of readTailJsonlLines(telemetryPath, 50)) {
            try {
              const parsed = JSON.parse(line) as Record<string, unknown>;
              const normalized = normalizeToolTelemetryRow(parsed);
              if (normalized) {
                telemetry.push(normalized);
              }
            } catch {
              // ignore malformed lines
            }
          }

          const hasLiveData =
            gateway17881Ok ||
            bridgeState.bridge17755Online ||
            doctor !== null ||
            ledgers.length > 0 ||
            telemetry.length > 0;

          const body = JSON.stringify({
            collectedAtUtc: new Date().toISOString(),
            hasLiveData,
            gateway17881Ok,
            bridge17755Online: bridgeState.bridge17755Online,
            bridgeWorkers: bridgeState.bridgeWorkers,
            doctor,
            ledgers,
            telemetry,
          });

          res.statusCode = 200;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.end(body);
        } catch {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.end(
            JSON.stringify({
              collectedAtUtc: new Date().toISOString(),
              hasLiveData: false,
              gateway17881Ok: false,
              bridge17755Online: false,
              bridgeWorkers: [],
              doctor: null,
              ledgers: [],
              telemetry: [],
            }),
          );
        }
      });
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      createLocalSnapshotPlugin(import.meta.dirname),
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
        '@harness/shared-contracts': path.resolve(import.meta.dirname, 'packages/shared-contracts/src/index.ts'),
        '@harness/oauth-non-rotating': path.resolve(import.meta.dirname, 'packages/oauth-non-rotating/src/index.ts'),
        '@harness/google-core-bridge': path.resolve(import.meta.dirname, 'packages/google-core-bridge/src/index.ts'),
        '@harness/ultra-ecosystem-kit': path.resolve(import.meta.dirname, 'packages/ultra-ecosystem-kit/src/index.ts'),
        '@harness/ab-benchmark': path.resolve(import.meta.dirname, 'packages/ab-benchmark/src/index.ts'),
        '@harness/setup-cli': path.resolve(import.meta.dirname, 'packages/setup-cli/src/index.ts'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
