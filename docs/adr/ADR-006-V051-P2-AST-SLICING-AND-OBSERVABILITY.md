# ADR-006: Harness v0.5.1 Field Defect Hardening & P2 AST Structural Slicing + 3-Pool Observability

- **Status**: Accepted
- **Date**: 2026-12-21
- **Author**: Harness Lead Architect (AI Studio Build Carbon, Live Dogfooding v0.5 / v1.5.0)
- **Supersedes / Extends**: `ADR-005-V05-SUBTRACTION-AND-STREAMABLE-MCP.md`

---

## 1. Context & Forensic Root-Cause Analysis

While live-dogfooding Harness v0.5 (`v1.5.0`) across `antigravity-web-supervisor`, `_harness`, and `gemigravity-mcp-harness`, we audited two production field defects (`v0.5.1`), two P2 context/observability gaps, and live guardrail friction:

1. **Defect 1 — `AIStudioAdapter.attachMediaFiles` Silent `attachedCount: 0` Failure**:
   - **Layer A (`supervisor_mcp.py` schema & alias drop)**: `web_dispatch_task` only read `image_paths` and `file_paths`. Callers passing `media_paths` (or camelCase variants) had attachments silently dropped (`encoded_files = []`), dispatching prompts with `ok: True, attachedCount: 0`. Additionally, `.user.js` resolved via `mimetypes` to `text/javascript` / `application/javascript`, which AI Studio's composer file filter frequently ignores.
   - **Layer B (Code View `?showAssistant=true&showCode=true` DOM collision)**: `__mcpGetAIStudioComposerRoot(el)` lacked `ms-code-assistant-chat`, `.chat-input-container`, and `.input-container`, falling back to `el.parentElement` (the inner `<textarea>` wrapper). Consequently: (i) `__mcpCountAIStudioMediaCards(root)` missed sibling attachment chips (`0 > 0 == false`), and (ii) `root.querySelector('input[type="file"]') || document.querySelector('input[type="file"]')` fell through to the **first `<input type="file">` in `document`**, which in Code view is the **left Code Explorer project file uploader** rather than the right-pane Assistant chat composer.
   - **Layer C (Optimistic drop lie & post-reload race)**: `__mcpInjectAIStudioFiles` unconditionally set `f = true` and returned `{ok: true}` after dispatching a synthetic `drop` event without verifying chip/spinner creation, while `getAdapter()` in `supervisor_content.js` had no readiness backoff immediately after `reload_extension`.

2. **Defect 2 — `download_zip` Silent Failure on Repeated & Backgrounded Build Tabs**:
   - Synthetic clicks (`event.isTrusted === false`) in `supervisor_content.js` hit Chromium/Edge `DownloadRequestLimiter` on the **2nd+ automatic download** per tab and on **backgrounded (`document.hidden === true`) tabs**, silently suppressing file creation in `~/Downloads`.
   - Angular CDK `mat-menu` toggles closed when an already-open export trigger is clicked a second time, and background `0 Hz` `requestAnimationFrame` throttling stalls overlay transitions.
   - `supervisor_content.js` returned `{ok: true, clicked: true}` 150ms after clicking without verifying whether JSZip generated a ZIP `Blob` or whether any `.zip` file materialized on disk (and `URL.revokeObjectURL` revokes the blob URL synchronously right after `anchor.click()`).

3. **P2-3 — Exploration Tax on `>32KB` Source Files & Naive Brace Counting**:
   - In `repo-intel-mcp.mjs`, `parseLiveSymbolsFromText` counted raw `{` and `}` characters inside string literals, template literals, regexes, and comments, corrupting spans on files like `patch_extension.mjs` (74KB) and `supervisor_content.js` (122KB).
   - Even with v0.5's `8KB` output cap and Blind-Read Guard, agents reading `>32KB` (`>500L`) files lacked an instant full-file structural map with priority budget packing.

4. **P2-4 — Pre-v0.5 Blindness in `dashboard-3000`**:
   - `gemigravity-mcp-harness/vite.config.ts` only probed `:17881` and `:17755`, tailed only 50 JSONL rows, omitted `:3006` and `:3008` (`streamable-3008` + mounted tools count), lacked the 3-pool `exact_summary` vs `estimated_summary` split and Dual-Source Gemini `80%/90%` (`3.0M/4.5M` 5h token) brake state, and surfaced zero v0.5 guardrail savings counters.

---

## 2. Open-Source Evaluation & Architecture Decisions

### 2.1 Open-Source Evaluation for AST / Structural Skeleton Slicing

| Candidate | Pros | Cons in Harness `_harness` Runtime | Verdict |
|---|---|---|---|
| `web-tree-sitter` WASM (`hardfence` / Aider / `rem-graph`) | Full CST across many languages | Not in `_harness/node_modules`; requires shipping multi-MB `.wasm` grammars + async init | **Rejected** (violates ADR-005 zero-bloat daemon rule; borrow its tree-map & centrality ranking concepts) |
| `acorn` / `@babel/parser` | Standard JS AST | Not installed in `_harness`; `acorn` lacks TS/TSX & Python support | **Rejected** |
| Subprocess Python `ast` + TS Compiler (`typescript` in workbench) | Exact grammar | Spawning `python.exe` per `read_lines` adds 35-60ms Windows process latency | **Rejected for hot path** |
| **In-Process Lexical State-Machine AST (`ast-skeleton.mjs`) + `node:sqlite` `.srclight`/`.codegraph` Call-Graph Index + Knapsack Packer (`TokenMS` pattern)** | **0 external deps, `<1.5ms` on 200KB files**, strips comments/strings/templates/regexes/Python triple-docstrings before brace/indent span closure; merges SQLite caller/callee degree centrality when available | Lexical AST rather than full type-checked AST | **Selected** |

### 2.2 Four Concrete Engineering Decisions

1. **Deterministic Attachment & Structured Failure Contract (`v0.5.1`)**:
   - `supervisor_mcp.py`: Add first-class `media_paths` to `web_dispatch_task` schema (merged with `file_paths` + `image_paths` + camelCase aliases), normalize script/source extensions (`.js`, `.mjs`, `.ts`, `.tsx`, `.py`, `.ps1`, `.sh`) to `text/plain` while preserving original filenames (e.g. `foo.user.js`), and enforce `attachedCount >= len(encoded_files)` post-RPC.
   - `patch_extension.mjs` & `supervisor_content.js`: Expand `__mcpGetAIStudioComposerRoot` (`ms-code-assistant-chat`, `.chat-input-container`, `.input-container`); scope `<input type="file">` discovery strictly outside Code Explorer / Monaco containers; verify chip/spinner delta across all 3 methods (`paste`, scoped `file-input`, `drop`) with automatic `text/plain` `File` retry; add `2.5s` post-reload `getAdapter()` polling; return structured `attachmentDiagnostics` on failure and abort before `submitForm`.

2. **MAIN-World Armed ZIP Blob Tap & Atomic Verification (`v0.5.1`)**:
   - `token_tap_main.js` (already running at `document_start` in `MAIN` world on `aistudio.google.com`) hooks `URL.createObjectURL` and `HTMLAnchorElement.prototype.click` when armed via `__mcp_arm_zip_capture` (`<=15s` TTL), retaining the live ZIP `Blob` reference *before* `URL.revokeObjectURL`, verifying `PK` magic bytes (`0x50 0x4B 0x03 0x04` / `0x05 0x06`), temporarily unfreezing `document.hidden`/`requestAnimationFrame` on background tabs during the export window, suppressing duplicate browser download prompts when direct capture is armed, and returning base64 bytes via `__mcp_zip_blob_captured`.
   - `supervisor_content.js` clears stale open CDK menu overlays before opening `Export options`, awaits the captured ZIP blob, and fails closed (`zip_blob_not_generated_or_blocked`) with stage diagnostics if no valid ZIP blob is produced.
   - `supervisor_mcp.py` (`web_intervene: download_zip`) and `sync-build-zip.mjs` atomically materialize and `PK`+`sha256`-verify the captured ZIP bytes directly to disk (eliminating cross-tab `~/Downloads` race conditions and Edge multi-download blocks) while stripping `dataBase64` from MCP tool output.

3. **Lexical-AST Skeleton Slicing & Knapsack Read-Budgeting (`P2`)**:
   - `_harness/ast-skeleton.mjs` implements a zero-dependency comment/string/regex/docstring-safe lexical AST extractor for `.js/.mjs/.cjs/.ts/.tsx/.py` plus priority knapsack budget packing (`exported` > `class/interface` > `large dispatcher` > `top-level fn` > `method` > `inner helper`), guaranteeing top-to-bottom coverage of 200KB files within default `2,400 B` (`<4KB` hard cap).
   - Integrated across three layers: (a) new `file_skeleton` MCP tool + upgraded `parseLiveSymbolsFromText` in `repo-intel-mcp.mjs`; (b) `skeletonOnly: true` option + auto-appended `<=1,400 B` `[AST_SKELETON_MAP]` on `>32KB` sliced code reads + multi-root `HARNESS_ALLOWED_ROOTS` in `lean-fs-mcp.mjs`; (c) `file_skeleton` added to `INDEX_SEARCH_TOOLS` and inline `[AST_SKELETON_MAP]` (`<=1,600 B`) embedded directly in `[HARNESS_GUARD:BLIND_READ_BLOCKED]` responses in `harness-stdio-shim.mjs`.

4. **Live 3-Pool v0.5 Observability in `dashboard-3000` (`P2`)**:
   - Pure domain aggregator `v05-observability.ts` + upgraded `/api/local-snapshot` in `gemigravity-mcp-harness/vite.config.ts` + `V05LiveObservabilityPanel.tsx` in `control-dashboard`:
     - Live health & latency for all 5 services (`bridge17755`, `slot1-17881`, `edge-3006`, `streamable-3008` + mounted tools count, `dashboard-3000`);
     - 3-Pool Exact vs Estimated token ledger summary (`AGY / CLI`, `AI Studio Build` exact RPC vs fallback estimated, `Gemini Web` estimated + API-equiv USD) + Dual-Source Gemini 5h/weekly brake state (`softBrakePct=80` / `3.0M` 5h tok, `hardBrakePct=90` / `4.5M` 5h tok);
     - v0.5 guardrail hit counters (`Head+Tail Spills`, `Anti-Blind-Read Blocks`, `Anti-Spin-Loop Blocks`, `Dedup Hits`, `Total KB Saved`) computed across `tool-telemetry.jsonl`.

---

## 3. Rollback Switches

| Switch | Value | Effect |
|---|---|---|
| `HARNESS_DISABLE_AST_SKELETON` | `1` | Disables auto `[AST_SKELETON_MAP]` attachment in `lean-fs-mcp.mjs` and `harness-stdio-shim.mjs` |
| `HARNESS_DISABLE_MAIN_ZIP_TAP` | `1` | Falls back to native browser anchor download + filesystem polling for `download_zip` |
| `HARNESS_ALLOWED_ROOTS` | unset | Keeps `lean-fs-mcp.mjs` strictly locked to single primary `argv[2]` workspace root |
