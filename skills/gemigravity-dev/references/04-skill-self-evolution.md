# Phase 4: Skill Self-Evolution, Drift Detection & Version Control

`gemigravity-dev` is a living engineering contract, not a static document. Whenever codebase evolution invalidates or outgrows what is written in `skills/gemigravity-dev/`, update and version-bump this skill **in the exact same turn**.

## 1. Mandatory Self-Update Triggers

Execute this workflow immediately whenever your task or discovery hits any of these 5 triggers:

1. **Topology / File Path Change**: Added, renamed, moved, or deleted a workspace package (`packages/*`, `apps/*`), core script (`scripts/*`, `local-runtime/*.mjs`), or directory listed in `SKILL.md` or `references/01..03`.
2. **SSOT Schema / Port / Watermark Structure Change**: Added or renamed top-level keys, ports, or invariant tests around `config/harness-policy.json`.
3. **Gate / Toolchain Change**: Added, replaced, or retired a test suite, npm script, Python runner version (`py -3.14`), or `stage-gate.mjs` profile.
4. **MCP Surface Change**: Added, renamed, or retired tools on `streamable-mcp-hub.mjs` (`:3008`), `gateway-edge3006.json` (`:3006`), or `supervisor_mcp.py`.
5. **New Recurring Pitfall Discovered**: Encountered a non-obvious implicit invariant or failure mode that cost debugging turns and should permanently protect future zero-context sessions.

*(Do NOT bump the skill for routine bug fixes or internal logic tweaks that leave all documented paths, commands, ports, and invariants intact.)*

## 2. Semantic Versioning Rules (`vMAJOR.MINOR.PATCH`)

`skills/gemigravity-dev/CHANGELOG.md` is the canonical version ledger, and `skills/gemigravity-dev/SKILL.md` carries the active version callout (`> **Skill Version**: \`vX.Y.Z\` (synced \`YYYY-MM-DD\` ...)`):

- **Bump `MAJOR` (`v1.x.y -> v2.0.0`)**: Monorepo split/merge, replacement of core supervision architecture, or restructuring of the 4 phase reference files.
- **Bump `MINOR` (`v1.0.x -> v1.1.0`)**: New package/module, new MCP tool or CLI entrypoint, new mandatory verification gate, or new SSOT propagation target.
- **Bump `PATCH` (`v1.0.0 -> v1.0.1`)**: Path rename fix, command flag update, newly documented implicit invariant/gotcha, or pruning obsolete text.

## 3. Four-Step Atomic Self-Update Procedure

### Step 1: Edit Canonical Repo Source First (`<REPO>/skills/gemigravity-dev/`)

1. Update the affected section in `D:/Agent-Studio/gemigravity-mcp-harness/skills/gemigravity-dev/SKILL.md` and/or `references/01..04.md` (keep text concise; prune obsolete rules instead of stacking contradictions; avoid em-dashes and retired split-repo path strings).
2. Prepend a dated `## [X.Y.Z] - YYYY-MM-DD` entry at the top of `skills/gemigravity-dev/CHANGELOG.md` summarizing **Added / Changed / Removed** items in 2-5 lines.
3. Update the `> **Skill Version**: \`vX.Y.Z\` (synced \`YYYY-MM-DD\` ...)` badge near the top of `SKILL.md` so it matches the top `CHANGELOG.md` version exactly.
4. If top-level phase paths changed, align `<REPO>/AGENTS.md` as well.

### Step 2: Run Deterministic Multi-Host Mirror Sync & Drift Verification

Run the sync script from `<REPO>` to propagate `<REPO>/skills/gemigravity-dev/` to local host skill directories (`~/.gemini/config/skills/gemigravity-dev/` and `~/.agents/skills/gemigravity-dev/`) and verify zero broken path/script references:

```powershell
py -3.14 scripts/verify_harness_sync.py --sync-skills
agnix --target antigravity skills/gemigravity-dev/SKILL.md
```

- `verify_harness_sync.py` parses backticked repo-relative file paths and `npm run <script>` commands inside `skills/gemigravity-dev/`, failing immediately if any referenced file or npm script no longer exists, if `SKILL.md` and `CHANGELOG.md` versions disagree, or if any mirror copy is out of sync.

### Step 3: Sync Gemini Web Persistent Skill Store (When Operating Inside Gemini Web)

If you are executing inside Gemini Web with `skills:write_skill_file` and `skills:update_skill` tools available:

1. Call `skills:write_skill_file(skill_name="gemigravity-dev", path="<rel_path>", content=...)` for every modified file (`SKILL.md`, `CHANGELOG.md`, and any touched `references/*.md`) in one tool turn.
2. In the next tool turn, call `skills:update_skill(name="gemigravity-dev", skill_dir="gemigravity-dev")` **once** to commit the updated multi-file package to Gemini Web storage.

*(If operating in a local-only CLI/Build worker without Gemini Web `skills:*` tools, Steps 1 and 2 complete the Git + local host sync; note `Gemini Web skill store pending next Web sync` in your 1-line delivery note if applicable.)*

### Step 4: Stage Together in Git

Commit `skills/gemigravity-dev/*` (and `AGENTS.md` if touched) in the **same Git commit** as the code change that triggered the update so `git log -p skills/gemigravity-dev/` provides an auditable code-to-skill history.
