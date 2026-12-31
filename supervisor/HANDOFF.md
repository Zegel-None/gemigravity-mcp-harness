# Handoff: Gemigravity MCP Harness — Supervisor Control Plane (`supervisor/`)

## Session Metadata
- Updated: 2027-01-01 (+09:00)
- Repository: `Zegel-None/gemigravity-mcp-harness` (`supervisor/` unified monorepo layer)
- Branch: `main`
- Status: **v0.5.3+ (Commit 5 + Blind Red-Team Audit & `ISS-024` `:3008` 24h Session Persistence/Re-hydration)** verified (`110/110` pytest + `47/47` VM bridge + `10/10` net-tap + `5/5` streamable-hub + JS/Node/Vitest + `../scripts/verify_harness_sync.py` + `adr:verify` + TS & PY `stage-gate` + `agnix`). Consolidates `97774fc`, `19be494`, `3062c30`, `8264e9c` (Commit 4 SSOT calibration & `DBG-02` compaction fix), **Commit 5** (in-repo mirroring & Windows host sync of `../skills/self-debug-loop/SKILL.md`, `../skills/legacy-tech-debt/SKILL.md`, `../skills/session-handoff/SKILL.md`, and `skills/gemini-web/web-supervisor-director/SKILL.md`; Turn-1 Three-Axis Skill Composition hooks in `../AGENTS.md` & `../skills/gemigravity-dev/SKILL.md` `v1.2.1`; physical `:3006` `110s`/`105s` vs `:17881` `90s`/`85s` timeout split), and **ISS-020..ISS-024 + Blind Red-Team Hardening** (24h default `:3008` `Mcp-Session-Id` TTL + zero-secret `.runtime/streamable-3008-sessions.json` persistence & transparent restart re-hydration; fail-closed Gemini weak-model dispatch/nudge/subagent guards; per-channel `watch_worker` direct-pair telemetry isolation; Shadow-DOM/icon-ligature model-picker sanitization & `model_option_disabled` fast-fail; `urllib` `http`/`https` scheme guards; `0x08` backspace regex fix in `_TOOL_LOSS_SUBJECT_RE`; unconditional `{"decision": "allow"}` fallback on malformed/empty `orchestrator_guard` stdin; root `../pyproject.toml`; and `0` BOM/CRLF across all tracked files).

## Current State Summary

`supervisor/` is the Python & browser-extension orchestration control plane inside the unified `gemigravity-mcp-harness` monorepo. Driven by `../config/harness-policy.json` SSOT, it lets any local MCP host (**Google Antigravity**, **DeepSeek Harness / DSH**, **Codex**) orchestrate, supervise, or hands-free host logged-in **Google AI Studio Build** and **Google Gemini Web** tabs through an idempotently patched `MCP-SuperAssistant-G` (`v0.3.0`) browser extension and a loopback HTTP/SSE bridge (`127.0.0.1:17755`), working alongside `:3006` (AI Studio Build SSE gateway, `110s` requestTimeout / `105s` shim clamp) and `:3008` (Gemini Streamable HTTP MCP Hub).

## Codebase Understanding

### Goal & User-Journey Spine (`J1`–`J6`)

| ID | User Action / Entrypoint | Intended Real Outcome | Forbidden Silent Degradation | Real Boundary Verification |
|---|---|---|---|---|
| `J1` | Local daemon startup & port health (`local-runtime/harness-services.ps1`, `fix-winnat-ports.ps1`) | Start/monitor `:17755`, `:3006`, `:3008`, `:17881`, `:3000`, `watch-minimize` outside worker trees; refuse self-kill (`exit 2`) | Killing caller's active `:3006`/`:3008` gateway mid-turn or silently failing on WinNAT port exclusions | `harness-services.ps1 self-test` + `fix-winnat-ports.ps1 -CheckOnly` |
| `J2` | Gemini Web native Streamable HTTP MCP (`local-runtime/streamable-mcp-hub.mjs` on `:3008/mcp/<secret>`) | Expose 11 SSOT-capped tools with 24h `Mcp-Session-Id` TTL + zero-secret `.runtime/streamable-3008-sessions.json` persistence & transparent restart re-hydration | Returning `404` on pooled/restarted sessions (causing 0-tool turns) or `200` on forged/`DELETE`d/expired sessions | `node local-runtime/test-streamable-mcp-hub.mjs` (`5/5`, incl. `ISS-024`) |
| `J3` | AI Studio Build & Gemini Web dispatch (`mcp/supervisor_mcp.py`, `bridge/server.py`, `supervisor_content.js`, `supervisor_background.js`) | Fail-closed Gemini `Task` mode + strong model (`Carbon`/`Neon`) enforcement; mechanical grey-button force-click (`ISS-020`) unless triple-check confirms Build quota exhaustion | Silently submitting into Gemini `Chat` mode or downgraded `Helium`/`Auto` (`dispatch`, `nudge`, `web_subagent`), or false-locking Build on grey Send button | `node supervisor/tests/test_supervisor_bridge.mjs` (`47/47`) + `pytest` |
| `J4` | 0-token supervision & in-flight safety (`mcp/watch_worker.py`) | Honour `--frozen-generating-sec`, correlate `:3008`/`:3006` telemetry per channel (`ISS-023`), and 0s emergency-stop on mid-run `Helium` downgrade (`ISS-018`) | Premature `180s` abort during active `:3008` tools, cross-tab telemetry masking frozen peer, or letting downgraded weak model edit code | `py -3.14 -m pytest supervisor/tests/test_watch_worker.py` |
| `J5` | Pure-orchestrator conversation lock (`hooks/orchestrator_guard.py`) | Block local source writes when `/web-orch` is active while permitting docs/plans/read-only commands | Returning `{}` instead of `{"decision": "allow"}` on `PreToolUse`/`Stop` (including empty/malformed stdin) | `py -3.14 -m pytest supervisor/tests/test_orchestrator_guard.py` |
| `J6` | Cross-language SSOT, stage gates & skill anti-drift (`config/harness-policy.json`, `stage-gate.mjs`, `verify_harness_sync.py`) | 1:1 threshold/timeout parity across Python/Node/TS/Extension, UTF-8 no-BOM LF, 0 dead exports, 0 dependency cycles | Hardcoded drift, orphan exports, unvalidated `file://` `urllib` schemes, or stale skill mirrors | `verify_harness_sync.py` + `stage-gate --profile py/ts/sec` + `agnix` + `codegraph cycles` |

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

- [x] **P0 已修复（`ISS-020`）：AI Studio Build 发送键「假锁定」（`sendButtonAriaDisabled="true"`）机械强点 + 三重限额判定**：落地 `quota_policy.evaluate_build_quota_triple_check`、`supervisor_mcp._get_backend_build_quota_state` 与 `supervisor_content.js` 的 `evaluateBuildQuotaTripleCheck` + `mechanicalForceClickSendButton`——仅当 **(1) HTTP 429**、**(2) 后台 Build 额度记录已耗尽**、**(3) 发送键灰显**三者同时满足才确认限额拒绝点击；前两项未同时成立时，即使按钮灰显也直接机械强点提交（覆盖 `dispatch` 与 `rescue`，已补齐 VM Test C8 与 pytest 回归测试）。
- [x] **P0 已修复（`ISS-021` / `ISS-022`）：Gemini Web 任务模式实盘 `<side-navigation-v2>` / `<chat-spark-toggle>` 穿透、`#harness-mcp-v6-badge` 防伪造 Fail-Closed 与 `:3008` Streamable HTTP 有状态会话池**：移除误剪枝主聊天区的 `side-navigation-v2`（仅剪枝 `side-navigation-content, bard-sidenav`），排除 `#harness-mcp-v6-badge, [id^="harness-mcp"]` 防止假阳性 `nativeStreamableMcpMounted: true`，支持 `gem-segmented-button` / `gem-segmented-button-selected` 与 Shadow DOM / 单下拉切换器，强制 `geminiMode: "task"` Fail-Closed（`gemini_work_mode_toggle_not_found` / `gemini_task_mode_and_mcp_unready`），对齐 `readUiSelectedModel` 的 `helium`/`基础` 降级识别，并在 `../local-runtime/streamable-mcp-hub.mjs` 落地 `Mcp-Session-Id` 有状态会话池、JSON-only `Accept` 兼容（零 `406`）、全路由 CORS、11 工具 4 布尔 `annotations` 与多层编码日志脱敏（VM Test C9a–C9h `45/45` 全绿）。
- [x] **P0 已修复（`ISS-023`）：`watch_worker.py` 关联 `:3008` `streamable-*` / `:3006` `edge3006-*` 活跃工具遥测并严格遵守 `--frozen-generating-sec`**：`mcp/supervisor_mcp.py:_read_telemetry_summary` 支持按 `channel_mode` 关联无 `tabId` 的 `streamable-*` / `edge3006-*` shim 遥测记录（准确填充 `lastToolCallAgeSec`），`mcp/watch_worker.py:run_watcher` 移除 `is_placeholder_generating_hung` 的 `180.0s` 硬编码并联动 `frozen_generating_sec` 与 `lastToolCallAgeSec` 彻底消除 `:3008` 长工具链期间的 `generating_hung_placeholder` 误报（`evaluate_direct_pair` 亦按 `w_telem`/`d_telem` 独立判定双端冻结）；同时加固 `hooks/orchestrator_guard.py` 异常输入下的 `PreToolUse`/`Stop` `{"decision": "allow"}` 兜底。
- [x] **P0 已修复（`ISS-024`）：`:3008` `streamable-mcp-hub.mjs` 24 小时默认会话 TTL + `.runtime/streamable-3008-sessions.json` 零密钥持久化与透明重水合 + 红队盲审加固**：默认 `SESSION_IDLE_TTL_MS` 提升至 `24h`（`HARNESS_MCP_SESSION_TTL_MS` 可覆盖），活跃会话纯元数据（`sid`, `createdAt`, `lastActivityAt`, `protocolVersion`）原子落盘并在重启/首包时透明重水合（`DELETE`/过期/伪造会话仍严格返回 `HTTP 404`）；同步加固 `nudge(inject_instructions="never"|"always")` 与 `web_subagent(spawn)` 弱模型 Fail-Closed 回滚、`select_model` 图标连字清洗与 `model_option_disabled` 快败，以及 `urllib` `http`/`https` 协议校验。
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
8. **Gemini `<side-navigation-v2>` Wrapper & `#harness-mcp-v6-badge` Spoof Trap (`ISS-022`)**: Live Gemini Web wraps `<bard-sidenav-container><bard-sidenav-content><chat-window>` inside `<side-navigation-v2>`. Never add `side-navigation-v2` to sidebar-pruning selectors (only prune `side-navigation-content, bard-sidenav`), and always exclude `#harness-mcp-v6-badge, [id^="harness-mcp"]` from native MCP chip detection.
9. **Google Gemini Pooled `Mcp-Session-Id` Across Long Idle & Hub Restarts (`ISS-024`)**: Gemini's cloud backend pools `Mcp-Session-Id` across turns for 90+ minutes and does NOT retry `tools/list` in the same turn after receiving HTTP `404`. Keep `:3008` default session TTL at `24h` and preserve `.runtime/streamable-3008-sessions.json` across restarts (restart `streamable-3008` externally from host only when workers are idle so the live daemon picks up disk persistence).

## Environment State

### Services & Ports
- Loopback Supervisor/ATP Bridge: `http://127.0.0.1:17755` (`/supervisor/health`, `/supervisor/state`, `/supervisor/rpc`, `/atp/events`)
- Gemini Native Streamable HTTP MCP Hub (`streamable-3008`): `http://127.0.0.1:3008` (`/healthz`, `/mcp/<secret>`, 24h stateful `Mcp-Session-Id` pool persisted in `.runtime/streamable-3008-sessions.json` + stateless fallback, JSON-only `Accept` normalization, 11 tools with full 4-boolean annotations)
- Optional MCP SuperAssistant SSE Proxy (`edge-3006`): `http://127.0.0.1:3006` (`/healthz`, `/sse`)
- Optional WebCodex Upstream Server: `http://127.0.0.1:7750/mcp`

### Key Environment Variables (Names Only)
- `ATP_BRIDGE_HOST`, `ATP_BRIDGE_PORT`
- `MCP_SUPERASSISTANT_DIR`
- `MCP_EXT_DIR`, `MCP_EXT_BACKUP_DIR`
- `HARNESS_MCP_SESSION_TTL_MS`, `HARNESS_MCP_SESSIONS_FILE`
- `WEBCODEX_UPSTREAM_URL`, `WEBCODEX_TOKEN_PATH`, `WEBCODEX_PROJECT_REGISTRY_DIR`

### Quick Verification Commands

Run these from the repository root before and after any code changes:

```powershell
# Run from monorepo root (always use py -3.14 for pytest on this workstation):
py -3.14 -B scripts/verify_harness_sync.py
npm run adr:verify
py -3.14 -m pytest supervisor/tests -q
node supervisor/tests/test_extension_net_tap.mjs
node supervisor/tests/test_supervisor_bridge.mjs --ext-dir "<path-to-patched-mcp-superassistant-g>"
node local-runtime/test-streamable-mcp-hub.mjs
npm --prefix local-runtime run test:v05
node local-runtime/engines/stage-gate.mjs --target . --profile ts
node local-runtime/engines/stage-gate.mjs --target . --profile py
```
