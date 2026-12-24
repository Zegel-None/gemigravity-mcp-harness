# Stage 2 & Gate: Boundaries, Ratchets & Characterization Tests

Legacy codebases fail when teams try to enforce ideal rules overnight or refactor untested code blindly. Use **ratchets** (only allow improvement) and **characterization tests** (lock current behavior).

## 1. Typecheck Gate (Mandatory — `biome`/`ruff` Do NOT Replace This)

- **TypeScript**: `tsc --noEmit` (or project workspace build).
- **Python**: `pyright` / `basedpyright` (supports baseline JSON ratchet) or `mypy`.

## 2. Ratchet-Only Baselines ("Zero New Violations")

Never dump thousands of red errors on a legacy repo. Freeze existing violations and fail only on regressions:
- **JS/TS Boundaries**: `npx depcruise --output-type err-long --config` -> generate baseline via `npx depcruise-baseline`, then gate with `--ignore-known`. Skip `depcruise` orphan checks (`knip` handles orphans). Enable `depcruise` only when restructuring JS/TS layers.
- **Python Lint / Types**: `ruff check --add-noqa` (with tracking comment) or `basedpyright --writebaseline`.
- **ESLint**: ESLint bulk suppressions (`--suppress-all` / suppressions file) so new/edited lines must be clean.
- **SAST**: `semgrep scan --baseline-commit <base-ref>` to block newly introduced vulnerabilities.

## 3. Characterization / Golden Master Tests (Zero-Test Modules)

Before refactoring any hotspot module with 0% or minimal coverage, **lock existing observable behavior first** (install as project dev-dependencies, never globally):
- **Python**: `syrupy` (`pytest` snapshots), `ApprovalTests`, or HTTP VCR (`pytest-recording` / `vcrpy`).
- **JS/TS**: `Vitest` / `Jest` snapshots, `nock` / `msw` / Playwright HAR replay.
- **Rust / Go / .NET**: `insta` (Rust), `goldie` (Go), `Verify` (.NET).

> **Swarm Test-First Two-Patch Delivery**: When non-core 0%-coverage modules are scoped for isolated Stage 3 slices, characterization tests do not need to bottleneck serial Stage 2 — have the slice author submit a dedicated **test-first patch** that passes 100% on unmodified code, passes verifier review, and lands via the integrator before the author submits the fix patch.

## 4. Public API Contracts & DB Red Zones

- **API Contract Checks** (enable when repo exposes external APIs): `oasdiff` (OpenAPI), `buf breaking` (Protobuf), `api-extractor` (TS), `griffe check` (Python), `cargo-semver-checks` (Rust).
- **Database / Migration Red Zone**: Schema files and migrations are **single-author serial only** — never assign to parallel Swarm workers. Optionally lint Postgres migrations with `squawk`.

## 5. Scoped Mutation Testing (Core Modules Only)

Never run mutation testing repo-wide. Only spot-check critical refactored files to verify test assertions actually catch bugs:
- **JS/TS**: `npx stryker run -m src/core/target.ts`
- **Python**: `mutmut run --paths-to-mutate=pkg/core/target.py`
- **Rust**: `cargo mutants --file src/core/target.rs`
