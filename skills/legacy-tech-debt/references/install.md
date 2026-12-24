# Windows Installation Reference (Read Only If Missing)

Only install missing P0/P1 CLI tools when `debt-scan.ps1` reports them missing or when a target repo's stack requires them.

## Core P0 / P1 CLIs

| Tool | Role | Windows Install Command | Verify |
|---|---|---|---|
| `lizard` | Multi-language function CCN/NLOC | `uv tool install -p 3.12 lizard` | `lizard --version` |
| `scc` | Fast language inventory | `go install github.com/boyter/scc/v3@latest` | `scc --version` |
| `vulture` | Python dead-code candidates (>=90%) | `uv tool install -p 3.12 vulture` | `vulture --version` |
| `deptry` | Python dependency hygiene (needs venv) | `uv tool install -p 3.12 deptry` | `deptry --version` |
| `depcruise` | JS/TS boundary ratchet (`--ignore-known`) | `npm install -g dependency-cruiser` | `depcruise --version` |

## Pre-Installed Ecosystem CLIs

- `ruff` (`ruff --version`), `biome` (`biome --version`), `knip` (`knip --version`), `jscpd` (`jscpd --version`), `gitleaks` (`gitleaks version`), `osv-scanner` (`osv-scanner --version`), `sg` (`sg --version`), `semgrep` (`semgrep --version`), `gitnexus` (`gitnexus --version`).
