---
name: legacy-tech-debt
description: >-
  存量代码仓接管审计、配置漂移治理与安全渐进式消债技能。在以下决策节点必须触发：(1) 新会话首次接管存量代码仓或脏工作树（排查过时硬编码、跨文件常量漂移、死代码、废弃接口残留、CRLF/BOM 污染与未提交改动取舍）；(2) 评估并拆解跨语言 SSOT 收敛或技术债清理波次，在不动业务逻辑的前提下制定可回滚的分步提交方案；(3) 识别散落在脚本、技能文档与测试断言中的历史遗留暗锁。Use whenever onboarding onto an existing or dirty repository, auditing stale configs/hardcoded drift/dead code/tech debt, pruning polluted working-tree edits, or planning safe incremental refactoring waves.
---

# Legacy Tech-Debt Audit & Swarm Cleanup

## 0. Proactive Decision-Node Entry Points (Single-Agent, Director+Build, or Swarm)

- **Turn-1 Brownfield / Dirty-Tree Takeover**: Run Stage 0 read-only inventory first (`git status`, `git diff`, baseline test health, code graph, CRLF/BOM scan, and stale config/constant drift check) before proposing edits or pruning polluted uncommitted files.
- **Cross-Language SSOT Convergence & Hidden-Lock Hunting**: Treat static scanner outputs (`knip`, `vulture`, `deptry`, `jscpd`, `ast_search`) as candidates only; verify callers across code, configs, tests, and skill docs, and split cleanup into isolated revertable commits (`pure deletion/pruning -> hygiene/ratchets -> SSOT wiring`).

## 1. Wave-Gated Swarm Launch (Overrides Turn-1 All-at-Once Spawning)

Do **NOT** spawn area `recon-*` workers or `verifier` alongside baseline on Turn 1:

- **Wave 0 (Turn 1 - Baseline Only)**: Spawn ONLY 1 `baseline` worker (+ `monitor` if Swarm). `baseline` runs `gitnexus analyze --skip-agents-md`, reproducible green build/test + flaky quarantine, native coverage, stack checks (`cargo clippy` / `tsc --noEmit` / `pyright`), and `scripts/debt-scan.ps1`. Never bundle `docs/` audit into `baseline`; put raw logs in `$env:TEMP\debt\...` and post a summary (`#seq`) that keeps every key fact and evidence (counts, failures, file:line, artifact paths) - no line cap; never trade completeness for brevity.
- **Wave 1 (After Wave 0 Posts `#seq`)**: Spawn `<= 3` targeted code-area `recon-*` workers plus an optional `1` `docs/ledger` recon worker (read-only total `<= 4`; keep `verifier` lazy until Stage 1+ deliverables exist), referencing Wave 0's `#seq` and `summary.md` so no worker reads blindly.
- **Wave 2 (Lazy Verifier & Isolated Write Swarm)**: Spawn `verifier` **only** when deliverables are ready to verify (never on Turn 1). Stabilize shared core / IPC / exported APIs serially in Stage 2 before launching `<= 3` write workers (only if `>= 4` decoupled slices remain).

## 2. Stage -> Reference -> Role Routing

| Stage | Goal | Read Reference | Who Acts |
|---|---|---|---|
| **0. Baseline** | Green build/test, flaky quarantine, coverage, GitNexus graph | [00-baseline.md](./references/00-baseline.md) | 1 `baseline` Worker (read-only, Wave 0) |
| **1. Triage** | Run `debt-scan.ps1` + `hotspot.py` outside repo; triage Top-N | [01-inventory-hotspot.md](./references/01-inventory-hotspot.md) | Script + Wave 1 Recon (`<= 3` code + optional `1` docs, reads `#seq`) |
| **2. Stabilize** | Lock zero-test modules via characterization tests; fix shared core/IPC | [03-boundaries-ratchet.md](./references/03-boundaries-ratchet.md) | Single-line Coordinator/Author |
| **3. Verify & Clean** | Dead-code 5-step evidence ladder; isolated Swarm debt cleanup | [02-deadcode-protocol.md](./references/02-deadcode-protocol.md), [05-swarm-runbook.md](./references/05-swarm-runbook.md) | Discoverer != Deleter != Lazy Verifier |
| **4. Gate & Merge** | Typecheck, test-integrity, ratchet checks, serialized merge queue | [06-gate.md](./references/06-gate.md), [04-security-supply.md](./references/04-security-supply.md) | Integrator + Verifier |

*(If a CLI tool is missing on Windows, read [install.md](./references/install.md).)*

## 3. Twelve Ironclad Rules

1. **Wave-Gated Launch + Lazy Verifier**: Never spawn area recon workers or `verifier` on Turn 1 alongside Wave 0 baseline.
2. **Board Log Hygiene**: Save long raw build/scan logs to `$env:TEMP\debt\...` and reference them by path; board posts carry conclusions plus their key evidence, with no line cap - never drop critical facts to save lines.
3. **Candidate != Conclusion**: `knip`, `vulture`, `deptry`, and `jscpd` emit candidates only; pass the evidence ladder first.
4. **Read-Only Before Any Write**: Capture baseline failures, flaky tests, coverage, and GitNexus graph before edits.
5. **No Unapproved Global Formatting**: Never auto-format upfront; if approved, isolate in its own commit ignored by `hotspot.py`.
6. **Never Touch Untested Blindly**: Zero-coverage modules require characterization/snapshot tests before refactoring.
7. **Ratchets Over Red Floods**: Freeze legacy lint/type/boundary violations with baselines so new code only gets cleaner.
8. **Shared-File Forbidden Zone**: Workers must never edit lockfiles, manifests, CI, migrations, or barrel/`__init__.py` exports.
9. **No Public/IPC Signature Edits in Stage 3**: Cross-file exported API / IPC changes belong exclusively in serial Stage 2.
10. **Never Weaken Tests**: Deleting test files, dropping assertions, or adding `skip`/`xfail`/`only` fails `gate.ps1`.
11. **Merge Queue, Not Big-Bang**: Merge one passing slice at a time; rebase remaining slices and re-run `gate.ps1`.
12. **Keep Raw Artifacts Outside Repo**: `debt-scan.ps1` writes raw outputs to `$env:TEMP\debt\...`.

## 4. Deterministic Scripts & Findings Schema

- **Scan**: `pwsh -NoProfile -File "<skill>/scripts/debt-scan.ps1" -Repo "<path>"` (add `-RunTypeChecks` for `tsc`/`clippy`)
- **Hotspots**: `python "<skill>/scripts/hotspot.py" --repo "<path>" --out-json ... --out-md ...`
- **Gate**: `pwsh -NoProfile -File "<skill>/scripts/gate.ps1" -Repo "<path>" -BaseRef <ref> ...`
- **Unified `findings.jsonl` schema**: `{"file","symbol","kind","score","tool","confidence","evidence"}`
