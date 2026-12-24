# Stage 4: Unified Verification Gate & LLM Diff Review

## 1. Run Unified Gate (`scripts/gate.ps1`)

Run before accepting any slice or landing any commit into the integration branch:

```powershell
$skillDir = "$env:USERPROFILE\.gemini\config\skills\legacy-tech-debt"
pwsh -NoProfile -File "$skillDir\scripts\gate.ps1" `
  -Repo "." `
  -BaseRef "HEAD~1" `
  -BuildCmd "npm run build" `
  -TypecheckCmd "npx tsc --noEmit" `
  -TestCmd "npm test" `
  -RunSemgrep
```
- Add `-PureDelete` for dead-code-only slices (lifts max lines to 800).
- Add `-AllowSharedFiles` **only** when the serial integrator applies an approved shared-file change request.
- When chaining multiple commands in `-TestCmd` under `pwsh` 7, join with `&&` (not `;`, which hides earlier failures' `$LASTEXITCODE`).
- Both `-BaseRef` and the slice under test (`HEAD`) must be committed on the worker's isolated branch (`semgrep scan --baseline-commit $BaseRef` compares committed `HEAD` against `$BaseRef`).
- When modifying lines that already trigger a Semgrep rule (e.g., an existing `urlretrieve`), `--baseline-commit` flags the edited line as a new finding: pre-scan modified files with `semgrep scan --config auto <file>` before committing, and eliminate the risk structurally (e.g., `build_opener` with `HTTPSHandler` only) rather than adding inline `nosemgrep` suppressions.

## 2. What `gate.ps1` Enforces Automatically

1. **Diff Size**: `<= 12` files and `<= 400` lines (`800` with `-PureDelete`).
2. **Forbidden Zone**: Fails if workers touched manifests, lockfiles, CI, migrations, or barrel/`__init__.py` exports.
3. **Line-Ending / Encoding Guard**: Rejects files whose diff disappears under `git diff -w --ignore-cr-at-eol`.
4. **Test-Integrity Check**:
   - Rejects deleted test files;
   - Rejects newly added `.skip(`, `.only(`, `xit(`, `xdescribe(`, `@pytest.mark.skip`, `@pytest.mark.xfail`, `#[ignore]`, `t.Skip(`;
   - Fails if net assertion count dropped in modified test files.
   - **Rule**: Have the verifier review any test-file diff separately!
5. **Diff Secret Scan**: Runs `gitleaks` on the slice patch.
6. **Build / Typecheck / Test / Semgrep Baseline**: Verifies clean execution and zero new SAST issues.

## 3. Clean Unified Diff for LLM Reviewers

Always inspect unified diffs (which LLMs parse far more accurately than side-by-side tools) while suppressing whitespace noise:

```powershell
git diff --stat <base>..HEAD
git diff -w --ignore-blank-lines --diff-algorithm=histogram -M -C <base>..HEAD
```

## 4. Project-Native Completion Gates

If the repository defines its own completion gate (for example `npm run gate` or `AGENTS.md` ledger/bundle rules such as `FIX_HISTORY.md`, `CODEBASE_INDEX.md`, `ADR.md`, or built UI artifacts), **the project-native gate is authoritative** for documentation, ledger, and artifact requirements:
- Run `gate.ps1` on every isolated slice to enforce slice-level guardrails (size caps, forbidden zone, test integrity, secret scan).
- Run the project-native gate on the integration workspace after each merge into the base/working tree (with `--skip-tests` prohibited at final sign-off).
