# gemigravity-dev Skill Changelog

All structural, path, command, invariant, and gate updates to `gemigravity-dev` are tracked here under Semantic Versioning (`MAJOR.MINOR.PATCH`).

- **MAJOR**: Monorepo directory restructure, transport/pool architecture overhaul, or phase router split/merge.
- **MINOR**: New workspace package, MCP tool, CLI script, SSOT policy section, or mandatory verification gate.
- **PATCH**: Command flag fix, newly discovered gotcha/implicit invariant clarification, or removal of retired paths.

## [1.1.0] - 2026-12-24

- **Added**: Shared Node ESM SSOT loader `local-runtime/harness-policy.mjs` and explicit `fileSkeletonDefaultBudgetBytes` / `fileSkeletonHardMaxBytes` policy keys in `config/harness-policy.json`.
- **Changed**: Wired `supervisor/mcp/supervisor_mcp.py`, `supervisor/bridge/server.py`, `supervisor/mcp/token_ledger.py`, and `local-runtime/*.mjs` dynamically to `config/harness-policy.json` with live monotonic watermark and gateway timeout inequality assertions in `supervisor/tests/test_monorepo_ssot_invariants.py`.

## [1.0.0] - 2026-12-24

- **Added**: Initial 4-phase progressive-disclosure `gemigravity-dev` skill (`SKILL.md`, `references/01` through `04`, and `CHANGELOG.md`).
- **Added**: Explicit zero-context baseline coordinates (`D:/Agent-Studio/gemigravity-mcp-harness`, `py -3.14 -m pytest` Python test runner rule, fixed ports `:17755/:3006/:3008/:17881`, and layer ownership map).
- **Added**: Cross-language SSOT propagation checklist anchored on `config/harness-policy.json` and `supervisor/tests/test_monorepo_ssot_invariants.py`.
- **Added**: Deterministic self-evolution and mirror-sync gate (`scripts/verify_harness_sync.py`) enforcing path existence checks, SemVer + `CHANGELOG.md` alignment, and multi-host skill directory parity.
