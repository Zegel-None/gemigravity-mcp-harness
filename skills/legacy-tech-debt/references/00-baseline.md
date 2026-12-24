# Stage 0: Read-Only Baseline & Safety Net

Run Stage 0 **strictly read-only** in **Wave 0** before spawning area recon workers or editing anything.

## 1. Baseline Worker Isolation Rule

- **Single Responsibility**: The Wave 0 `baseline` runner executes ONLY baseline build/test/flaky checks, coverage capture, `gitnexus analyze --skip-agents-md`, stack checks, and `scripts/debt-scan.ps1`.
- **Do NOT bundle `docs/` / `README` audits** into `baseline` (assign documentation audit to a Wave 1 recon worker if needed).
- **Board Hygiene**: Save raw build/scan logs to `$env:TEMP\debt\<repo>\...` and post a summary to the Swarm board (pass/fail counts, flaky quarantine list, coverage summary, stack-check counts, `summary.md` path) — paste raw logs by path, not inline; no line cap, and never omit key facts or evidence to save lines.

## 2. Reproducible Green Baseline & Flaky Quarantine

1. Run the project's native build, typecheck, and test suite 2–3 times if flakiness is suspected.
2. Record failing or flaky pre-existing tests into an **untracked local quarantine file** (e.g. `$env:TEMP\debt\<repo>\baseline-failures.txt` or `.debt/baseline-failures.txt` added to `.git/info/exclude`).
3. Do NOT ask Swarm workers to "fix" pre-existing broken tests unless explicitly scoped as a dedicated ticket.

## 3. Stack-Specific Baseline Commands

| Stack | Typecheck / Static Check | Native Coverage | Test / Build |
|---|---|---|---|
| **Rust / Tauri** | `cargo clippy --all-targets` | `cargo llvm-cov --json` | `cargo test` |
| **JS / TS** | `npx tsc --noEmit` | `vitest run --coverage` / `jest --coverage` | `npm test` / `npm run build` |
| **Python** | `pyright` / `basedpyright` | `pytest --cov --cov-report=json` | `pytest` |
| **Go** | `go vet ./...` / `golangci-lint run` | `go test -coverprofile=coverage.out ./...` | `go test ./...` |

> **Fallbacks when native coverage tools differ or are absent**:
> - **JS/TS (`node:test` / `tsx --test` without vitest/jest)**: Run `npx --yes c8 <test command>` (e.g., `npx --yes c8 npx --yes tsx --test ...`) to capture line/branch coverage.
> - **Rust without `cargo-llvm-cov`**: Do **not** install `cargo-llvm-cov` unprompted; record coverage as `"uncollected"` with reason, use files with zero `#[test]` blocks as a proxy inventory, and treat those modules strictly as **0% coverage** during dead-code triage (downgrading candidates to Class C).

## 4. Knowledge Graph Index

Index the clean baseline before Wave 1 recon begins (preserving existing `AGENTS.md` / `CLAUDE.md`):
```powershell
# On large Windows repos where default 256MiB buffer pool OOMs, raise it first:
$env:GITNEXUS_LBUG_BUFFER_POOL_SIZE = "2147483648"
gitnexus analyze --skip-agents-md
```
After indexing, remove any incidental editor/agent directories (e.g., `.claude/`) if created unintentionally, and verify `.gitnexus/` is ignored by `.gitignore` (if not, add `.gitnexus/` to `.git/info/exclude`).

## 5. Formatting Policy (Optional, Never Default Upfront)

**Do NOT run repo-wide formatting at Stage 0.** Upfront global formatting pollutes `git blame`, distorts git churn hotspots, triggers conflicts on active team branches, and can clash with project `.prettierrc` / `pyproject.toml`.

Only format globally if **explicitly approved**:
1. Use the project's own configured formatter (`prettier`, `eslint`, `black`, etc.); fall back to `biome` / `ruff format` only when none exists.
2. Put formatting in **its own isolated commit**.
3. Record that commit SHA in a local untracked ignore file (e.g. `$env:TEMP\debt\<repo>\ignore-revs.txt`):
   - Pass `-IgnoreRevs <file>` to `debt-scan.ps1` / `--ignore-revs` to `hotspot.py`;
   - Configure locally without touching repo files: `git config blame.ignoreRevsFile <file>`.
4. Otherwise, follow **"format only lines/files you touch"**.
