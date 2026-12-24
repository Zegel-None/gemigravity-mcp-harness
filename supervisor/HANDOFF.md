# Handoff: Gemigravity MCP Harness — Supervisor Control Plane (`supervisor/`)

## Session Metadata
- Updated: 2026-12-24 (+08:00)
- Repository: `Zegel-None/gemigravity-mcp-harness` (`supervisor/` unified monorepo layer)
- Branch: `main`
- Status: **v0.5.3+ (Commit 5: 3-Way Skill Mirroring, `gemigravity-dev v1.2.0`, & `:3006` `110s`/`105s` Gateway Timeout Clamp)** verified (`106/106` pytest + JS/Node/Vitest + `../scripts/verify_harness_sync.py --sync-skills` + `adr:verify` + TS `stage-gate` + `agnix`). Consolidates `97774fc`, `19be494`, `3062c30`, `8264e9c` (Commit 4 SSOT calibration & `DBG-02` compaction fix), and **Commit 5**: in-repo mirroring & Windows host sync of `../skills/self-debug-loop/SKILL.md`, `../skills/legacy-tech-debt/SKILL.md`, `../skills/session-handoff/SKILL.md`, and `skills/gemini-web/web-supervisor-director/SKILL.md`; Turn-1 Three-Axis Skill Composition hooks in `../AGENTS.md` & `../skills/gemigravity-dev/SKILL.md` (`v1.2.0`); residual `webcodex` preamble purge in `mcp/supervisor_mcp.py`; and physical timeout split (`gatewayEdge3006TimeoutSec = 110` < `120s` `SSEPlugin` `readTimeout` vs `gatewaySlot1TimeoutSec = 90` < `95s` DHS gRPC EOF) with upstream `resolveGatewayExecCeilingMs` (`105s`/`100s` Py soft on `edge3006-*`; `85s`/`80s` Py soft on `slot1-*`) in `../local-runtime/harness-stdio-shim.mjs`.

## Current State Summary

`supervisor/` is the Python & browser-extension orchestration control plane inside the unified `gemigravity-mcp-harness` monorepo. Driven by `../config/harness-policy.json` SSOT, it lets any local MCP host (**Google Antigravity**, **DeepSeek Harness / DSH**, **Codex**) orchestrate, supervise, or hands-free host logged-in **Google AI Studio Build** and **Google Gemini Web** tabs through an idempotently patched `MCP-SuperAssistant-G` (`v0.3.0`) browser extension and a loopback HTTP/SSE bridge (`127.0.0.1:17755`), working alongside `:3006` (AI Studio Build SSE gateway, `110s` requestTimeout / `105s` shim clamp) and `:3008` (Gemini Streamable HTTP MCP Hub).

## Codebase Understanding

### Architecture Overview

```text
Antigravity / DSH / Codex (Host + optional hooks/orchestrator_guard.py)
   │  stdio JSON-RPC (9 web_* tools)
   ▼
mcp/supervisor_mcp.py (+ mcp/mode_state.py zero-restart guard + mcp/watch_worker.py)
   │  HTTP + X-Supervisor-Token (127.0.0.1:17755)
   ▼
bridge/server.py (HTTP/SSE shared bridge + optional WebCodex HD PDF/Media facade)
   │  SSE push (/atp/events) + /supervisor/ack & /supervisor/heartbeat
   ▼
MCP-SuperAssistant-G v0.3.0 patched by extension/patch_extension.mjs
   ├─ background.js (SSE listener, tab registry, chrome.alarms 1m keepalive, URL allowlist)
   └─ content/index.iife.js (__mcpSupervisorHandleCmd + Plan B v3 watchdog + HD media injection)
        ├─ Google AI Studio Build (0% -> 100% heavy runs, global Custom instructions)
        └─ Google Gemini Web (iterative reviews, native '+' tool menu, file uploads)
```

### Critical Files

| File | Purpose | Key Anchors / Invariants |
|---|---|---|
| `bridge/server.py` | Loopback HTTP/SSE bridge (`127.0.0.1:17755`) + optional WebCodex HD PDF/media facade (`render_pdf_pages`, `read_media`) | Supports `--bridge-only` standalone mode; enforces Windows `SO_EXCLUSIVEADDRUSE`, extension-only CORS `Origin`, 40MB body limit (`413`), and 48-char random `X-Supervisor-Token` stored in `~/mcp-superassistant/supervisor-bridge.token`. |
| `mcp/supervisor_mcp.py` | Stateless Antigravity stdio MCP server exposing 9 `web_*` tools (including `web_download_media`) | Pure stdlib (`ThreadPoolExecutor(max_workers=4)` + `_stdout_lock`). Caps `web_wait_until_settled` at `140s` (default `120s`) so calls never hit Antigravity's `180s` hard MCP timeout. Early-exits on `env_var_required`, `needs_rescue`, `quota_exhausted`, `circuit_breaker_tripped`, `stalled`. |
| `extension/patch_extension.mjs` | Idempotent v0.3.0 patcher for upstream `MCP-SuperAssistant-G` (content script bundle + background service worker) | Accepts `--ext-dir` / `MCP_EXT_DIR`; creates pristine `.supervisor-backups/*.v0.3.0.bak` on first run; applies 18 exact-anchor patches and runs `node --check` on both outputs. |
| `hooks/orchestrator_guard.py` | Conversation-scoped 0%-coding Orchestrator Lock for Antigravity (`hooks.json`) | Stores per-conversation state in `<artifactDirectoryPath>/scratch/orchestrator_mode.json`. **Critical invariant**: `PreToolUse` and `Stop` MUST always return `{"decision": "allow"}` (never `{}`) when permitting. |
| `skills/web-supervisor/SKILL.md` | Unified cross-host dual-mode Skill (`direct` two-stage hands-free hosting + `host` mode + `HANDOFF.md` baton) | Domain-agnostic; passes `agnix --target antigravity` with 0 errors. |
| `skills/web-orch/SKILL.md` | Dual-mode `/web-orch` slash command skill (old-chat handoff + minimal launch prompt; new-chat lock + `host` orchestrator launch) | Keeps launch prompts concise (5 mandatory items only) and passes `agnix --target antigravity` with 0 errors. |
| `scripts/install.ps1` | Windows setup helper (pip deps, skills install, extension patch, tests, config snippet output) | Never silently overwrites user's existing `mcp_config.json` or `hooks.json`; prints merged snippets with resolved paths. |
| `scripts/check_toolchain_updates.ps1` | Zero-rate-limit upstream version checker (GitHub `/releases/latest` HEAD redirect + npm registry) | Never auto-overwrites patched `MCP-SuperAssistant-G` even with `-AutoUpgrade`. |
| `tests/test_supervisor_bridge.mjs` | 11 VM-isolated behavioral tests directly extracting `__mcpSupervisorHandleCmd` from patched extension bundle | Covers inspect/dispatch/draft guard, Plan B rescue, `.bubble` turn splitting, sentinel backtick stripping, Gemini UI chrome stripping, AI Studio `custom_instructions`, Gemini `.gem-menu` + decoy `主菜单` guard, `envVarRequired` Secrets prompt detection, Build `Max` & Gemini `Deep Think` switching, and `extract_media`. |
| `tests/test_orchestrator_guard.py` | 16 behavioral tests for `hooks/orchestrator_guard.py` | Covers conversation isolation, source-edit deny, plan/doc allow, chained shell write deny, `call_mcp_tool` code-write deny, path traversal deny, `/compact` re-anchor, 1-turn bypass, negation guard, mid-sentence non-trigger guard, and `/web-orch` old-chat vs new-chat trigger precision. |

### Key Patterns Discovered

- **Reuse native extension adapters**: Always route text insertion, file attachment, form submission, draft snapshots, and native MCP instruction generation through `MCP-SuperAssistant-G`'s existing `Rn.getState().getActiveAdapter()`, `adapter.insertText`, `adapter.attachMediaFiles`, `adapter.submitForm`, and `yw()` instead of duplicating brittle browser automation.
- **Exact anchor patching**: `extension/patch_extension.mjs` always patches from pristine `*.v0.3.0.bak` backups via `replaceExact` (asserts uniqueness) and syntax-checks via `node --check`. If upstream `MCP-SuperAssistant-G` releases `v0.3.1+`, re-verify anchors before bumping.
- **Dual-section Global System Instructions**: AI Studio Build's `Custom instructions` is global across all Build chats. `web_build_instructions` enforces two explicit sections (`=== UNIVERSAL_ENGINEERING_RULES ===` + `=== ACTIVE_PROJECT: <name> ===`) so `clear_project` cleanly removes project state without wiping universal rules.

## Work Completed

### Tasks Finished

- [x] Loopback HTTP/SSE bridge (`bridge/server.py`) with `SO_EXCLUSIVEADDRUSE`, token auth, strict extension CORS, `413` payload cap, HD PDF/image rendering (`render_pdf_pages`, `read_media`), and standalone `--bridge-only` mode (verified `200 OK` on `/supervisor/health`).
- [x] Stateless Antigravity MCP server (`mcp/supervisor_mcp.py`) with 8 tools, concurrent request handling, `140s` slice ceiling, early-exit anomaly detection, and telemetry cross-referencing.
- [x] Idempotent `MCP-SuperAssistant-G v0.3.0` patcher (`extension/patch_extension.mjs`) verified in clean-room dry-run (`18` patches + `8/8` VM tests pass) and live-verified on Edge against both AI Studio Build and Gemini Web:
  - Live-verified: AI Studio Build 0→100% tool execution loop + Plan B-1 auto-rescue + clean `[[SUPERVISOR_DONE]]` readback.
  - Live-verified: AI Studio Build Global `Custom instructions` (`set_project` → `get` → `clear_project` → `get`).
  - Live-verified: Gemini Web `.md` file attachment upload, clean reply extraction, and native `+` menu switching (`Canvas`, `Deep Research`, and end-to-end `Google Search` via Antigravity MCP).
- [x] Conversation-scoped `hooks/orchestrator_guard.py` passing `14/14` automated tests.
- [x] Antigravity & Gemini Director Skills (`skills/web-supervisor/SKILL.md`, `skills/web-orch/SKILL.md`, `skills/gemini-web/web-supervisor-director/SKILL.md`) plus mirrored methodology skills (`../skills/self-debug-loop/SKILL.md`, `../skills/legacy-tech-debt/SKILL.md`, `../skills/session-handoff/SKILL.md`) synchronized across repo and `~/.gemini/config/skills/` via `../scripts/verify_harness_sync.py --sync-skills` and passing `agnix --target antigravity`.
- [x] v1.1 upgrades implemented and verified in VM/unit tests (`11/11` VM tests + `14/14` Hook tests):
  - AI Studio Build `Enter your environment variable to continue` Secrets prompt detection (`env_var_required` state + immediate early-exit in `web_wait_until_settled`).
  - Thinking/model tier switching (`thinking_level` in `web_dispatch_task`: `default`/`max` on AI Studio Build, `deep_think`/`pro`/`flash`/`neon` on Gemini Web).
  - Generated media & Canvas local download (`extract_media` + `web_download_media` MCP tool with path-traversal-safe filenames).

### Files Modified

| File | Changes | Rationale |
|---|---|---|
| `bridge/server.py` | Parameterized WebCodex/log paths + added `--bridge-only` standalone mode | Works out-of-the-box on any machine with or without WebCodex. |
| `mcp/supervisor_mcp.py` | Purged residual `webcodex` preambles, added `<REPO>/AGENTS.md` + `<60s` `:3006` exec rule, and synced SSOT watermarks | Zero hardcoded user paths or retired WebCodex references; stdlib-only. |
| `extension/patch_extension.mjs` | Added `--ext-dir` / `--backup-dir` / `MCP_EXT_DIR` CLI flags + auto-backup | Portable patching against any user's unpacked `MCP-SuperAssistant-G v0.3.0`. |
| `hooks/orchestrator_guard.py` | Packaged conversation-scoped 0%-coding Orchestrator Lock | Opt-in per conversation; safe `{"decision": "allow"}` default. |
| `scripts/install.ps1` | Added Windows setup helper + config snippet renderer | One-command setup without clobbering existing Antigravity configs. |
| `README.md` / `README_EN.md` | Added full bilingual docs, architecture diagram, and security model | Enables external users to install and verify in 5 steps. |

### Decisions Made

| Decision | Options Considered | Rationale |
|---|---|---|
| Ship `patch_extension.mjs` instead of redistributing upstream extension files | Redistribute forked extension vs. ship idempotent patcher | Avoids third-party bundle bloat and licensing ambiguity; stays transparent and auditable against upstream `MCP-SuperAssistant-G v0.3.0`. |
| Reuse `127.0.0.1:17755` HTTP/SSE bridge with `--bridge-only` flag | Dedicated second daemon vs. shared bridge | Zero extra ports/processes for WebCodex users, while non-WebCodex users can run `python bridge/server.py --bridge-only` with zero extra dependencies. |
| Cap `web_wait_until_settled` at `140s` per slice | Long blocking wait vs. sliced wait + `schedule` wakeups | Antigravity enforces a hard `180s` MCP tool deadline; `120s` slices + native `schedule` wakeups guarantee zero mid-run timeouts and zero-token sleeping during 10–30 min Build runs. |
| Make `orchestrator_guard.py` opt-in per conversation | Global always-on lock vs. per-conversation state file | Normal coding conversations remain 100% unaffected; only conversations explicitly activating `开启网页编排模式` are locked. |

## Pending Work

### Immediate Next Steps

1. **Live-verify v1.1 features after reloading Edge extension & `web-supervisor` MCP** (currently VM/unit-tested 11/11, zero quota spent yet):
   - `web_dispatch_task(..., thinking_level="max")` on AI Studio Build and `thinking_level="deep_think"` on Gemini Web.
   - `web_download_media(tab_id, save_dir)` on a real Gemini generated image/video or open Canvas panel.
   - `env_var_required` live diagnosis on an AI Studio Build tab showing `Enter your environment variable to continue`.
   - `web_intervene(action="start_research")` on a live Gemini Deep Research plan + long-horizon `schedule` wakeup patrol.
2. **Cross-platform polish (optional v1.2)**: Add a macOS/Linux shell installer alongside `scripts/install.ps1` and add a GitHub Actions CI workflow running `tests/test_orchestrator_guard.py`, `py_compile`, and `node --check`.
3. **Upstream `MCP-SuperAssistant-G` version resilience**: Add an anchor health-check mode (`patch_extension.mjs --check-only`) so users can verify compatibility before upgrading upstream extension versions.

### Blockers / Open Questions

- [ ] **GitHub CLI inside Antigravity proxy sandbox**: Windows `gh.exe` (Go `crypto/x509`) ignores `SSL_CERT_FILE` for Antigravity's local HTTPS proxy cert; run `gh` create/push commands from a regular host PowerShell terminal instead.
- [ ] **Upstream UI selector drift**: Google periodically updates Gemini's Angular `.gem-menu` labels (currently Chinese `"上传和工具"` / English `"Upload and tools"`) and AI Studio Build's Settings dialog (`button[aria-label="设置"|"Settings"]`, `#custom-si-textarea`). Keep `geminiToolWarning` diagnostic sampling intact so drift is diagnosable in 1 turn.

### Deferred Items

- Automated browser-side `Publish` / `GitHub` / `Integrations` clicking inside AI Studio Build Settings (intentionally kept human-confirmed due to cloud billing/deployment side effects; `web_build_instructions(mode_preset="cloud_publish_app")` prepares the app and hands off final publish click to the user).
- Multi-browser native packaging (Chrome Web Store / Edge Add-ons release) — deferred while tracking upstream `MCP-SuperAssistant-G`.

## Context for Resuming Agent

### Important Context

- **Unified Monorepo Layout & Unpacked Extension Target**:
  - `supervisor/` now lives inside the single unified monorepo `gemigravity-mcp-harness` (`../config/harness-policy.json` is the cross-language SSOT).
  - The unpacked browser extension lives in a separate tools directory patched via `node extension/patch_extension.mjs --ext-dir <path>`; **never hardcode usernames or private secrets into tracked source**, **keep every `:3006` `ctx_execute` `< 60s`**, and **never self-kill `:3006` / `:3008` gateways from inside a worker's `ctx_execute`** (note: host should reload `edge-3006` while workers are idle so in-memory `supergateway` picks up `requestTimeout: 110000`).
- **What IS live-verified vs. NOT YET live-verified**: Never claim `start_research`, `image`/`video`/`music` toggles, or multi-hour `schedule` wakeups are live-tested until explicitly executed against real tabs and verified with output.
- **Keep all Skills and tool descriptions 100% domain-agnostic**: Do not tie examples or presets to any single private project.

### Assumptions Made

- Target extension base is upstream `MCP-SuperAssistant-G v0.3.0` (`manifest_version: 3`, unpacked mode in Edge or Chrome).
- Antigravity exposes `PreInvocation`, `PreToolUse`, `PostToolUse`, and `Stop` hook events and enforces the `{"decision": "allow" | "deny" | "continue"}` contract.
- Python 3.11+ (`tomllib` in stdlib) and Node.js 18+ are installed on the host.

### Potential Gotchas

1. **Antigravity `PreToolUse` / `Stop` Hook `{}` Trap**: Returning `{}` from `PreToolUse` or `Stop` is treated as a **DENY** by Antigravity 2.0 and will immediately block every tool call in the workspace! Always return `{"decision": "allow"}` on every allow, error-fallback, and inactive path in `hooks/orchestrator_guard.py`.
2. **Extension `chrome.runtime.onMessage` Swallowing**: `MCP-SuperAssistant-G`'s `ContextBridge.handleChromeMessage` synchronously replies `{received: true}` to any message lacking `expectResponse: true`. Every `chrome.tabs.sendMessage` for `supervisor:cmd` in `background.js` MUST include `expectResponse: true`.
3. **Gemini `+` Button Decoy Trap**: Never match bare `"菜单"` when searching for Gemini's composer `+` button — it will hit the top-left hamburger sidebar (`aria-label="主菜单"`). Always search `.leading-actions-wrapper` first and explicitly exclude `主菜单|Main menu|侧边栏`.
4. **Gemini `.gem-menu` Hover-then-Click Trap**: Gemini's `+` menu uses Angular `.gem-menu` and `.gem-menu.submenu-gem-menu` (NOT `.mat-mdc-menu-panel`). Dispatch `pointerenter`/`mouseenter`/`mouseover` on `更多工具` (`More tools`) and wait ~320ms BEFORE clicking, so hover-opened submenus aren't immediately toggled closed by an unnecessary click.
5. **AI Studio Build `Custom instructions` Textarea Trap**: Never scan generic `textarea` across `document` when editing Build custom instructions — always target `textarea#custom-si-textarea` inside `mat-dialog-container`, otherwise edits hit the outer chat composer and `Save changes` stays disabled.
6. **Windows Port Hijacking**: `ThreadingHTTPServer` on Windows must set `allow_reuse_address = False` and `SO_EXCLUSIVEADDRUSE`; otherwise a duplicate process can silently bind `127.0.0.1:17755` alongside the real bridge.
7. **Antigravity MCP Schema Cache**: Editing `mcp/supervisor_mcp.py` does not hot-reload tool schemas inside a running Antigravity session — remind the user to restart/toggle `web-supervisor` in Antigravity MCP settings after schema changes.

## Environment State

### Services & Ports
- Loopback Supervisor/ATP Bridge: `http://127.0.0.1:17755` (`/supervisor/health`, `/supervisor/state`, `/supervisor/rpc`, `/atp/events`)
- Optional WebCodex Upstream Server: `http://127.0.0.1:7750/mcp`
- Optional MCP SuperAssistant Proxy: `http://localhost:3006`

### Key Environment Variables (Names Only)
- `ATP_BRIDGE_HOST`, `ATP_BRIDGE_PORT`
- `MCP_SUPERASSISTANT_DIR`
- `MCP_EXT_DIR`, `MCP_EXT_BACKUP_DIR`
- `WEBCODEX_UPSTREAM_URL`, `WEBCODEX_TOKEN_PATH`, `WEBCODEX_PROJECT_REGISTRY_DIR`

### Quick Verification Commands

Run these from the repository root before and after any code changes:

```powershell
# Run from monorepo root (always use py -3.14 for pytest on this workstation):
py -3.14 scripts/verify_harness_sync.py --sync-skills
npm run adr:verify
py -3.14 -m pytest supervisor/tests -q
node supervisor/tests/test_extension_net_tap.mjs
node supervisor/tests/test_supervisor_bridge.mjs --ext-dir "<path-to-patched-mcp-superassistant-g>"
npm --prefix local-runtime run test:v05
node local-runtime/engines/stage-gate.mjs --target . --profile ts
```
