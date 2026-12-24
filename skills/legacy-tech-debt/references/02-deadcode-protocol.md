# Stage 3A: Dead-Code Verification Protocol (Anti-False-Positive)

**Ironclad Law**: Outputs from `knip`, `vulture`, and `deptry` are **candidates**, never facts. **Discoverer, Deleter, and Verifier MUST be separate roles.**

## 0. False-Positive Circuit Breakers (Calibrate Before Acting)

1. **`knip` > 15% unused files**: Stop immediately — the project's `entry` / `project` / workspace config in `knip.json` is misconfigured (common cause: root `package.json` lacks `workspaces` while actual apps live in nested packages such as `apps/desktop/ui`). Run `knip --directory <pkg>` per nested package or fix entrypoints/workspaces first before deleting anything.
2. **10-sample audit**: Pick 10 random candidates and verify them manually/independently. If **> 2** are false positives, halt the batch, update tool config or local exclusions, and re-scan.

## 1. Five-Step Evidence Ladder (Required for Every Candidate)

1. **Symbol references**: Check both `Serena` (`find_referencing_symbols`) and `GitNexus` (`context`); **both must show 0 callers**.
   - *Swarm CLI fallback*: When a worker lacks Serena/GitNexus MCP tools, run `gitnexus context <symbol>` and `gitnexus impact <symbol>` against the existing index, combined with compiler/typecheck unused diagnostics (`rustc` `dead_code`, `tsc` `noUnusedLocals` / `TS6133`), and tag the finding `Step1=CLI-fallback`. If neither MCP nor CLI+compiler evidence is available, cap the candidate at **Class C**.
2. **Repo-wide string grep**: Run `git grep -nw "<name>"` across ALL files, including `.yaml`, `.json`, `.toml`, HTML templates, SQL, route tables, docs, and CI scripts.
3. **Dynamic feature scan**: Search the defining file/module for `getattr`, `importlib`, `__import__`, `require(var)`, ``import(`...`)``, registries, or framework hooks (`@app.route`, `@pytest.fixture`, `@receiver`, `@task`, `entry_points`, `INSTALLED_APPS`, DI containers, serializer fields, `__all__`).
4. **Public API exclusion**: If the repo is a published library (`package.json` `exports`/`main`/`bin` or installable Python package), treat all exported public symbols as live API unless explicitly deprecated.
5. **Runtime evidence (when available)**: Production coverage, access logs, or APM traces.

## 2. Risk Classification

- **Class A (Safe Auto-Fix)**: Unused local variables or private imports -> clean via `ruff` / `biome` safe fixes, excluding `__init__.py` re-exports and side-effect imports.
- **Class B (Delete After Full Evidence + Gate)**: Unexported private functions/files with 0 evidence in steps 1–4 (`vulture` confidence **>= 90%** only). **Note**: If module test coverage is **0%**, "tests pass" proves nothing — downgrade to Class C!
- **Class C (Report Only — Do NOT Auto-Delete)**: Decorated items, exports, class attributes/model fields, `vulture` 60–80%, or anything matching dynamic patterns. Optionally add a **tombstone deprecation log** first and delete in a later release.

## 3. Execution & Smoke Rules

- One logical deletion batch per commit; never mix dead-code deletion with refactoring in the same slice.
- Always run import/collection smoke tests (`pytest --collect-only`, `python -c "import pkg"`, `tsc --noEmit`, app startup) to catch broken imports.
- Record rejected false positives in an untracked local whitelist (`.debt/` added to `.git/info/exclude`) so they are never re-flagged.
