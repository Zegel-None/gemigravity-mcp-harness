---
name: unattended-code-hygiene
description: >-
  Unattended multi-pool Carbon two-layer verification and code-hygiene workflow
  for any repository: top-down PRD/user-journey goal alignment (catching silent
  degradation, broken wiring, and mock-vs-reality boundary gaps without adding
  or removing requirements) paired with bottom-up full-repo hygiene gates,
  same-session iterative convergence, and fresh blind-Carbon 2/2 sign-off. Use
  whenever the user asks to clean up or thoroughly debug a codebase cleanly
  ("把代码整干净", "通宵清理代码", "一轮轮修到干净", "从用户故事/目标出发 debug 并清理",
  "连续两轮 Carbon 独立复审通过后结束"), delegating 99.999% of auditing,
  fixing, and gate verification to AI Studio Build (Carbon + Max) and Gemini
  Web (Carbon + mechanical Task mode) with 0-token supervision.
---

# Unattended Code Hygiene & Goal-Aligned Audit (Multi-Pool Carbon Loop)

SOP for hands-free, multi-round repository debugging and cleanup using **AI Studio Build (`Carbon + Max`)** and **Gemini Web (`Carbon` + mechanical `Task` mode)** until **1 converged Carbon session + 1 brand-new blind independent Carbon tab (`2/2`)** sign off zero issues (`VERDICT: CLEAN_NO_CHANGES`).

## 1. Non-Negotiable Scope & Delegation Red Lines

1. **Strict Goal Lock — Zero Adding OR Removing Requirements**:
   - **DO**: clarify existing goals from PRD/specs/`README`/`AGENTS.md` and real entrypoints; repair every execution path toward them (fixing silent degradation, goal drift, broken UI/config/IPC wiring, and live-boundary bugs); fix lint/type/security errors; delete dead code/orphans; align contracts/UTF-8 no-BOM LF; deduplicate equivalent logic into SSOT; pass real-engine/live-boundary checks; sync living docs/skills/dist/indexes.
   - **DO NOT**: add new features, cut existing intended features, redesign UI, rewrite core architecture, or edit sibling/unrelated repos. Log feature/redesign ideas strictly under `OUT_OF_SCOPE_OBSERVATIONS` (non-blocking).
2. **99.999% Web-Worker Delegation & Minimal Host Token Burn**:
   - Local host (Antigravity / DSH) acts strictly as **goal anchor, dispatcher, channel/hot-reload keeper, and loop controller**. Never hand-edit project business source code locally, and do not read large diffs locally to double-check workers—rely on live-evidenced verdict receipts and blind Carbon cross-verification.
   - Suppress verbose narration during unattended runs; write the final summary to gitignored `HANDOFF.md` and report only the final conclusion.
3. **Zero Model Downgrade & Hard-Stop Discipline**:
   - Use **only** Build `Carbon + Max` or Gemini Web `Carbon` + mechanical `Task` mode (`gemini_mode="task"`). Never downgrade to `Neon`/`Hydrogen`/`Helium`/`Auto` or fall back to Gemini `Chat` mode. If **both** Carbon pools are exhausted, hard-stop, checkpoint `HANDOFF.md`, and report to the user.
4. **Git Safety**: Never run `git commit` or `git push` automatically unless explicitly authorized for that repo in the current session.

## 2. Two-Layer Acceptance Standard (Strategic First, Tactical Second)

Every round runs **Layer A first, then Layer B** (skip Layer A only when the user explicitly requests `--hygiene-only`).

### Layer A — Top-Down Goal & User-Journey Audit (Pass 1)
Trace every built-in feature/journey from Phase 0 (`trigger -> state -> external side effect -> visible outcome`):
1. **Goal & PRD Fidelity (Zero Silent Degradation)**: Flag fallbacks, guards, defaults, or swallowed errors that silently defeat intent (e.g., `gemini_mode="task"` silently submitting in `Chat`; disabled config re-enabling on restart).
2. **End-to-End Control & State Wiring**: Verify UI controls, menus/tray, CLI flags, config keys, and IPC/API routes wire cleanly to consumers with consistent keys and preserved state.
3. **External-Boundary Reality Check (Anti-Mock-Circularity)**: Self-authored mocks never certify live boundaries (browser DOM, Win32/UIA, HTTP/MCP, hot-reloaded daemons/extensions, real GPU/SQLite). Verify live boundaries via real runs/probes after hot-activation, or report `VERDICT: BLOCKED_UNVERIFIED`.
4. **In-Path Tactical Sweep**: Clean unreachable branches, zombie params, duplicate helpers, and stale comments along each journey.

### Layer B — Bottom-Up Whole-Repo Hygiene Gates (Pass 2)
Adapt commands to repo `AGENTS.md` and enforce all 7 gates across the whole repo:
1. **Static & Security Gates**: `stage-gate.mjs --profile full` (+ `--profile ts`/`knip` 0 unused), repo sync verifiers, `agnix` (0 error), `codegraph cycles` (0 cycles); zero lazy ignore suppressions.
2. **Zero Dead Code & Orphans**: Remove unused files/exports/constants/retired scripts/stale configs (confirm before deleting design assets).
3. **Contract & Encoding Parity**: 1:1 API/OpenAPI/TS/Python/config alignment; **UTF-8 (no BOM) + LF (`\n`)** on all text/code/config files.
4. **SSOT Deduplication**: Consolidate duplicated helpers/constants into existing SSOT without architecture overhaul.
5. **Serial Real-Engine Verification**: Run real-engine/integration tests serially; `0` failures, clean resource teardown (when applicable to repo: `0.0 MB` residual GPU VRAM, `integrity_check=ok` DBs), zero leftover junk.
6. **Clean Tree & Repo Boundaries**: Zero stray temp files; zero edits outside target repo.
7. **Living Docs, Skills, Dist & Indexes Sync**: Sync `README.md`, status docs, `*-dev` skills (+ host mirrors), offline bundles, and `.codegraph`/`.srclight` indexes.

## 3. Three-Tier Classification & Anti-Memory-Signoff Guard

- **Tier 1 (`VERDICT: FOUND_AND_FIXED`)**: Broken/deviated journey, silent degradation, broken wiring, boundary failure, gate/test error, dead code, contract/encoding/doc drift -> fix in-place and re-verify.
- **Tier 2 (`OUT_OF_SCOPE_OBSERVATIONS`, Non-Blocking)**: Feature add/remove, UX redesign, or architecture overhaul -> **never edit**; does NOT block `CLEAN_NO_CHANGES`.
- **Tier 3a (`VERDICT: BLOCKED_INFRA_MCP_DETACHED`)**: Local MCP tools detached mid-session (e.g., Gemini Web server auto-compaction dropping `:3008 custom_mcp__*` with `not-found`) -> **host auto-recovers** by opening a fresh 0-turn Carbon tab and retrying (max 2 consecutive infra retries before escalating).
- **Tier 3b (`VERDICT: BLOCKED_UNVERIFIED`)**: Unverifiable P0 external boundary or contradictory PRD/specs -> hard-stop and escalate to human.
- **Anti-Memory-Signoff Rule**: Every `VERDICT: CLEAN_NO_CHANGES` MUST cite fresh live tool/gate counts run **in that exact turn**. If no live MCP tool calls occurred in that turn, host MUST reject the sign-off as `BLOCKED_INFRA_MCP_DETACHED` and NEVER increment `clean_streak`.

## 4. Three-Phase State Machine (`1 + 1` Token-Saving Convergence)

### Phase 0: Goal Anchoring & Preflight
1. **Anchor Goal & User-Journey Spine FIRST**:
   - **Formal PRD/Spec exists** (`docs/PRD*`, `docs/*spec*`): treat it as goal SSOT; flag code-vs-PRD divergences as Round 1 targets.
   - **No formal PRD**: read `README.md`/`AGENTS.md` **and** enumerate all real source entrypoints (UI controls, menus/tray, CLI subcommands, HTTP/IPC/MCP routes, config switches, daemons) so hidden entrypoints are not missed; confirm the initial Spine with the user before unattended loops (unless user opts to skip).
   - Write a compact (`<= 45` lines) Spine table at the top of gitignored `<REPO_PATH>/HANDOFF.md` (zero added/removed requirements):
     ```text
     | ID | User Action / Entrypoint | Intended Real Outcome | Forbidden Silent Degradation | Real Boundary Verification |
     ```
2. Verify local harness daemons (`bridge17755`, `edge-3006`, `streamable-3008` via `local-runtime/harness-services.ps1`) and confirm `<REPO_PATH>` is in `HARNESS_ALLOWED_ROOTS` and `REPO_INTEL_SCAN_DIRS`.
3. Set `web_intervene(action="set_mode", mode="host", ...)`. For AI Studio Build, install a `<= 800`-char project prompt via `web_build_instructions(action="set_project", ...)`.

### Phase 1: Same-Session Iterative Convergence (`0/2 -> 1/2`)
Set `clean_streak = 0`.
1. Dispatch **Template A** (`wait_mode="async"`; Build `Carbon + Max` or Gemini Web `Carbon` + `gemini_mode="task"`).
2. Arm the **0-token watcher**:
   ```powershell
   # Build:
   py -3.14 "D:\Agent-Studio\gemigravity-mcp-harness\supervisor\mcp\watch_worker.py" --tab-id <TAB_ID> --max-minutes 60 --auto-rescue
   # Gemini Web (:3008):
   py -3.14 "D:\Agent-Studio\gemigravity-mcp-harness\supervisor\mcp\watch_worker.py" --tab-id <TAB_ID> --max-minutes 60 --frozen-generating-sec 900 --auto-rescue
   ```
3. **Iterate Until Clean**:
   - **`FOUND_AND_FIXED`**: keep `clean_streak = 0`.
     - If repo powers live local daemons/extensions, hot-activate between idle turns (patch extension, restart idle daemons, live probe). **Global Idle Lock**: call `web_list_workers` and invoke `reload_extension` **only when ALL active worker tabs across all repos are idle**; immediately after `reload_extension`, **retire pre-reload tabs** and open a fresh 0-turn tab (content scripts do not re-inject into old tabs).
     - Otherwise stay in the SAME tab and dispatch **Template B**, rotating proactively before tool loss: **Build** -> `HANDOFF.md` + `focus` + `new_session` (never `new_app`) at `contextTokens >= 300K–340K` or `oomRisk == "high"`; **Gemini Web (`:3008`)** -> open a fresh 0-turn tab after a heavy tool turn (`> 25 min`) or `>= 3` turns in one tab.
   - **`BLOCKED_INFRA_MCP_DETACHED`** (or memory-only `CLEAN_NO_CHANGES`): auto-open a fresh 0-turn Carbon tab and retry (max 2 consecutive infra retries).
   - **`BLOCKED_UNVERIFIED`**: stop and report to user.
   - **`CLEAN_NO_CHANGES`** (with live in-turn tool/gate counts): set `clean_streak = 1` -> Phase 2.
4. **Build False-Lock Guard (`ISS-020`)**: Build is quota-exhausted only when ALL 3 signals hold simultaneously: (1) HTTP 429/quota signal, (2) backend `buildQuotaExhaustedAt` / active cooldown, AND (3) grey Send button. Otherwise `supervisor_content.js` mechanically force-clicks Send. Fail over to Gemini Web `Carbon` only on confirmed exhaustion.

### Phase 2: Fresh Blind Independent Cross-Audit (`1/2 -> 2/2`)
1. Open **ONE brand-new 0-turn tab** (`web_open_worker`) BEFORE closing the finished tab; confirm `Carbon` + (on Gemini Web) `geminiWorkMode: "task"`.
2. Dispatch **Template C** (repo path + Phase 0 Spine only; never prior rationalizations), arm `watch_worker.py`, and wait passively:
   - **`CLEAN_NO_CHANGES`** (live in-turn evidence, 0 Tier 3 blockers): `clean_streak = 2` -> Phase 3.
   - **`FOUND_AND_FIXED`**: reset `clean_streak = 0`, hot-activate if applicable (retiring pre-reload tabs), iterate until `1/2`, then open 1 fresh blind tab for `2/2`.
   - **`BLOCKED_INFRA_MCP_DETACHED`**: auto-retry in a fresh 0-turn Carbon tab (max 2 consecutive).
   - **`BLOCKED_UNVERIFIED`**: stop and report to user.

### Phase 3: Teardown & Optional Auto-Shutdown
1. Append final receipt to gitignored `<REPO_PATH>/HANDOFF.md` (journey summary, rounds, gates, `2/2` sign-off, `OUT_OF_SCOPE_OBSERVATIONS`, out-of-band sync reminders like Tampermonkey userscripts or desktop kits, git state).
2. If Build was used, run `web_build_instructions(tab_id=<BUILD_TAB_ID>, action="clear_project")`.
3. Confirm zero unintended `git commit`/`git push`. **NEVER auto-shutdown** unless explicitly requested same day.

## 5. Operational Pitfalls & Mitigations

1. **Open New Tab BEFORE Closing Old Tab**: Closing the sole Edge tab kills the window and breaks extension SSE.
2. **Mechanical Task Mode (Zero CUA)**: Fresh `/app` tabs default fail-closed to `gemini_mode="task"` inside `supervisor_content.js`; never use `Chat` mode or `cua-driver`.
3. **`:3008` Self-Safety**: Instruct Gemini Web workers **never** to restart `streamable-3008` mid-turn; host restarts daemons and reloads extensions between idle turns.
4. **Focus Build Tab Before `new_session`**: Background Build tabs may skip Angular's `+` mat-menu; call `focus` first.
5. **Sentinel Hygiene**: Forbid workers from mentioning `[[SUPERVISOR_DONE]]` before final completion; always check `lastReplyTail` for a real `VERDICT:`.
6. **`:3008` Activity & Tool-Cap / Mid-Abort Recovery**: Pass `--frozen-generating-sec 900` on Gemini Web; check `recentTelemetry.lastToolCallAgeSec` / `streamable-3008.log` before declaring hang. On tool-cap pause or mid-generation abort (short collapsed header + `hasRetryButton: true` with idle `:3008`), send `web_intervene(action="nudge", message="继续")` and re-arm watcher.
7. **Server Auto-Compaction & `reload_extension` Lock**: Proactively rotate Gemini Web tabs after `> 25 min` turns or `>= 3` turns to avoid `:3008` detachment; check `web_list_workers` global idle before `reload_extension` and retire pre-reload tabs immediately after.

## 6. Reusable Prompt Templates (Domain-Agnostic)

### Template A — Phase 1 Initial Goal-Aligned Audit
```text
Target repo: <REPO_PATH> (read AGENTS.md, PRD/spec/README, and Goal & User-Journey Spine in HANDOFF.md first).
Hard Rule: ZERO adding/removing features, ZERO UI redesign or architecture overhaul. Only clarify existing goals and fix the path to achieve them.
Run TWO passes in order:
1) Pass 1 (Top-Down Goal & User-Journey Audit): Trace every journey in the Spine end-to-end (trigger -> state -> side effect -> visible outcome) for goal drift, silent degradation, broken UI/config/IPC wiring, and mock-vs-reality boundary gaps (never let mocks certify live DOM/Win32/HTTP/MCP/daemon boundaries). Clean dead branches/helpers in-path.
2) Pass 2 (Bottom-Up Hygiene): Enforce all 7 hygiene gates (static/security/sync green, 0 lazy ignores; 0 dead code/orphans; contract + UTF-8 no-BOM LF parity; SSOT deduplication; serial real-engine tests with clean teardown—plus 0.0 MB GPU VRAM & clean DB when applicable; strict repo boundaries & NO git commit/push unless authorized; 1:1 docs/skills/dist/index sync).
Tiers: Fix all Tier 1 in-place and re-verify. NEVER edit for Tier 2 ideas—list under OUT_OF_SCOPE_OBSERVATIONS. If local MCP tools detach (`not-found`), NEVER sign off from memory—stop and emit `VERDICT: BLOCKED_INFRA_MCP_DETACHED`. If a P0 boundary is unverifiable or specs contradict, emit `VERDICT: BLOCKED_UNVERIFIED`.
End with `VERDICT: FOUND_AND_FIXED` (bullet receipt) or `VERDICT: CLEAN_NO_CHANGES` (MUST cite fresh live in-turn tool/gate counts). Put [[SUPERVISOR_DONE]] alone on the final line ONLY when finished (never mention it earlier).
```

### Template B — Same-Session Follow-Up Re-Audit
```text
Stay in this conversation to save context (verify against live runtime if daemons restarted).
Do NOT rely on memory from your prior turn: probe negative/edge cases on your own edits (null/empty, races, persistence failure & rollback, live boundary behavior), check remaining untested Spine paths (Pass 1), and re-run affected hygiene gates (Pass 2) via live tools. Zero adding/removing features; no mock substitution for live boundaries.
- MCP tools detached (`not-found`) -> `VERDICT: BLOCKED_INFRA_MCP_DETACHED`.
- Any Tier 1 issue -> fix in-place, re-verify, end with `VERDICT: FOUND_AND_FIXED` + receipt.
- Zero Tier 1 & all P0 boundaries verified via live tools in THIS turn -> zero edits, `VERDICT: CLEAN_NO_CHANGES` + fresh live counts.
- Unverifiable P0 boundary -> `VERDICT: BLOCKED_UNVERIFIED` + blocker.
Put [[SUPERVISOR_DONE]] alone on the final line ONLY when finished.
```

### Template C — Phase 2 Fresh Blind Cross-Audit (`1/2 -> 2/2`)
```text
You are a brand-new blind red-team auditor for <REPO_PATH> (read AGENTS.md, PRD/spec/README, and ONLY the Goal & User-Journey Spine in HANDOFF.md; treat prior claims and mocks as untrusted).
Hard Rule: ZERO adding/removing features, ZERO UI redesign or architecture overhaul.
1) Pass 1 (Top-Down): First cross-check real codebase entrypoints (UI/CLI/IPC/HTTP/MCP/daemons) against the Spine to catch omitted entrypoints, then trace every journey end-to-end for goal drift, silent degradation, broken wiring, and unverified live boundaries.
2) Pass 2 (Bottom-Up): Independently verify all 7 hygiene gates (static/security/sync, 0 dead code, contract/UTF-8 LF parity, SSOT, serial real-engine tests—plus 0.0 MB GPU VRAM & clean DB when applicable, repo boundaries & no unintended git commit/push, 1:1 docs/skills/dist/index sync).
- MCP tools detached (`not-found`) -> NEVER sign off from memory; emit `VERDICT: BLOCKED_INFRA_MCP_DETACHED`.
- Any Tier 1 issue -> fix in-place, re-verify, end with `VERDICT: FOUND_AND_FIXED` + receipt.
- Zero Tier 1 & all P0 boundaries verified via live tools in THIS turn -> zero edits, `VERDICT: CLEAN_NO_CHANGES` + fresh live counts.
- Unverifiable P0 boundary -> `VERDICT: BLOCKED_UNVERIFIED`.
List Tier 2 ideas strictly under OUT_OF_SCOPE_OBSERVATIONS without editing code. Put [[SUPERVISOR_DONE]] alone on the final line ONLY when finished.
```
