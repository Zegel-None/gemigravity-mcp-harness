# Phase 1: Fresh-Session Onboarding & Code Graph Orientation

Load this guide when starting a new session on `gemigravity-mcp-harness` (`D:/Agent-Studio/gemigravity-mcp-harness`) or exploring unfamiliar modules.

## 1. Three-Step Ground-Truth Triage

Establish live repository state before relying on any prior session notes:

1. **Check Git Status & Recent History**:
   Run `git status --short`, `git branch --show-current`, and `git log --oneline -5` in `<REPO>` to inspect recent commits and dirty/untracked files in flight.
2. **Distinguish Authoritative Specs from Transient Session State**:
   - **Authoritative Runtime Policy**: `config/harness-policy.json` (ports, output caps, rotation watermarks, protected App IDs, timeouts, CREU weights).
   - **Authoritative Governance & Architecture**: `docs/ORCHESTRATOR_CHARTER.md` and numbered MADRs in `docs/adr/README.md`.
   - **Transient State Snapshots**: `.runtime/blackboard/LIVE_STATE.json` and `supervisor/HANDOFF.md` record point-in-time operational checkpoints. Always cross-check their timestamps against `git log -1`; newer commits take precedence.
3. **Identify Target Subsystem(s)**:
   - Policy / thresholds -> `config/harness-policy.json` + cross-language consumers
   - Local MCP gateways / stdio shims / Stitch CLI / Stage Gate -> `local-runtime/`
   - Worker orchestration / quota routing / Edge extension / `:17755` bridge -> `supervisor/`
   - TypeScript M1-M6 CLIs & shared contracts -> `packages/*`
   - Web dashboard UI -> `src/` and `apps/control-dashboard/` (if touching UI, also read `docs/STITCH_UI_PLAYBOOK.md`)

## 2. Navigate via AST Code Graph (Zero Blind Paging)

`gemigravity-mcp-harness` indexes over 4,200 symbols across Python, JS/MJS, and TypeScript (`.codegraph/codegraph.db`). Unindexed sequential paging (`read_lines` #4 on files `>200` lines) triggers `[HARNESS_GUARD:BLIND_READ_BLOCKED]`, especially on large core files like `supervisor/mcp/supervisor_mcp.py` (>4,300 lines) or `supervisor/bridge/server.py` (>1,800 lines).

Use `Gemigravity Streamable Mcp Hub` (`repo-intel`) tools in this sequence:

1. **Architecture & Hot Symbols (`<4KB`)**:
   `codebase_map(focus_repo="gemigravity-mcp-harness")`
2. **Exact Closed Symbol Spans (`Lstart-Lend`)**:
   `locate_symbol(query="<SymbolName>", repo="gemigravity-mcp-harness")`
3. **Caller / Callee Impact Proof Before Changing Signatures**:
   `inspect_symbol_and_callers(symbol="<ExactSymbol>", repo="gemigravity-mcp-harness")`
4. **Compact Structural Skeleton for Large Files (`>32KB`)**:
   `file_skeleton(path="<repo-relative-path>", repo="gemigravity-mcp-harness")`
5. **Structural AST Search**:
   `ast_search(pattern="<ast-grep-pattern>", repo="gemigravity-mcp-harness")`
6. **Surgical Slice Read**:
   Call `read_lines(path="...", startLine=..., endLine=...)` only on the pinpointed line range.

If `repo-intel` MCP tools are not mounted in a shell-only host, run `rg -n "<pattern>" config local-runtime supervisor packages apps src scripts` first to obtain exact line numbers.

## 3. Next Step

- Load `references/02-coding-ssot-and-sync.md` before modifying any file.
- If you notice any discrepancy between what `SKILL.md` / `references/*.md` describe and the actual repo structure on disk, flag it immediately for a Phase 4 self-update (`references/04-skill-self-evolution.md`).
