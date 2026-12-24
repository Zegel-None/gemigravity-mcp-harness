# Phase 2: Cross-Language SSOT Coding Standards, Safety Red Lines & Doc Sync

Load this guide before editing files in `gemigravity-mcp-harness` (`D:/Agent-Studio/gemigravity-mcp-harness`).

## 1. Cross-Language SSOT Law (`config/harness-policy.json`)

Never hardcode magic numbers in Python, JS, or TypeScript when they belong in `config/harness-policy.json`. All threshold edits start in `config/harness-policy.json` and must satisfy `supervisor/tests/test_monorepo_ssot_invariants.py`:

1. **Propagate Across All Consumers**:
   - **Python Control Plane**: Loaded dynamically via `supervisor/mcp/harness_policy.py` into `bd_dispatcher.py`, `supervisor_mcp.py` (long-poll timeouts, context/Carbon rotation watermarks, 5h brakes, bridge port/RPC timeout), `mode_state.py`, `token_ledger.py`, `bridge/server.py`, and `transport/quota_policy.py`.
   - **TypeScript Packages**: Imported directly from `config/harness-policy.json` via `packages/shared-contracts/src/validators.ts` (must remain runnable under native Node ESM without bundler magic; `tsconfig.json` `compilerOptions.rootDir` must stay `"."`).
   - **Local-Runtime Gateways & Shims**: Loaded dynamically via `local-runtime/harness-policy.mjs` across `harness-stdio-shim.mjs`, `lean-fs-mcp.mjs`, `ast-skeleton.mjs` (`astSkeletonBudgetBytes` inline hint vs `fileSkeletonDefaultBudgetBytes` / `fileSkeletonHardMaxBytes`), `repo-intel-mcp.mjs`, `peer-send-tool.mjs`, and `streamable-mcp-hub.mjs`. Keep `local-runtime/gateway-edge3006.json` (`requestTimeout = timeouts.gatewayEdge3006TimeoutSec * 1000 = 110000`, bounded `10s` below `MCP-SuperAssistant-G` `SSEPlugin` `readTimeout = 120000` ms) physically decoupled from `local-runtime/gateway-slot1.json` (`requestTimeout = timeouts.gatewaySlot1TimeoutSec * 1000 = 90000`, bounded `5s` below DHS `GeminiConnector` `95s` idle gRPC EOF). Upstream `local-runtime/harness-stdio-shim.mjs` (`resolveGatewayExecCeilingMs`) clamps `ctx_execute` `timeoutMs` to `105s` (`100s` Python soft timeout) on `edge3006-*` and `85s` (`80s` Python soft timeout) on `slot1-*`.
   - **Browser Extension Content Script**: Content scripts cannot `import` local disk JSON at runtime, so `SSOT_*` and `CONTEXT_LIMIT_TOKENS` constants in `supervisor/extension/runtime/supervisor_content.js` (injected via `supervisor/extension/patch_extension.mjs`) must mirror `sessionRotation` values 1-to-1 and satisfy monotonic inequalities (`0 < preDispatch < midTaskSoft < hardRotate <= hardLimit`).
2. **Preserve Strict Timeout Hierarchy Inequalities**:
   - `pythonSoftDefaultSec < shimDefaultTimeoutSec` and `shimDefaultTimeoutSec * 1000 < hubDefaultTimeoutMs`
   - `pythonSoftMaxSec * 1000 < hubDynamicMaxTimeoutMs`
   - `superviseLongPollDefaultSec <= superviseLongPollMaxSec <= gatewayEdge3006TimeoutSec - gatewayLongPollSafetyMarginSec` (`gatewayEdge3006TimeoutSec = 110 <= 115`; `gatewaySlot1TimeoutSec = 90 <= 90`)
   - `MAX_STALE_MINUTES` in `packages/google-core-bridge/assets/deadmans-switch.gs` `>= gasTriggerIntervalMinutes + gasMinJitterMarginMinutes`

## 2. Six Hard Safety & Hygiene Red Lines

1. **Never Self-Kill Active MCP Gateways from Worker `ctx_execute`**:
   - Never terminate `lean-fs-mcp.mjs`, `repo-intel-mcp.mjs`, `harness-stdio-shim.mjs`, or `context-mode` child processes, and never run `local-runtime/harness-services.ps1 -Action stop|restart` against `edge-3006` or `streamable-3008` from inside a web worker's `ctx_execute` (standing inside the gateway's own process tree severs the live MCP transport and triggers `REFUSED_SELF_KILL`). Request an external host restart when workers are idle.
2. **Protected AI Studio Apps & Zero Auto `new_app`**:
   - Keep `protectedApps.forbidAutoNewApp = true` and protect short App IDs `c076e051` and `96f9ea4b`. Context resets inside Build must use `new_session` (in-app `+`), never `new_app`.
3. **Zero Retired Split-Repo Path Regressions**:
   - `test_zero_legacy_repo_paths_in_active_source` scans `local-runtime/`, `packages/`, `apps/`, `skills/`, `config/`, and `supervisor/scripts/` and fails if retired pre-monorepo split directory names appear under the `Agent-Studio` path prefix. Always reference the unified monorepo root `D:/Agent-Studio/gemigravity-mcp-harness`.
4. **Single-Copy Asset Deduplication**:
   - Keep `local-runtime/ecosystem/ecosystem-router.json` and root `codegraph.json` as single canonical manifests (never recreate duplicate `ecosystem-router` JSON files inside `packages/ultra-ecosystem-kit/` or nested `codegraph` JSON files inside `supervisor/`).
5. **UI Craft, Zero Fake Controls & Same-Turn Orphan Deletion**:
   - When modifying `src/` or `apps/control-dashboard/`, read `docs/STITCH_UI_PLAYBOOK.md` first. Every UI button/toggle must bind real logic or tested state (zero fake placeholder buttons), and superseded `.ts/.tsx/.mjs/.py` files must be deleted in the same turn (`knip` 0 unused).
6. **UTF-8 Without BOM & LF Line Endings**:
   - Write all source, JSON, PowerShell, userscript, and Markdown files as UTF-8 without BOM with LF (`\n`) line endings. Never hardcode or print real API keys or tokens (`[REDACTED]` scrubbing required).

## 3. Living Documentation, Operational Skills & ADR Sync Matrix

Update affected docs in the **same turn** as code modifications:

| Change Trigger | Files to Update in Same Turn | Verification / Notes |
| :--- | :--- | :--- |
| Architectural mechanism, quota router, circuit breaker, or transport changed | Create/update MADR in `docs/adr/NNNN-*.md` + index in `docs/adr/README.md` | Use `npm run adr:new <slug>`; keep all 6 plain-Chinese sections (`## 一句话结论` .. `## 防回退红线`); pass `npm run adr:verify` |
| `config/harness-policy.json` thresholds, ports, or caps changed | Sync `supervisor_content.js` constants, `harness-stdio-shim.mjs` caps, `README.md` tables if cited | Pass `py -3.14 -m pytest supervisor/tests/test_monorepo_ssot_invariants.py -q` |
| Operational CLI flags, MCP tools (`:3006` / `:3008` / `supervisor_mcp.py`), or worker rules changed | `skills/gemigravity-harness/SKILL.md` and/or `supervisor/skills/*` + `README.md` | Keep operator playbooks aligned with actual tool schemas |
| Userscript (`local-runtime/userscripts/gemini-mcp-auto-allow-v6.user.js`) updated | Bump `@version` header + update tracked version references if applicable | Run relevant runtime/extension tests |
| **Any repo path, script, port, package, tool, or gate referenced in `gemigravity-dev` changed** | **Load `references/04-skill-self-evolution.md` and self-update `gemigravity-dev` + `CHANGELOG.md` immediately** | Enforced by `scripts/verify_harness_sync.py` |

When implementation and doc sync are finished, load `references/03-delivery-gates-and-release.md` (and `references/04-skill-self-evolution.md` if `gemigravity-dev` itself needed updates).
