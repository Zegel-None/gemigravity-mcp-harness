---
name: gemigravity-dev
description: >-
  Develop, refactor, verify, and evolve the gemigravity-mcp-harness monorepo across
  config/harness-policy.json SSOT, local-runtime MCP gateways and shims, supervisor
  Python control plane and browser extension, TypeScript M1-M6 packages,
  control-dashboard UI, and MADR docs. Use whenever onboarding a fresh session to
  gemigravity-mcp-harness, inspecting its code graph, modifying harness or
  supervisor code, running verification gates, or self-updating and versioning
  this skill when the repository evolves.
---

# gemigravity-dev

Progressive-disclosure engineering and self-evolution workflow for the **gemigravity-mcp-harness** monorepo. Keep context lean by loading only the phase reference matching your active task.

> **Skill Version**: `v1.2.0` (synced `2026-12-24` - tracked in `CHANGELOG.md`)

## When to Use

- Onboarding a fresh session to `gemigravity-mcp-harness` and querying its AST code graph without blind file paging
- Modifying `config/harness-policy.json`, `local-runtime/` Node gateways/shims/Stitch CLI, `supervisor/` Python MCP/bridge/extension, `packages/*`, or `apps/control-dashboard`
- Running cross-language SSOT, MADR, Node, TypeScript, and Python verification gates before committing or cutting a release
- Updating and versioning `gemigravity-dev` itself whenever repository paths, scripts, ports, or architectural invariants change

## Explicit Workspace Coordinates (Zero-Context Baseline)

- **Monorepo Root (`<REPO>`)**: `D:/Agent-Studio/gemigravity-mcp-harness`
- **Runtimes**:
  - **Node.js**: `node` / `npm` / `npx tsx` (ESM monorepo with `packages/*` and `apps/*` workspaces, plus `local-runtime/`)
  - **Python Control Plane (`supervisor/`)**: Always invoke pytest via `py -3.14 -m pytest` (bare `python` on this workstation points to Python 3.15 without `pytest`)
- **Fixed Local Ports (from `config/harness-policy.json`)**:
  - `:17755` Supervisor Bridge (`supervisor/bridge/server.py`)
  - `:3006` AI Studio Build SSE Gateway (`local-runtime/gateway-edge3006.json`)
  - `:3008` Gemini Streamable HTTP Hub (`local-runtime/streamable-mcp-hub.mjs`)
  - `:17881` OAuth Reserve Slot 1 (`local-runtime/gateway-slot1.json`)
- **Monorepo Layer Map**:
  - `config/harness-policy.json`: Cross-language Single Source of Truth (ports, output caps, rotation watermarks, protected App IDs, timeouts, CREU weights)
  - `local-runtime/`: Shared SSOT loader (`harness-policy.mjs`), zero-bloat MCP shims (`harness-stdio-shim.mjs`, `lean-fs-mcp.mjs`, `repo-intel-mcp.mjs`), `streamable-mcp-hub.mjs`, `stitch-cli.mjs`, `peer-msg.mjs`, `engines/stage-gate.mjs`, `userscripts/`
  - `supervisor/`: Python orchestration control plane (`supervisor/mcp/`), HTTP bridge (`supervisor/bridge/`), Edge extension (`supervisor/extension/`), and `supervisor/tests/`
  - `packages/*` & `apps/control-dashboard` + `src/`: TypeScript M1-M6 modules (`shared-contracts`, `google-core-bridge`, `oauth-non-rotating`, `ab-benchmark`, `setup-cli`, `ultra-ecosystem-kit`) and React 19 Vite dashboard
  - `docs/adr/`: Plain-Chinese MADR v4.0.0 architecture decision records validated by `scripts/adr.mjs`
- **Skill Boundary**: `skills/gemigravity-harness` and `supervisor/skills/*` govern *operating* multi-pool AI workers; `gemigravity-dev` governs *developing and maintaining* the `gemigravity-mcp-harness` codebase itself.

## Three-Axis Skill Composition (Turn-1 Rule)

Compose this domain skill alongside its two sibling axes on Turn 1 (never single-skill satisfice):

1. **Axis 1 (Role & Pool Orchestration)**: `supervisor/skills/gemini-web/web-supervisor-director/SKILL.md` (Technical Director delegation in Gemini Web; `< 60s` per `:3006` `ctx_execute` slice in Build).
2. **Axis 2 (Engineering Methodology, mirrored in-repo under `skills/`)**: `skills/session-handoff/SKILL.md`, `skills/legacy-tech-debt/SKILL.md`, and `skills/self-debug-loop/SKILL.md`.
3. **Axis 3 (Monorepo Domain Contract)**: This skill (`skills/gemigravity-dev/SKILL.md`).

## Phase-Based Lazy Loading Router

Do **not** read all reference files upfront. Load only the file for your current phase:

| Current Phase | Trigger Situation & Co-Activated Methodology Hooks | Reference Path to Load On Demand |
| :--- | :--- | :--- |
| **Phase 1: Onboarding & Code Graph** | Starting a fresh session, checking git/handoff state, locating symbols, or tracing callers across Python/Node/TS *(compose `skills/session-handoff/SKILL.md` + `skills/legacy-tech-debt/SKILL.md`)* | `references/01-onboarding-and-codegraph.md` |
| **Phase 2: SSOT Coding & Doc Sync** | Editing `config/harness-policy.json`, `local-runtime/`, `supervisor/`, `packages/`, or UI; enforcing safety red lines and syncing docs/ADRs *(compose `supervisor/skills/gemini-web/web-supervisor-director/SKILL.md` + `skills/self-debug-loop/SKILL.md` for telemetry-anchored thresholds)* | `references/02-coding-ssot-and-sync.md` |
| **Phase 3: Delivery Gates & Release** | Running graded verification gates (`scripts/verify_harness_sync.py`, `py -3.14 -m pytest`, Node/Vitest, `stage-gate`), committing, and reporting *(compose `skills/self-debug-loop/SKILL.md` for independent `audit-only` verification)* | `references/03-delivery-gates-and-release.md` |
| **Phase 4: Skill Self-Evolution** | Any repo change invalidates paths, scripts, ports, tools, or gates documented in this skill (mandatory same-turn self-update + SemVer bump) | `references/04-skill-self-evolution.md` |

### How to Load a Phase Reference

- **In Gemini Web (Skill Tools available)**: Call `skills:get_skill_resources(name="user:gemigravity-dev", filenames=["references/<file>.md"])`.
- **In Local MCP Workers (Build / Antigravity / DSH)**: Call `read_lines` on `D:/Agent-Studio/gemigravity-mcp-harness/skills/gemigravity-dev/references/<file>.md` (always read from `<REPO>/skills/...` inside `D:/Agent-Studio` rather than `C:/Users/...` to stay within allowed workspace roots).
