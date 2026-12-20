import {Download, ExternalLink, Lock, ShieldAlert, ShieldCheck} from 'lucide-react';
import {
  WEB_JUMP_SHORTCUTS,
  type EcosystemHealthComponent,
} from '../domain/health-catalog.ts';

export interface GoogleEcosystem13GridProps {
  items: EcosystemHealthComponent[];
  onExportBundle: () => void;
  lastBundleExportUtc: string | null;
}

function StatusLabel({item}: {item: EcosystemHealthComponent}) {
  if (item.state === 'locked') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-400">
        <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{item.statusText}</span>
      </span>
    );
  }
  if (item.state === 'circuit_breaker') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-400">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{item.statusText}</span>
      </span>
    );
  }
  if (item.state === 'guarded') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-300">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{item.statusText}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400">
      <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{item.statusText}</span>
    </span>
  );
}

export function GoogleEcosystem13Grid({
  items,
  onExportBundle,
  lastBundleExportUtc,
}: GoogleEcosystem13GridProps) {
  return (
    <section aria-labelledby="ecosystem-13-heading" className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 id="ecosystem-13-heading" className="text-lg font-semibold text-slate-100">
            04. Google Ecosystem 13-Component Health Matrix
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Fixed 13-item operational inventory across L0 quota pools, L1 0-token Workspace bridges, and Ultra offloaders.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {lastBundleExportUtc ? (
            <span className="text-xs font-mono tabular-nums text-emerald-400">
              Exported {lastBundleExportUtc}
            </span>
          ) : null}
          <button
            type="button"
            onClick={onExportBundle}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-sky-400 rounded-lg hover:bg-sky-300 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Export harness-bundle.json</span>
          </button>
        </div>
      </div>

      {/* 13-Item Grid */}
      <div
        data-testid="ecosystem-13-grid"
        className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
      >
        {items.map((item) => (
          <div
            key={item.id}
            data-testid={`health-item-${item.index}`}
            className={`border rounded-xl p-4 flex flex-col justify-between gap-3 ${
              item.state === 'locked' || item.state === 'circuit_breaker'
                ? 'border-rose-900/70 bg-slate-900/60'
                : 'border-slate-800 bg-slate-900/50'
            }`}
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                <span className="font-mono tabular-nums">
                  {String(item.index).padStart(2, '0')} · {item.tier} · {item.category}
                </span>
                {item.webJumpUrl ? (
                  <a
                    href={item.webJumpUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    aria-label={`Open ${item.label} in browser`}
                    className="inline-flex items-center gap-1 text-slate-400 hover:text-sky-300 transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>Jump</span>
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                ) : null}
              </div>
              <h3 className="text-sm font-semibold text-slate-100">{item.label}</h3>
              <p className="text-xs text-slate-400 leading-relaxed">{item.detail}</p>
            </div>

            <div className="pt-2 border-t border-slate-800/80">
              <StatusLabel item={item} />
            </div>
          </div>
        ))}
      </div>

      {/* Web-Jump Only Surfaces (No Headless DOM Scrapers) */}
      <div className="border border-slate-800 rounded-xl bg-slate-900/40 p-5 space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-200">
            Web-Jump Only Creative &amp; Studio Surfaces
          </h3>
          <span className="text-xs text-slate-500">
            Manual browser links only · Zero headless DOM automation
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {WEB_JUMP_SHORTCUTS.map((jump) => (
            <a
              key={jump.label}
              href={jump.url}
              target="_blank"
              rel="noreferrer noopener"
              className="group flex flex-col justify-between gap-1.5 p-3.5 rounded-lg border border-slate-800/90 hover:border-sky-400/50 bg-slate-950/60 transition-colors"
            >
              <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-100 group-hover:text-sky-300">
                <span>{jump.label}</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">{jump.note}</p>
            </a>
          ))}
        </div>
      </div>
    </section>
  );
}
