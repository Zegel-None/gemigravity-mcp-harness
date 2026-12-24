# AGENTS.md - gemigravity-mcp-harness Engineering Entrypoint (Progressive Disclosure)

Monorepo Root: `D:/Agent-Studio/gemigravity-mcp-harness`

## 1. Progressive-Disclosure Skill Router (`skills/gemigravity-dev/`)

Do **not** load every engineering doc upfront. Read only the phase file matching your active work:

1. **Phase 1 - Onboarding & Code Graph** (fresh session triage, `git` vs transient handoff verification, querying `codebase_map` / `locate_symbol` / `inspect_symbol_and_callers` without blind paging):
   -> `skills/gemigravity-dev/references/01-onboarding-and-codegraph.md`
2. **Phase 2 - SSOT Coding Standards & Doc Sync** (`config/harness-policy.json` cross-language propagation, gateway non-self-kill rule, protected App IDs, plain-Chinese MADR creation, zero fake UI controls, same-turn dead-file deletion):
   -> `skills/gemigravity-dev/references/02-coding-ssot-and-sync.md`
3. **Phase 3 - Pre-Delivery Gates & Release Cadence** (`py -3.14 scripts/verify_harness_sync.py`, `py -3.14 -m pytest supervisor/tests -q`, `local-runtime` & TS workspace gates, 5-minor `MITNC-1.0` release cadence, 8-15 line pointer receipt):
   -> `skills/gemigravity-dev/references/03-delivery-gates-and-release.md`
4. **Phase 4 - Skill Self-Evolution & Version Control** (mandatory same-turn update + SemVer bump in `skills/gemigravity-dev/CHANGELOG.md` whenever repo paths, scripts, ports, tools, or invariants change):
   -> `skills/gemigravity-dev/references/04-skill-self-evolution.md`

*(Boundary: `skills/gemigravity-harness/` and `supervisor/skills/*` are operator playbooks for orchestrating AI worker pools; `skills/gemigravity-dev/` governs developing this monorepo itself.)*

## 2. Non-Negotiable Monorepo Red Lines

- **Single Source of Truth**: Thresholds, ports (`:17755/:3006/:3008/:17881`), caps, watermarks, timeouts, and CREU weights live in `config/harness-policy.json` first and are enforced by `py -3.14 -m pytest supervisor/tests/test_monorepo_ssot_invariants.py -q`.
- **Never Self-Kill Active Gateways**: Never kill stdio MCP children or restart `edge-3006` / `streamable-3008` from inside a worker's `ctx_execute`; delegate gateway restarts to the external host while workers are idle.
- **Skill Anti-Drift Gate**: Always run `py -3.14 scripts/verify_harness_sync.py` before finishing; if any path or script referenced in `skills/gemigravity-dev/` drifted, execute Phase 4 immediately.
