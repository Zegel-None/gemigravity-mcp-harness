---
name: gemigravity-harness
description: >-
  Token-economics-first multi-pool AI coding workbench skill for Antigravity,
  DSH, and Codex. Use when orchestrating Google AI Studio Build (Neon/Carbon),
  Gemini Web/Desktop (Ultra), Golden 4 Tools MCP slots (:17881/:17882), 270s
  cache TTL routing, zero-token Build ZIP sync (sync-build-zip.mjs), Windows
  allow-minimize Edge workers, or M1-M6 CLIs & Dashboard. NEVER let Antigravity
  auto-takeover Build/Gemini Web coding when a web pool finishes or hits quota.
---

# Gemigravity MCP Harness (Cross-Host Playbook)

Use this skill in **Antigravity**, **DSH (DeepSeek Harness)**, or any MCP host to orchestrate heavy coding and deep research across free/subscription Google pools while protecting local host quota and preventing token burn.

## 1. Core Roles & Quota Guardrails

- **Local Host (Antigravity / DSH)** = Orchestrator, Spec Writer, Independent Verifier. Delegate bulk coding to **AI Studio Build (`Gemini 4 Neon`)** or local edits to **Gemini Web (`Neon`)**; delegate audits/architecture to **Gemini Web (`Carbon`)**.
- **Pool Priority**:
  1. **Pool A — AI Studio Build** (daily RPD resets `16:00 CST / 00:00 PT`): 0->80% new modules, multi-file frameworks, React/TS/Node builds.
  2. **Pool B — Gemini Web Ultra**: local Windows debugging, architecture audits, independent blind Judge review (`Maker != Judge`). Hard brakes: `60%` 5h suspend heavy new-module work; `75%` solo-pool stop; `80%/90%` warning/brake; **`100%` or Helium/Auto downgrade -> instant `0s` `stop` abort**.
  3. **Pool C — Third-Party CLI (`pi`/`opencode`)**: enabled ONLY when monthly remaining quota `> 15%`.
- **Permanently Locked Pools (NEVER auto-dispatch)**: Antigravity self-use allowance and GCP `$40/$100` credits.
- **Hard-Stop & No Antigravity Auto-Takeover Rule (NON-NEGOTIABLE)**:
  1. When **AI Studio Build** finishes its assigned work or hits its quota limit, OR when **Gemini Web** finishes its assigned work or hits its quota limit (and no other authorized web pool is available), **STOP immediately**: record the checkpoint in `HANDOFF.md` / execution ledger and report exact status + reset time to the user.
  2. **NEVER let Antigravity automatically take over** remaining coding, refactoring, or cleanup tasks from Build or Gemini Web—even mid-wave, with failing tests, or during overnight runs. Antigravity may take over **ONLY when the human user explicitly instructs Antigravity to take over**.
- **L2 Blacklist (NEVER enable)**: `google-vids`, `notebooklm-mcp`, `mcp-auth-proxy` (rotates refresh token), `coding-tools-mcp` (baseline deadlock), global blind RTK wrapping.

## 2. Token Economics & 270s TTL Routing (`1 : 20 : 100`)

Gemini 4 pricing ratio is **Cached Read `1x` : Uncached Input `20x` (`25x` write after 2027-01-12) : Output+Thinking `100x`**:
- **Freeze Top 3 Prefix Layers**: never change `thinking_level`, tool list, or `system_instruction` mid-session.
- **3-Tier + 270s Implicit-Cache TTL Policy**:
  - **Hot-Reuse Lock**: when `idle <= 270s` and net history `< 25K` (Web) / `< 20K` (Build), reuse the warm tab instead of paying cold-start + `100x` mental rebuild.
  - **Stale-Cache Rotation**: when `idle > 270s` and context `>= 40K` (Web) / `>= 55K` (Build), rotate cleanly before sending to avoid `cached==0` cold-eviction blasts.
  - **Hard Ceiling**: rotate at `80K / 20 turns` (Web) or `88K–165K` (Build).
- **Build Rotation Rule**: inside an existing Build app `/apps/<id>`, ALWAYS use `web_intervene(action="new_session", tab_id=...)` (in-app `+ New chat`, 0 `NEW_APP_LIMIT` cost). NEVER use `new_app` just to reset context.
- **Never Use `new_session` to Clear an Unsent Draft or Mid-Batch**: `web_intervene(action="new_session")` is strictly reserved for `240K-400K` token / high-OOM milestone rotation after updating `HANDOFF.md`. Never call `new_session` to clear an unsent 0-turn composer draft (fix/submit in-place or pass `force_overwrite_draft=true`) or mid-attachment batch.
- **Local MCP vs Multi-Batch Attachment Boundary**: Multi-round `file_paths` batching (`> 6` files with `"do not read yet, reply OK"`) applies **ONLY** when feeding standalone external documents to a web session without local MCP file access. Whenever the target tab has `:3008` (`@Gemigravity Streamable Mcp Hub`) or `:3006` local MCP mounted to inspect `D:\Agent-Studio` repositories, **NEVER** run `"reply OK"` attachment warmup turns — dispatch the task in **one single turn** (attaching at most `<= 6` `.md`/`.json` docs if needed, reading code via AST/MCP tools).
- **Build Dispatch Hygiene**: ALWAYS pass `inject_instructions: "never"` on `aistudio_build_app` when Build runs pure cloud-sandbox app work without `:3006` local MCP.

## 3. Golden 4 Tools & Isolated Slot Pool

Run `supergateway` v4.5.0 (`--outputTransport streamableHttp --stateful`) over fixed external Git worktree slots (`:17881` -> `dhs-slot-1`, `:17882` -> `dhs-slot-2`), exposing ONLY **4 frozen tools** wrapped by `harness-stdio-shim.mjs` (`--dedup-ms 5000`, fixes `ISS-019` duplicate RPCs & writes `tool-telemetry.jsonl`):
1. `ctx_execute` — batched shell/JS/Python/rg/test execution (`>16KB` auto-offloaded to SQLite FTS5)
2. `ctx_search` — BM25+RRF search over offloaded outputs (critical for deep research)
3. `edit_file` — stateless surgical patch via `lean-fs-mcp.mjs` (`<150B` folded output, zero `structuredContent`)
4. `write_file` — new/small file write locked to `<= 150 lines / 6KB` to prevent `100x` full-file rewrites

- **Edge `:3006` & Streamable `:3008` Workspace Roots, Post-Edit Guard & Stage Gate (`local-runtime/engines/`)**:
  - `local-runtime/gateway-edge3006.json` (`edge-3006`) and `local-runtime/streamable-servers.json` (`streamable-3008`) MUST keep `HARNESS_ALLOWED_ROOTS` and `REPO_INTEL_SCAN_DIRS` aligned to cover `D:\Agent-Studio\gemigravity-mcp-harness` and the full workspace parent `D:\Agent-Studio\Web-MCP-Gemini-GoogleAIbuild\Gemini` so all existing and newly created sibling projects under `Gemini/` are automatically readable and indexed by CodeGraph/Srclight/ast-grep (`codebase_map`, `locate_symbol`, `inspect_symbol_and_callers`, `file_skeleton`, `ast_search`) without manual edits or restarts.
  - `lean-fs-mcp.mjs` embeds `local-runtime/engines/lint-guard.mjs` (`ruff` / `biome` / `node --check` / `sqlite` / JSON / AI-elide guard): clean edits stay `<150B` silent; broken writes return immediate `[LINT-GUARD]` feedback.
  - Run milestone verification via `node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\engines\stage-gate.mjs --target <REPO_DIR> --profile quick|full|py|ts|sec|arch|api` (`ruff`, `ty`, `biome`, `knip`, `gitleaks`, `semgrep`, `depcruise`, `lint-imports`, `schemathesis`; `--doctor` checks all 10 binaries).
  - Before orchestrating a project **outside** `D:\Agent-Studio\Web-MCP-Gemini-GoogleAIbuild\Gemini`, add its root (or parent workspace) to `HARNESS_ALLOWED_ROOTS` and `REPO_INTEL_ROOTS`/`REPO_INTEL_SCAN_DIRS` in `gateway-edge3006.json` & `streamable-servers.json`, then restart `edge-3006`/`streamable-3008` (only when Build is idle).
  - **MCP Gateway Restart Boundary (Host-Only — NEVER from Build `ctx_execute`)**:
    - **Build Worker**: NEVER kill child stdio MCP processes (`lean-fs-mcp.mjs`, `repo-intel-mcp.mjs`, `harness-stdio-shim.mjs`, `context-mode`) AND NEVER run `harness-services.ps1 -Action stop|restart` against `edge-3006` from `ctx_execute` (standing inside `edge-3006`'s process tree severs the active SSE session and is hard-blocked by `REFUSED_SELF_KILL`). If harness gateway code changed and needs a restart, emit `[[SUPERVISOR_BLOCKED: need local host to restart edge-3006]]` instead.
    - **Local Host / Human Terminal**: Only the external host (outside `edge-3006`'s tree, when Build is idle) restarts gateways via `harness-services.ps1 -Action restart -Services @('edge-3006','streamable-3008')`.

## 4. Zero-Token Supervision, Export & Single-Screen Ops

- **0-Token Watching** (never poll in LLM loops):
  ```powershell
  py -3.14 "D:\Agent-Studio\gemigravity-mcp-harness\supervisor\mcp\watch_worker.py" --tab-id <TAB_ID> --mode single --poll-sec 8 --max-minutes 15 --auto-rescue
  ```
- **0-Token Build ZIP Auto-Pull & Gate Verification** (replaces manual export & CUA clicking):
  ```powershell
  node local-runtime/sync-build-zip.mjs --tab-id <BUILD_TAB_ID> --target <REPO_DIR> --json
  ```
  Automatically switches Build to Code view, clicks `Export options -> Download as .zip file`, safely merges into `<REPO_DIR>` (protecting `.git`, `LICENSE`, `README.md`, `.gitignore`, `local-runtime`, `docs`), and runs `npm install --legacy-peer-deps`, `typecheck`, `test`, `build`.
- **Single-Screen Allow-Minimize Worker Browser (Windows)**:
  ```powershell
  pwsh -NoProfile -File local-runtime/start-worker-edge.ps1 -WatchMinimize
  ```
  Disables `CalculateNativeWinOcclusion` and runs `stealth/toggle-stealth-worker.py watch-minimize` so minimizing Edge never freezes background tabs.
- **Beads Single-Writer Rule**: workers NEVER run `bd`; only `bd_dispatcher.py` runs `bd --no-daemon` (`BEADS_USE_DAEMON=0`) from the main repo root.

## 5. Production Module CLIs (M1-M6)

Run from the `gemigravity-mcp-harness` repository root:
- **M1 OAuth 2.1 Non-Rotating MCP Proxy** (`:17900 -> :17881/mcp`, PKCE S256, DCR 403, Google 7-CIDR, SSE `stripStructuredContent`, `GET /mcp -> 405`):
  ```powershell
  npx tsx packages/oauth-non-rotating/src/cli.ts --port 17900 --upstream http://127.0.0.1:17881/mcp --token-file .harness/oauth-tokens.json --allow-localhost
  ```
- **M2 Google Core Bridge** (GAS dead-man's switch dry-run & OAuth credential check):
  ```powershell
  npx tsx packages/google-core-bridge/src/cli.ts --dry-run-gas
  npx tsx packages/google-core-bridge/src/cli.ts --check-auth
  ```
- **M3 Ecosystem Doctor** (15-probe local health check, `NodeCliRunner` compatible):
  ```powershell
  node local-runtime/ecosystem/ecosystem-doctor.mjs --json
  ```
- **Stitch UI Design (On-Demand, 0-Schema)**: Before designing/redesigning UI, read `D:\Agent-Studio\gemigravity-mcp-harness\docs\STITCH_UI_PLAYBOOK.md` first (drives `local-runtime/stitch-cli.mjs` via `ctx_execute`; skip on non-UI tasks).
- **Unattended Overnight Code Hygiene**: When running pure code-cleanup campaigns (zero new features/rewrites, Build `Carbon + Max` + Gemini `Carbon` mechanical `Task` mode, `2/2` consecutive independent blind Carbon sign-offs, optional auto-shutdown), activate `skills/unattended-code-hygiene/SKILL.md`.
- **M4 A/B Benchmark CLI** (auto-normalizes real `snake_case` `token-ledger.jsonl` & `tool-telemetry.jsonl` into `1:20:100` / `1:25:100` CREU):
  ```powershell
  npx tsx packages/ab-benchmark/src/cli.ts --ledger "$env:USERPROFILE\mcp-superassistant\token-ledger.jsonl" --telemetry "$env:USERPROFILE\mcp-superassistant\tool-telemetry.jsonl" --tail 50 --json
  ```
- **M5 Single-Screen Setup Generator** (`supergateway` v4.5.0 dual-slot + Edge stealth + Cloudflare Named Tunnel):
  ```powershell
  npx tsx packages/setup-cli/src/cli.ts --target-dir .harness-init --dry-run
  ```
- **M6 Live Control Dashboard** (reads live `:17881/healthz`, `:17755/atp/health`, `ecosystem-doctor.mjs`, and tail JSONL via `/api/local-snapshot`):
  ```powershell
  npm run dev
  ```

## 6. Verification Before Claiming Done

1. Never trust cloud/unit tests alone: run real local verification against `:17881/mcp`, real JSONL logs, and `npm run typecheck && npm test && npm run build`.
2. Report every downgraded model, failed submit, or fallback transparently; never silently skip failures.
3. Never auto-run `git commit` unless explicitly instructed by the user.
