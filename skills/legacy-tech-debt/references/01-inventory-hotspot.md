# Stage 1: Inventory, Hotspots & Single-Agent Triage

Do **NOT** spawn 4 LLM workers just to run deterministic CLI tools. Run `scripts/debt-scan.ps1` once, then assign **1 Triage Agent** to read `summary.md` and top slices of `findings.jsonl`.

## 1. Run Deterministic Scan Outside Repo

```powershell
$skillDir = "$env:USERPROFILE\.gemini\config\skills\legacy-tech-debt"
pwsh -NoProfile -File "$skillDir\scripts\debt-scan.ps1" -Repo "."
```
- All raw JSON/text outputs go to `$env:TEMP\debt\<repo>-<hash>\raw\`.
- Only `summary.md` (<120 lines) and normalized `findings.jsonl` are read by agents.

## 2. Hotspot Ranking (`lizard` + `git` churn)

`hotspot.py` combines function-level cyclomatic complexity (`lizard`: CCN > 15, NLOC > 80, params > 5) with 12-month `git log --numstat` churn, automatically skipping bulk formatting/rename commits (`> 200` files) and any `--ignore-revs` SHAs.

## 3. Clone Noise Control (`jscpd`)

`jscpd` emits high noise across boilerplate/tests. Prioritize **`hotspot_clone`** entries (duplications intersecting Top-N hotspot files) and ignore standalone boilerplate clones unless refactoring that module.

## 4. Language-Native Ecosystem Tools (Beyond JS/Python)

Prefer project-native tools when onboarding Go, Rust, Java, or C# repositories instead of inventing ad-hoc scripts:
- **Go**: `golangci-lint run`, `staticcheck ./...`, `go run golang.org/x/tools/cmd/deadcode@latest ./...`, `govulncheck ./...`
- **Rust**: `cargo clippy --all-targets`, `cargo machete` (unused Cargo deps), `cargo audit`
- **Java**: `PMD` / `CPD`, `SpotBugs`, `ArchUnit` (architecture boundary tests), `OpenRewrite` (large-scale migrations)
- **C# / .NET**: Roslyn analyzers, `dotnet format --verify-no-changes`, `dotnet list package --vulnerable --outdated`

## 5. Build, Config & Hygiene Debt Checklist

Include quick read-only checks during triage:
- **Dockerfiles / Shell**: `hadolint`, `shellcheck`
- **Commented-out code / stale TODOs**: `ruff --select ERA001` (Python), `git grep -n "TODO\|FIXME\|HACK"`
- **Stale env vars & dead feature flags**: cross-check `.env.example` / config schemas via `git grep`
