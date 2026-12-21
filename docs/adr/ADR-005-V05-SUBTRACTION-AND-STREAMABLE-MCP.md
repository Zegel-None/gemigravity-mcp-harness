# ADR-005: Gemigravity MCP Harness v0.5 — Architecture Subtraction, P0 Quota/Token Hard Gates, and Tunnel-Agnostic Streamable HTTP `/mcp`

- **Status**: Accepted & Implemented (2026-12-21)
- **Authors**: Harness Architecture & Supervisor Engineering
- **Scope**: `D:\Agent-Studio\_harness\` & `D:\Agent-Studio\antigravity-web-supervisor\`
- **Supersedes / Extends**: Issue #8 Spill Layer-1 (`28KB` cap), DOM-only MCP injection loop (`:3006` SSE), per-call stdio cold-start spawning of `supervisor_mcp.py`.

---

## 1. Context & Quantified Pain Points

Telemetry audit across `token-ledger.jsonl`, `tool-telemetry.jsonl`, `edge-3006.log`, `proxy.log`, and `web-supervisor-mcp.log` identified six structural failure modes in the v0.4 stack:

1. **Stale Usage-Page `fiveHourPct=0%` Blind Spot & Long-Session Context Snowball**:
   - When `gemini.google.com` usage scraping went stale (`>900s`) or failed to refresh (`fiveHourPct=0%`), `bd_dispatcher.py` and `supervisor_mcp.py` treated Gemini Carbon/Pro quota as `0%` healthy even while 5-hour rolling token ledger burn exceeded `3.0M`–`4.5M` tokens, silently downgrading to Hydrogen/Flash or hitting hard `429` walls.
   - Multi-turn worker sessions accumulated `150K–380K` context tokens because no automated `80K tokens / 30 turns` handoff rotation gate existed for background agent-managed tabs.
2. **Oversized Tool Payload Spill & Tail-Stack Loss**:
   - The v0.4 `28KB` (`28,672 B`) stdio shim ceiling and `500-line` `read_lines` allowance injected tens of kilobytes of raw log/code noise per turn. Worse, pure head truncation sliced off Python `Traceback` / Node stack frames at the bottom of `ctx_execute` / `run_shell` outputs, triggering blind re-runs and `read_lines` pagination loops.
3. **Unindexed Blind-Read Pagination & Identical Failing Command Spin-Loops**:
   - Agents repeatedly paged through `>200-line` source files (`read_lines` 4+ times without calling `ctx_search` / `search_code` / `outline`) or re-ran identical failing shell commands 3+ times without modifying code.
4. **Ledger Multi-Turn Jump Distortion & `<function_result>` False Quota Alarms**:
   - Reconnected tabs jumping `turn_delta > 1` (e.g. `dom_turn_heartbeat_x27`) recorded cumulative `input_tokens` without separating single-turn `context_window_tokens`, inflating `Max Ctx` reports past `2.46M` tokens (`>1,048,576` physical ceiling) and mixing exact API USD with `$0` subscription web estimates.
   - Tool results (`<function_result>`) or test fixtures echoing strings like `"daily limit"` or `"quota exceeded"` falsely tripped `_looks_like_quota_exhausted` and `classify_quota_cooldown`.
5. **Cold-Start Storm & SSE Heartbeat Noise**:
   - Every stdio invocation of `supervisor_mcp.py` cold-loaded 4,000+ lines of Python modules and probed state files.
   - Legacy `:3006` SSE bridges generated `66.8x` `ping` vs `tools/call` log amplification (`32,960` pings vs `493` calls) and `tools/list` bursts on every reconnect.
6. **DOM Injection Fragility & Shared-Proxy Cloudflare Quick Tunnel `429`**:
   - DOM `<function_call>` text scraping in Gemini Web suffers from formatting drift and UI lag compared to Gemini's native custom Streamable HTTP MCP client.
   - Under shared Clash/proxy egress IPs, `cloudflared tunnel --url` (Quick Tunnel) frequently hits HTTP `429 Too Many Requests` (`error code: 1015`).

---

## 2. Architecture Decisions (Subtraction First)

### 2.1 Explicit Subtractions (What We Refused to Build)
- **No third-party vector DB / AST daemon / Redis**: Blind-read detection and spin-loop circuit breaking are implemented in `<2ms` pure in-memory sliding state inside `harness-stdio-shim.mjs` at `0` token and `0` external process cost.
- **No forced disruption of human manual chats**: We explicitly rejected global auto-rotation across all browser tabs. Automatic `80K / 30-turn` handoff rotation is **strictly isolated to `agentManaged === true` tabs**.
- **No hardcoded single tunnel vendor**: Tunnel provisioning is decoupled from `streamable-mcp-hub.mjs` (`127.0.0.1:3008`), preventing Quick Tunnel `429` rate limits from blocking local or Tailscale/Named-Tunnel operation.

### 2.2 `agentManaged` Human-Chat Isolation Boundary (Inviolable Redline)
- `mode_state.is_tab_agent_managed(state, tab_id, app_id=...)` defines the single source of truth:
  1. Hard-protected AI Studio Build App IDs **`c076e051`** and **`96f9ea4b`** ALWAYS return `False` (`reason="protected_app_id"`), regardless of `supervisor-mode.json`.
  2. When `mode == "disabled"`, ALL tabs return `False`.
  3. Only tabs explicitly registered in `boundTabs.workerTabId`, enabled `pool.slots[*].tabId`, or active `subagents[*].tabId` return `True`.
- Human manual chat tabs (`agentManaged === False`) NEVER receive `new_session`, prompt injection, composer clearing, or cross-tab `msedge.exe` global RAM OOM kills; exceeding `80K / 30 turns` emits only passive `human_chat_high_ctx_advisory: True` metadata.

### 2.3 P0 Hard Gates (Quota, Head+Tail Spill, Loop Guards, Clean Ledger)
1. **Effective Gemini Quota Dual-Source Gate (`evaluate_effective_gemini_quota`)**:
   - Combines `gemini-quota-state.json` (`900s` freshness TTL) with 5-hour rolling `token-ledger.jsonl` Gemini Pro/Carbon input token burn (`soft >= 3.0M`, `hard >= 4.5M`) and observed model downgrade flags.
   - Fails closed to `throttled_80` (`>=80%` or stale/0% + `>=3.0M` 5h tokens) and `exhausted_90` (`>=90%` or `>=4.5M` 5h tokens or Hydrogen/Flash downgrade).
2. **Tightened Spill Ceiling (`8KB` General / `4KB` Execution) + 35%/65% Head+Tail + Error Anchors**:
   - `harness-stdio-shim.mjs` enforces `8,192 B` general output cap and `4,096 B` cap for `ctx_execute`, `run_shell`, `run_script`, and `run_process`, spilling full UTF-8 output to `HARNESS_SPILL_DIR/tool_spill_<ts>_<rand>.txt`.
   - Inline summaries reserve `640 B` for `[KEY_ERROR_ANCHORS]` (last 60 lines matching `Traceback|Error:|Exception:|FAIL|assert|at ...:\d+:\d+`) + exact total lines/bytes + `read_lines(path, startLine, endLine)` pointer, splitting remaining budget **35% HEAD / 65% TAIL** on clean line boundaries.
   - `lean-fs-mcp.mjs` caps `read_lines` at `200 lines / 10,240 B` (`HARD_MAX_LINES = 200`, `MAX_READ_BYTES = 10240`).
3. **0-Token Blind-Read & Spin-Loop Guards**:
   - **Blind-Read Guard**: `>3` consecutive `read_lines` calls on the same `>200-line` code file within `10 min` without an intervening index/search tool (`search_*`, `ctx_search`, `grep*`, `outline*`, `symbol*`, `ast*`, `find_by_name`) return `isError: true` (`[HARNESS_BLIND_READ_BLOCKED]`). Calling any search/index tool immediately unlocks the file.
   - **Spin-Loop Guard**: `>=3` consecutive identical `(toolName, canonicalArgsJson)` execution failures (`isError: true` or non-zero exit status) return `isError: true` (`[HARNESS_SPIN_LOOP_BLOCKED]`) until a write/edit tool runs or arguments change.
4. **Ledger Normalization & `<function_result>` Stripping**:
   - `token_ledger.py` normalizes model IDs (`models/gemini-4-carbon` -> `gemini-4-carbon`), clamps `turn_delta > 1` DOM heartbeats to single-turn `context_window_tokens <= 1,048,576`, sets web estimated `estimated_usd = 0.0` (`cost_model = "subscription_web_estimated"`, separate `api_equiv_uncached_usd`), and splits `exact_summary` vs `estimated_summary`.
   - `quota_policy.strip_function_result_blocks()` strips `<function_result>...</function_result>` and JSON tool output tails before sentinel extraction or quota phrase matching.

### 2.4 P1 De-DOM Native Streamable HTTP `/mcp`, Resident Daemon & Epoch Fences
1. **Standard `@modelcontextprotocol/sdk` Streamable HTTP Hub (`127.0.0.1:3008`)**:
   - `streamable-mcp-hub.mjs` uses official `@modelcontextprotocol/sdk` (`Server` + `StreamableHTTPServerTransport`) on `127.0.0.1:3008` (`/mcp` POST/GET/DELETE + `/healthz`), isolating legacy `:3006`.
   - Enforces constant-time Bearer / `?key=` auth (`streamable-mcp.token`), `Origin` allowlist, session TTL (`30m`, max `32`), `60s` `tools/list` SWR cache, and child `harness-stdio-shim.mjs` pooling so all P0 guards apply identically over Streamable HTTP.
2. **Tunnel-Agnostic Ingress (`manage-mcp-tunnel.ps1`)**:
   - Pluggable providers: `named-cf` (`CLOUDFLARE_TUNNEL_TOKEN`, immune to Quick Tunnel `429`), `tailscale-funnel` (`tailscale funnel`), `quick-cf` (fast-fails with exit code `72` on `429 Too Many Requests` without infinite retry loops), `local-only`, and `auto` (`named-cf -> tailscale-funnel -> quick-cf -> local-only`).
3. **Resident `:17755/mcp/supervisor-rpc` + Thin Stdio Proxy (`supervisor_stdio_proxy.py`)**:
   - `bridge/server.py` hosts `supervisor_mcp` in-process at `POST /mcp/supervisor-rpc` (protected by `X-Supervisor-Token` from `~/mcp-superassistant/supervisor-bridge.token` and per-request `X-Supervisor-Caller` contextvar isolation) plus `GET /supervisor/health`.
   - `supervisor_mcp.py` delegates CLI stdio invocations to `supervisor_stdio_proxy.py` (`ProxyHandler({})` bypassing Clash `127.0.0.1:7897`), eliminating cold-start storms while falling back seamlessly if `:17755` is offline.
4. **Monotonic `missionEpoch` / `turnSeq` State Fences & SSE Noise Reduction**:
   - `mode_state.py` tracks monotonic `missionEpoch` and per-tab `tabTurnSeq`; `supervisor_content.js` stamps `tabEpoch` / `tabTurnSeq` and reports `idle_pending_insert` after `8s`; `watch_worker.py` ignores stale `DONE` snapshots below `watch_min_turn_seq`, preventing `0.0s` premature exits.
   - `harness-stdio-shim.mjs` serves `60s` SWR `tools/list` cache (`?`/`_meta` invalidated on `tools/list_changed`) and samples `ping` logs at `1/50`.

---

## 3. Second-Level Rollback Switches

All v0.5 gates support zero-code environment variable rollback:

| Switch | Rollback Value | Effect |
|---|---|---|
| `HARNESS_MAX_OUTPUT_BYTES` | `28672` | Restores v0.4 28KB general tool output spill ceiling |
| `HARNESS_EXEC_MAX_OUTPUT_BYTES` | `28672` | Restores v0.4 28KB execution tool output ceiling |
| `HARNESS_DISABLE_BLIND_READ_GUARD` | `1` | Disables >3 consecutive unindexed `read_lines` interception |
| `HARNESS_DISABLE_SPIN_GUARD` | `1` | Disables >=3 identical failing command circuit breaker |
| `HARNESS_DISABLE_AUTO_ROTATION` | `1` | Disables 80K / 30-turn auto-rotation even on `agentManaged=true` tabs |
| `SUPERVISOR_THIN_PROXY` | `0` | Forces `supervisor_mcp.py` to run standalone stdio mode without `:17755` proxy |

Port `127.0.0.1:3008` runs side-by-side with legacy `127.0.0.1:3006`, guaranteeing zero disruption to existing browser extension proxy workflows.
