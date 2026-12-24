# Security, Secrets & Dependency Upgrades

## 1. Historical Secrets (`gitleaks`)

- **NEVER let Swarm workers rewrite git history** (`git filter-repo`, `BFG`, `git push --force`) when `gitleaks` finds leaked credentials in old commits.
- Correct handling: **report the commit + file + rule ID, rotate/revoke the exposed credential immediately**, and add verified test fixtures/false positives to `.gitleaksignore` only if appropriate.
- Always run `gitleaks` on each new slice diff via `scripts/gate.ps1` so no new secrets enter.

## 2. Supply-Chain CVEs & Dependency Upgrades (`osv-scanner` / `deptry`)

- **Centralize all dependency upgrades on the Integrator serially** — lockfiles (`pnpm-lock.yaml`, `uv.lock`, `package-lock.json`, `Cargo.lock`, `go.sum`) are single-source shared files and must never be edited concurrently by multiple Swarm workers.
- Beyond CVEs (`osv-scanner`), check outdated/EOL runtimes and packages via native commands (`npm outdated`, `pip list --outdated`, `go list -m -u all`, `cargo outdated`).
- For major framework migrations, prefer **deterministic codemods** (`ast-grep` rewrites, `OpenRewrite`, `jscodeshift`, `ruff --select UP`) over manual LLM edits across dozens of files.

## 3. SAST Regression Gate (`Semgrep`)

- Run `semgrep scan --baseline-commit <base-ref>` (or `semgrep_scan` MCP) on modified security-sensitive modules so legacy warnings do not block progress while new vulnerabilities are strictly rejected.
