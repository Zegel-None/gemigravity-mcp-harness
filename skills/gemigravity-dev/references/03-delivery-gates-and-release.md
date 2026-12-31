# Phase 3: Graded Verification Gates, Release Cadence & Concise Reporting

Load this guide before declaring any `gemigravity-mcp-harness` task complete. Run all gates matching your touched layers from `D:\Agent-Studio\gemigravity-mcp-harness`.

## 1. Graded Pre-Delivery Verification Gates

> **`:3006` / `:17881` Gateway Timeout Guard**: `:3006` runs `gatewayEdge3006TimeoutSec = 110` (`< 120s` `MCP-SuperAssistant-G` `SSEPlugin` `readTimeout = 12e4`, with `local-runtime/harness-stdio-shim.mjs` clamping `edge3006-*` `ctx_execute` at `105s` / `100s` Py soft), while `:17881` runs `gatewaySlot1TimeoutSec = 90` (`< 95s` DHS `GeminiConnector` idle gRPC EOF, clamping `slot1-*` at `85s` / `80s` Py soft). Always run Gates 1-5 in **separate `< 60s` `ctx_execute` calls** rather than bundling all suites into one multi-minute command.

### Gate 1: Fast Monorepo Hygiene, ADR & Skill Self-Sync Gate (Always Run, `<3s`)

```powershell
py -3.14 scripts/verify_harness_sync.py
npm run adr:verify
```

- Verifies `config/harness-policy.json` schema integrity, confirms every repo path and npm script referenced inside `skills/gemigravity-dev/` still exists on disk, checks `SKILL.md` SemVer parity with `CHANGELOG.md`, verifies byte-identical mirror sync across local host skill directories, checks UTF-8 (no BOM) + LF hygiene on skill/governance docs, and validates all MADR files.

### Gate 2: Python Control Plane & Cross-Language SSOT Gate (Run Whenever `config/`, `supervisor/`, or `skills/` Changed)

```powershell
py -3.14 -m pytest supervisor/tests/test_monorepo_ssot_invariants.py -q
py -3.14 -m pytest supervisor/tests -q
node local-runtime/engines/stage-gate.mjs --target . --profile py
```

- **Critical Runtime Note**: Always invoke `py -3.14 -m pytest` (bare `python` resolves to Python 3.15 without `pytest`).
- If browser extension or bridge JS tests were touched, also run:
  ```powershell
  node supervisor/tests/test_supervisor_bridge.mjs
  node supervisor/tests/test_extension_net_tap.mjs
  ```

### Gate 3: Local-Runtime Gateways, Shims & Stitch CLI Gate (Run Whenever `local-runtime/` Changed)

```powershell
cd local-runtime
npm run test:v05
npm run test:stitch
node test-repo-intel-mcp.mjs
node test-harness-stdio-shim.mjs
node test-sync-build-zip.mjs
pwsh -NoProfile -ExecutionPolicy Bypass -File fix-winnat-ports.ps1 -CheckOnly
cd ..
```

### Gate 4: TypeScript Workspaces, Dashboard UI & Dead-Code Gate (Run Whenever `packages/`, `apps/`, `src/`, or `package.json` Changed)

```powershell
npm run typecheck
npm test
npm run build
node local-runtime/engines/stage-gate.mjs --target . --profile ts
```

- `stage-gate.mjs --profile ts` runs `biome` + `knip` to block lint/type regressions, orphan files, and dead exports.

### Gate 5: Code Graph Refresh & Skill Spec Lint (Run When Symbols or `skills/` Changed)

```powershell
node scripts/sync-repo-intel.mjs
agnix --target antigravity skills/gemigravity-harness/SKILL.md
agnix --target antigravity skills/gemigravity-dev/SKILL.md
agnix --target antigravity skills/self-debug-loop/SKILL.md
agnix --target antigravity skills/legacy-tech-debt/SKILL.md
agnix --target antigravity skills/session-handoff/SKILL.md
```

- Runs `agnix` across all `skills/*/SKILL.md` specs and refreshes `.runtime/blackboard/REPO_MAP_LIVE.md` + `codegraph.json`.

## 2. Commit, Release & Licensing Discipline (`docs/ORCHESTRATOR_CHARTER.md`)

1. **Hot-Effective Verification & Small Commits**: Verify changes live and create clean, scoped local commits once gates pass. Never run `git push` or publish a GitHub Release without explicit user/orchestrator authorization.
2. **5-Minor Release Cadence**: Minor commits accumulate locally; cut a GitHub Release only after every **5 minor milestones** or a **major architectural change** (updating `.runtime/blackboard/LIVE_STATE.json` when instructed).
3. **Default Open-Source License**: All public releases and headers follow the repository's **`MIT + No Claude` (`MITNC-1.0`)** licensing policy unless the user specifies otherwise.

## 3. Concise Pointer Delivery Receipt (Anti-Double-Output-Tax)

Never dump full file contents or long markdown documents already written to disk back into the chat response. Report in **8-15 lines**:

1. **Changed Files**: Added, modified, and deleted paths grouped cleanly by subsystem (`config/`, `local-runtime/`, `supervisor/`, `packages/`, `skills/`).
2. **Docs / ADRs / Skill Version Synced**: Exact living docs updated, ADR number (if any), and whether `gemigravity-dev` bumped version (e.g., `v1.0.0 -> v1.1.0`).
3. **Gate Receipts**: Exact commands executed with exit codes and pass counts.
4. **Pending Host Actions / Risks**: Explicitly note if an external host restart of `edge-3006` or `streamable-3008` is needed while workers are idle, or `None`.
