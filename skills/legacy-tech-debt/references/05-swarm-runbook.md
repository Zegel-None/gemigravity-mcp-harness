# Swarm Execution Runbook & Hard Parameters

## 1. Wave-Gated Launch Sequence (When Combined with `/swarm`)

When onboarding or auditing a legacy codebase with `/swarm`, **override the habit of spawning every worker on Turn 1**:
1. **Turn 1 — Wave 0 (Baseline Only)**: Spawn ONLY `baseline` (+ `monitor`). Do NOT spawn area `recon-*` workers or `verifier` yet.
2. **Wave 1 — Targeted Recon**: Only AFTER `baseline` posts `[done]` with `#seq` (containing `summary.md`, `gitnexus analyze` status, coverage, and stack check summary), spawn `<= 3` code-area `recon-*` workers plus an optional `1` `docs/ledger` recon worker (read-only total `<= 4`; keep `verifier` lazy) referencing `#seq` so they inspect ranked hotspots instead of cold-reading the repo.
3. **Wave 2 — Lazy Verifier & Serial Stage 2**:
   - Spawn `verifier` **only when** recon reports or code slices are ready to verify (never idle-paying on Turn 1).
   - Stabilize shared core, manifests, and cross-boundary IPC (e.g. Tauri `#[tauri::command]` <-> frontend `invoke()`, shared workspace packages) **serially in Stage 2** before launching Stage 3 write workers.
   - After Stage 2 lands and before computing Stage 3 slice blast radii, re-run `gitnexus analyze --skip-agents-md` (raising `$env:GITNEXUS_LBUG_BUFFER_POOL_SIZE` on large repos) so `impact` queries reflect the updated codebase rather than a stale graph.

## 2. Model Tiering Note

- Follow `native_swarm` rules: do NOT silently pick or switch models without user permission (`add` inherits the coordinator's model by default).
- However, if the user started the session on a heavy/XHigh reasoning model, briefly ask/offer **after Wave 0** to pin routine read-only recon or mechanical cleanup workers to a faster model (keeping heavy reasoning for Stage 2 core refactors and final `verifier` reviews) to save quota.

## 3. Hard Operational Limits

- **Concurrency**:
  - Write workers: **<= 3** (max 4 only after merge queue runs smoothly)
  - Read-only / verifier workers: **<= 4** (`<= 3` code-area recon + optional `1` docs/ledger recon in Wave 1; `verifier` added lazily when deliverables are ready)
- **Slice Size**:
  - Max **12 files** and **<= 400 changed lines** per slice (pure dead-code deletion slices may go up to **800 lines**). Size refactor slices by `added + deleted` (`git diff --numstat` churn), not net line delta, and pre-split oversized refactors into sequential sub-slices during triage.
  - **One debt type per slice** (never mix dead-code deletion, formatting, and logic refactoring)
  - **One logical change = one revertable commit**
- **Disjointness Rule**:
  - Each slice's `write-set + GitNexus impact` blast radius must NOT overlap any other active slice's write-set.
  - Exported/public/IPC signatures are **frozen during Stage 3** (modify only in serial Stage 2).

## 4. Shared-File Forbidden Zone

Write workers must NEVER modify:
- `package.json`, lockfiles, `pyproject.toml`, `Cargo.toml`, `go.mod`
- CI workflows (`.github/`), Dockerfiles, global configs
- Database migrations (`*migration*`)
- Barrel / re-export entrypoints (`index.ts`, `__init__.py`), DI/route registries

If a slice needs one of these changed, the worker pauses and posts a **Shared Change Request** to `@coordinator` for the serial integrator.

- **Approved Stage 2 Dependency/Pinning Requests**: Upgrading a dependency to patch an active CVE or pinning a floating `"latest"` specifier to its already-resolved lockfile version may be executed serially in Stage 2 as an approved Shared Change Request — one dependency per isolated patch, with the lockfile diff reviewed separately. If patching requires a major-version migration, abort the upgrade and defer it to the roadmap.

## 5. Stop-Loss Guardrails

- **2 consecutive gate failures** on the same check -> **roll back slice and escalate** (do not burn turns guessing).
- **Distinguish Flaky Contention Before Counting Stop-Loss**: When multiple workers share one host and run `cargo`/`npm` concurrently, wall-clock-sensitive tests may time out falsely under CPU contention. Re-run any single failed test in isolation before incrementing the 2-failure stop-loss counter; if it passes solo, quarantine it in `baseline-fail.txt` and record it for roadmap hardening rather than rolling back a valid slice.
- Max **3 repair iterations** or **60 minutes** wall-clock per slice.
- Diff exceeds size cap by **> 50%** -> abort and re-slice smaller.
- Task requires touching files outside the assigned slice -> stop and ask coordinator first.

## 6. Serialized Merge Queue (No Big-Bang Merge)

Never merge 4 branches at the end in one big bang:
1. Merge **lowest-risk / smallest slices first**: `pure deletion -> mechanical fixes -> refactoring`, bottom-up by architecture layer.
2. As soon as a slice passes `scripts/gate.ps1`, merge it into the integration branch.
3. Rebase remaining active slices onto the updated base and re-run `gate.ps1` before merging the next one.

### No-Commit Mode Patch Merge Queue

When the user instructs not to commit on `main` during cleanup:
- Workers commit locally inside their isolated branch/worktree, pass `gate.ps1`, and export `git format-patch -1` to `$env:TEMP`.
- The serial `integrator` applies each verified patch onto the main working tree with `git apply --3way <patch>` (without committing `main`), updates living docs/artifacts, runs the project gate, and exports `main-integrated.patch` via `git add -N` on untracked new files + `git diff HEAD` followed by `git reset` (to restore unstaged status without losing files).
- Remaining write workers sync via `git checkout -B <worker-branch> main && git apply <main-integrated.patch> && git add -A && git commit` and verify diff file count parity before starting their next slice.

## 7. Windows & Workflow Tool Hygiene

- Enable `git config core.longpaths true` on deep Node/Rust repos.
- Rely on shared `pnpm` store and `uv` cache so `share` / `branch` workspaces install dependencies fast.
- Do NOT mix 3 overlapping trackers: use `OpenSpec` only when changing external contracts, `Beads` (`bd`) only for multi-session dependency graphs, and the Swarm board for live coordination.
- **Nested Git Repo / Non-Git Workspace Root Fallback**: When the coordinator workspace root is not a Git repository (so `workspace:"share"` fails with VCS `Unknown`), run write workers with `workspace:"inherit"` inside isolated `$env:TEMP\<prefix>-wt-<name>` worktrees (`git worktree add $env:TEMP\<prefix>-wt-<name> -b <prefix>/<name> HEAD`), sharing `$env:CARGO_TARGET_DIR` safely via Cargo's lockfile; on wrap-up, remove all worktrees (`git worktree remove`) and temporary branches (`git branch -D`).
