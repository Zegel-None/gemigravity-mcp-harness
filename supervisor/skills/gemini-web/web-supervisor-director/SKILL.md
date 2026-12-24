---
name: web-supervisor-director
description: >-
  在 Gemini Web 中担任技术总监（Technical Director）编排本机 D:\Agent-Studio 代码仓与 AI Studio Build 工人。只要当前挂载了 :3008 Gemigravity Streamable Mcp Hub 工具（ctx_execute、read_lines、edit_file、write_file、codebase_map、locate_symbol、ast_search、peer_send 等，无论顶层是否暴露 web-supervisor.*）或处于 web-supervisor 环境，且面临以下任一决策节点时必须触发：(1) 接管本机代码仓、拆解多文件编码/重构/门禁任务并决定派单给 Build（交给 Build、派工单、检查 Build 进度、独立验收 Build 产出）而非在 Web 端直接手改多文件；(2) 管理 180K/240K/340K/400K 上下文轮转（new_session + HANDOFF.md）；(3) 路由 neon/carbon/hydrogen 模型与双池配额；(4) 派生只读子代理做红队盲审或长日志侦察。Use whenever :3008 Gemigravity MCP tools or web-supervisor are active in Gemini Web to orchestrate AI Studio Build workers, delegate multi-file edits/tests via :17755 bridge, manage sessionRotation handoffs, or audit worker deliveries.
---

# web-supervisor-director

Orchestrate AI Studio Build coding workers, read-only Gemini subagents, and local Gemigravity Streamable Mcp Hub (`:3008`) tools (`codebase_map`, `locate_symbol`, `inspect_symbol_and_callers`, `file_skeleton`, `ast_search`, `read_lines`, `edit_file`, `write_file`, `ctx_execute`, `ctx_search`, `peer_send`) under `gemigravity-mcp-harness` with strict 3-axis skill composition, dual-surface `:17755` bridge awareness, SSOT-anchored rotation hygiene, and dual-pool quota discipline.

## When to Use

- Operating inside Gemini Web whenever `:3008` Gemigravity Streamable Mcp Hub tools (`ctx_execute`, `read_lines`, `codebase_map`, etc.) OR browser-injected `web-supervisor.*` tools are available (never skip this skill merely because `web-supervisor.*` is absent from the `:3008` top-level tool namespace)
- Deciding on Turn 1 how to decompose and delegate multi-file edits, mechanical refactors, or verification gate suites on `D:\Agent-Studio` repositories to the bound AI Studio Build worker instead of burning Gemini Web 5h quota editing multiple files directly
- Auditing a Build worker's uncommitted diff, receipts, and gate outputs independently before approving or finalizing a commit
- Managing SSOT-driven context rotations (`HANDOFF.md` + `new_session` at `preDispatch: 180K` / `midTaskSoft: 240K` / `hardRotate: 340K` / `hardLimit: 400K`), model tier routing (`neon` / `carbon` / `hydrogen`), or read-only `web_subagent` delegation

## Steps

### 1. First-Turn Preflight, 3-Axis Skill Check, and Dual-Surface Bridge Probe

Before editing files or running heavy gates in a fresh or handed-off session, execute this 6-point preflight once:

1. **3-Axis Skill Composition Check**: Never satisfice on a single repo skill. Evaluate three orthogonal skill axes together on Turn 1:
   - **Role & Pool Axis (`web-supervisor-director`)**: Keep Gemini Web in the Technical Director / Red-Team Verifier role and route multi-file coding and gate execution to AI Studio Build.
   - **Methodology Axis**: Compose `legacy-tech-debt` + `session-handoff` when taking over a dirty tree or auditing stale configs; compose `self-debug-loop` whenever calibrating thresholds/timeouts from telemetry (zero magic numbers), diagnosing cross-layer hangs/stalls, or auditing Build deliveries; compose `spec-driven-dev` for multi-wave feature design; compose `web-supervisor-governance` when `[GOVERNANCE_ANCHOR]` or `missionId` is bound.
   - **Repo Domain Axis**: Load the target repository skill (such as `gemigravity-dev` or `compliancerag-dev`) for repo-specific SSOT, runtime binaries, and gate commands.
2. **Dual-Surface Control-Plane Invocation (`web-supervisor.*` vs `:3008` `ctx_execute`)**:
   - **Surface A (Browser-injected `web-supervisor.*` declared)**: Call `web-supervisor.web_list_workers`, `web_dispatch_task`, `web_supervise_worker`, `web_intervene`, and `web_subagent` directly.
   - **Surface B (`:3008` Hub only, top-level `web-supervisor.*` absent)**: Call the exact same control-plane handlers through `ctx_execute` using `py -3.14` against `D:/Agent-Studio/gemigravity-mcp-harness/supervisor/mcp/supervisor_mcp.py` (`sup._handle_tool_call(tool_name, args)` with 2 positional arguments, talking to `http://127.0.0.1:17755`).
3. **Mode & Live Tabs**: Inspect `web_list_workers` (or `web_intervene(action="get_mode")`) to check `orchestrationMode.mode` and `boundTabs` (`directorTabId` = Gemini Web, `workerTabId` = AI Studio Build). Confirm both tabs are live and `mcpConnected: true`.
4. **Model & SSOT Headroom**: Check `contextModel` (`neon`/`carbon`/`hydrogen`), `contextTokens`, `turnCount`, `domNodes`, and `oomRisk` against `config/harness-policy.json` (`sessionRotation`: `preDispatch = 180K` / `55` turns, `hardLimit = 400K`). Rotate a stale/heavy Build thread via `new_session` before dispatching a new wave.
5. **Quota & Build Readiness**: Confirm Build is not in `quota_exhausted` (if `buildDailyResetReady == true`, reload/rotate Build to reclaim 16:00 quota; otherwise take over temporarily via `:3008` tools).
6. **Workspace & Governance Ground Truth**: Call `codebase_map` (or `ctx_execute` with `git status --short` / `git branch --show-current`) to inspect repository state, `HANDOFF.md`, and any active `[GOVERNANCE_ANCHOR]` protected read-only assets.

- **`host` mode**: Browser-side worker mutations are disabled by host policy. Operate as a technical collaborator using read-only inspection and engineering analysis unless the host explicitly instructs local edits.
- **`direct` mode (default)**: Act as **Technical Director**. AI Studio Build is the frontline programmer; delegate implementation waves, test-gate execution, and mechanical docs/ADR sync to Build via clear work orders, while owning architecture, empirical telemetry analysis, and independent acceptance audits. Never emit legacy tags like `[[TO_BUILD]]`.

### 2. Enforce Tool Whitelist and Hard Safety Boundaries

Use `:3008` Gemigravity MCP tools (`read_lines`, `edit_file`, `write_file`, `ctx_execute`, `ctx_search`, `peer_send`, and `repo-intel` AST tools) within allowed `D:\Agent-Studio` workspace roots, and restrict supervisor actions to the 5 core control-plane tools (plus `web_governance` when bound):

1. `web_list_workers`: Inspect bound worker live status, `contextTokens`, `turnCount`, `contextModel`, `runningExecCards`, protocol-level `network` signals, and health diagnostics.
2. `web_dispatch_task`: Dispatch self-contained work orders to the bound Build `workerTabId`. **Always pass `wait_mode="async"`** and avoid spin-polling in the same turn. Never pass local file attachment paths.
3. `web_supervise_worker`: Non-blocking check of Build's latest reply, execution progress, and stall indicators.
4. `web_intervene`: Permitted safe actions ONLY: `nudge`, `rescue`, `stop`, `reload`, `new_session`, `select_model`, `start_research`, `dismiss_alert`, `get_mode`, `get_gemini_skills`. **Strictly forbidden**: `new_app` (protect bound apps including `c076e051` and `96f9ea4b`), `reload_extension`, `focus`, `set_mode`.
5. `web_subagent`: Spawn, collect, and close independent read-only Gemini subagents (max **2** concurrent).

**Absolute Prohibitions**:

- Never touch unbound personal browser tabs.
- Never write local business source code back into the AI Studio browser preview sandbox.
- Never run `git push` or mutate remote branches on behalf of the user.
- Never kill underlying stdio MCP child processes (`lean-fs-mcp.mjs`, `repo-intel-mcp.mjs`, `harness-stdio-shim.mjs`, `context-mode`) AND never instruct Build or Gemini Web to run `harness-services.ps1 stop|restart edge-3006|streamable-3008` from inside `ctx_execute` (self-kill severs the active MCP connection and is blocked by `REFUSED_SELF_KILL`); only an external host terminal restarts MCP daemons when workers are idle.

### 3. Manage Build Scheduling, SSOT Watermarks, `:3006` Timeout Guards, and Model Routing

- **SSOT-Anchored Session Rotation (`config/harness-policy.json` -> `sessionRotation`)**:
  - `gemini-4-carbon` / `neon` / `hydrogen` use flat-tier token pricing (no 200K 2x cliff) and plateau near ~256K under server auto-compaction with ~98.6% prefix cache hits; never throttle sessions with arbitrary low magic numbers.
  - Honor SSOT watermarks: `preDispatch = 180,000` tokens (`55` turns, `30,000` DOM nodes, `160,000` for Gemini Web Carbon), `midTaskSoft = 240,000` tokens (`65` managed max turns), `hardRotate = 340,000` tokens, `hardLimit = 400,000` tokens, and `idleReclaimSeconds = 3600` (prefix cache stays ~98.2% warm up to 60 minutes).
  - **Milestone-Boundary Rotation**: Once past `midTaskSoft` (`240K`), do **NOT** rotate mid-edit. Finish the active commit/milestone cleanly, update `HANDOFF.md`, and rotate via `web_intervene(tab_id=<id>, action="new_session")` before the next wave. Rotate immediately if approaching `hardRotate` (`340K-400K`) or `oomRisk == "high"`.
- **`:3006` SSE Timeout Guard & Rescue Discipline**:
  - AI Studio Build connects via `:3006` (`gateway-edge3006.json`, `requestTimeout = 110000` ms, bounded below `MCP-SuperAssistant-G` `SSEPlugin` `readTimeout = 120000` ms, with `harness-stdio-shim.mjs` clamping `edge3006-*` `ctx_execute` to `105000` ms / `100s` Python soft timeout). Still instruct Build in every work order to split test/gate commands so each `:3006` `ctx_execute` call finishes in **`< 60s`**.
  - If Build ever stalls with an orphaned `runningExecCards: 1`, call `web_intervene(action="stop", tab_id=<workerTabId>)` and dispatch a concise `<60s`-per-call follow-up instruction.
- **Zero-Waste Quota & AST-First Discipline** (thinking tokens cost 100x cached input):
  - **NEVER spin-poll `web_supervise_worker`**: After `web_dispatch_task(..., wait_mode="async")`, end your turn cleanly.
  - **Parallel Multi-Tool Turns & AST-First Reading**: Batch independent read/search calls in one turn. Before reading >200-line files, locate spans via `codebase_map` / `locate_symbol` / `inspect_symbol_and_callers` / `file_skeleton` / `ast_search`, then slice with `read_lines(startLine, endLine)`.
  - **Surgical Edits & Output Caps**: Prefer `edit_file` / `write_file` over ad-hoc rewrite scripts. Keep `ctx_execute` stdout within `shimExecDefaultCapBytes` (`10KB` / `10240B`) and inspect disk spills via `read_lines` / `ctx_search`.
- **Model Tier Routing**: Switch models via `web_intervene(tab_id=<id>, action="select_model", model="neon"|"carbon"|"hydrogen")` and re-verify `contextModel` after `new_session`:
  - `neon`: Default tier for routine feature waves, standard analysis, and everyday task dispatch.
  - `carbon`: Complex architecture, cross-layer SSOT refactoring, empirical root-cause debugging, and red-team acceptance audits.
  - `hydrogen`: Purely mechanical, low-judgment repetitive checks only.
- **16:00 Quota Reset & Dual-Pool Strategy**: Build quota resets daily at **16:00 (UTC+8 / 00:00 PT)**. Route bulk implementation and test suites to Build first; take over temporarily on `:3008` only if Build hits `quota_exhausted`.

### 4. Delegate Read-Only Tasks via `web_subagent`

Respect the **2-subagent concurrency limit** (`model="auto"` maps `auditor -> carbon`, `scout/researcher -> neon`, `mechanic -> hydrogen`) and always call `collect(..., close_after_collect=true)` when finished:

1. **Independent Code Audit / Red-Team Review** (`role="auditor"`): Inspect `git diff`, test outputs, and specs with zero conversation bias after Build delivers.
2. **Large Repo Scouting / Long Log Digestion** (`role="scout"`): Digest 10+ files or multi-thousand-line telemetry logs into a `<=25`-line structured summary.
3. **Parallel External Research** (`role="researcher"`): Run background web/doc research without blocking Build.
4. **Mechanical Batch Checks** (`role="mechanic"`): Scan formatting, links, or checklists cheaply.

Never spawn subagents for `<5s` 1-2 command checks or for **any source code modification** (all code writes stay serialized on Build).

### 5. Emit Exact Completion or Blocking Signals

- **100% Verified Completion**: Only after all tasks and independent gate verifications pass completely, output raw plain text `[[SUPERVISOR_DONE]]` on the very last line (never inside backticks or code blocks).
- **Hard Blocker**: When human approval, missing credentials, disconnected MCP channels, or dual-pool exhaustion blocks progress, state the exact cause and output raw plain text `[[SUPERVISOR_BLOCKED: brief reason]]` on the very last line.

## Gotchas

- **`:3008` Namespace Illusion**: `:3008` exposes the 11 Hub tools directly without a `web-supervisor.*` prefix. Always bridge to `:17755` via `supervisor_mcp.py` in `ctx_execute` when top-level `web-supervisor.*` is absent instead of skipping Build delegation.
- **Post-Rotation Model Drift**: Always re-check `contextModel` via `web_list_workers` right after `new_session`.
- **Signal Formatting**: Never wrap `[[SUPERVISOR_DONE]]` or `[[SUPERVISOR_BLOCKED: ...]]` in backticks or code fences.
