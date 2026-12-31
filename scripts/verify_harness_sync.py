# -*- coding: utf-8 -*-
"""Fast deterministic monorepo & self-evolving skill sync verifier for gemigravity-mcp-harness."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CANONICAL_SKILL_DIR = ROOT / "skills" / "gemigravity-dev"
HOME = Path(os.environ.get("USERPROFILE") or Path.home())
MIRROR_SKILL_DIRS = (
    HOME / ".gemini" / "config" / "skills" / "gemigravity-dev",
    HOME / ".agents" / "skills" / "gemigravity-dev",
)
MULTI_FILE_SKILL_MIRRORS: tuple[tuple[Path, Path], ...] = (
    (
        ROOT / "skills" / "self-debug-loop",
        HOME / ".gemini" / "config" / "skills" / "self-debug-loop",
    ),
    (
        ROOT / "skills" / "legacy-tech-debt",
        HOME / ".gemini" / "config" / "skills" / "legacy-tech-debt",
    ),
    (
        ROOT / "skills" / "session-handoff",
        HOME / ".gemini" / "config" / "skills" / "session-handoff",
    ),
)
EXTRA_SINGLE_SKILL_MIRRORS: tuple[tuple[Path, Path], ...] = (
    (
        ROOT / "skills" / "gemigravity-harness" / "SKILL.md",
        HOME / ".gemini" / "config" / "skills" / "gemigravity-harness" / "SKILL.md",
    ),
    (
        ROOT / "skills" / "unattended-code-hygiene" / "SKILL.md",
        HOME / ".gemini" / "config" / "skills" / "unattended-code-hygiene" / "SKILL.md",
    ),
    (
        ROOT / "supervisor" / "skills" / "web-supervisor" / "SKILL.md",
        HOME / ".gemini" / "config" / "skills" / "web-supervisor" / "SKILL.md",
    ),
    (
        ROOT / "supervisor" / "skills" / "web-orch" / "SKILL.md",
        HOME / ".gemini" / "config" / "skills" / "web-orch" / "SKILL.md",
    ),
    (
        ROOT / "supervisor" / "skills" / "gemini-web" / "web-supervisor-director" / "SKILL.md",
        HOME / ".gemini" / "config" / "skills" / "web-supervisor-director" / "SKILL.md",
    ),
)

EXPECTED_SKILL_FILES = (
    "SKILL.md",
    "CHANGELOG.md",
    "references/01-onboarding-and-codegraph.md",
    "references/02-coding-ssot-and-sync.md",
    "references/03-delivery-gates-and-release.md",
    "references/04-skill-self-evolution.md",
)

CHECKED_REPO_PATHS_PREFIXES = (
    "config/",
    "local-runtime/",
    "supervisor/",
    "packages/",
    "apps/",
    "src/",
    "docs/",
    "scripts/",
    "skills/",
)


def _iter_skill_files(skill_dir: Path) -> list[Path]:
    return sorted(
        p.relative_to(skill_dir)
        for p in skill_dir.rglob("*")
        if p.is_file() and "__pycache__" not in p.parts and p.suffix.lower() != ".pyc"
    )


def _render_single_skill_bytes(src: Path) -> bytes:
    sup_root = str((ROOT / "supervisor").resolve())
    txt = src.read_text(encoding="utf-8").replace("\r\n", "\n")
    txt = txt.replace("<REPO_ROOT>", sup_root).replace("<path-to-antigravity-web-supervisor>", sup_root)
    return txt.encode("utf-8")


def sync_mirrors() -> list[str]:
    synced: list[str] = []
    for target_root in MIRROR_SKILL_DIRS:
        for rel in EXPECTED_SKILL_FILES:
            src = CANONICAL_SKILL_DIR / rel
            if not src.exists():
                continue
            dst = target_root / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(src.read_bytes())
        synced.append(str(target_root))
    for src_dir, dst_dir in MULTI_FILE_SKILL_MIRRORS:
        if not src_dir.exists():
            continue
        for rel in _iter_skill_files(src_dir):
            src = src_dir / rel
            dst = dst_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(src.read_bytes())
        synced.append(str(dst_dir))
    for src_md, dst_md in EXTRA_SINGLE_SKILL_MIRRORS:
        if src_md.exists():
            dst_md.parent.mkdir(parents=True, exist_ok=True)
            dst_md.write_bytes(_render_single_skill_bytes(src_md))
            synced.append(str(dst_md.parent))
    return synced


def check_encoding_and_presence() -> list[str]:
    errors: list[str] = []
    must_exist = [ROOT / "AGENTS.md", ROOT / ".gitattributes", ROOT / "config" / "harness-policy.json"]
    for rel in EXPECTED_SKILL_FILES:
        must_exist.append(CANONICAL_SKILL_DIR / rel)
    for base_lf in (ROOT / "skills", ROOT / "supervisor" / "skills", ROOT / "scripts", ROOT / "config"):
        if base_lf.exists():
            must_exist.extend(p for p in base_lf.rglob("*") if p.is_file() and "__pycache__" not in p.parts)

    seen_lf: set[Path] = set()
    for p in must_exist:
        if p in seen_lf:
            continue
        seen_lf.add(p)
        if not p.exists():
            errors.append(f"Missing required file: {p.relative_to(ROOT).as_posix()}")
            continue
        raw = p.read_bytes()
        rel_str = p.relative_to(ROOT).as_posix()
        if raw.startswith(b"\xef\xbb\xbf"):
            errors.append(f"UTF-8 BOM forbidden: {rel_str}")
        if b"\r\n" in raw:
            errors.append(f"CRLF line endings forbidden (must be LF): {rel_str}")

    # Repo-wide zero UTF-8 BOM check across all active source/config/script directories
    skip_dirs = {"node_modules", "dist", ".git", ".runtime", ".codegraph", ".srclight", "__pycache__", ".pytest_cache"}
    text_exts = {".py", ".mjs", ".js", ".ts", ".tsx", ".json", ".ps1", ".md", ".css", ".html", ".gs"}
    for p in ROOT.rglob("*"):
        if not p.is_file() or any(part in skip_dirs for part in p.parts) or p.suffix.lower() not in text_exts:
            continue
        if p.read_bytes().startswith(b"\xef\xbb\xbf"):
            errors.append(f"UTF-8 BOM forbidden: {p.relative_to(ROOT).as_posix()}")

    # Ensure Git index itself contains zero i/crlf blobs
    eol_proc = subprocess.run(["git", "ls-files", "--eol"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8")
    if eol_proc.returncode == 0:
        for line in eol_proc.stdout.splitlines():
            if "i/crlf" in line:
                errors.append(f"Git index contains CRLF blob: {line.strip()}")
    return errors


def check_semver_and_changelog() -> list[str]:
    errors: list[str] = []
    skill_p = CANONICAL_SKILL_DIR / "SKILL.md"
    chg_p = CANONICAL_SKILL_DIR / "CHANGELOG.md"
    if not (skill_p.exists() and chg_p.exists()):
        return errors

    skill_txt = skill_p.read_text(encoding="utf-8")
    chg_txt = chg_p.read_text(encoding="utf-8")

    m_skill = re.search(r"\*\*Skill Version\*\*:\s*`v(\d+\.\d+\.\d+)`", skill_txt)
    if not m_skill:
        errors.append("SKILL.md missing `> **Skill Version**: `vX.Y.Z`` badge.")
    m_chg = re.search(r"^##\s+\[(\d+\.\d+\.\d+)\]\s+-\s+(\d{4}-\d{2}-\d{2})", chg_txt, re.M)
    if not m_chg:
        errors.append("CHANGELOG.md missing `## [X.Y.Z] - YYYY-MM-DD` release heading.")

    if m_skill and m_chg and m_skill.group(1) != m_chg.group(1):
        errors.append(
            f"Skill version mismatch: SKILL.md has v{m_skill.group(1)} while top CHANGELOG.md entry is [{m_chg.group(1)}]."
        )
    return errors


def check_skill_path_and_script_drift() -> list[str]:
    """Detect when repo evolution renames/deletes a path, port, or npm script documented in gemigravity-dev."""
    errors: list[str] = []
    root_pkg = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    lr_pkg_path = ROOT / "local-runtime" / "package.json"
    lr_pkg = json.loads(lr_pkg_path.read_text(encoding="utf-8")) if lr_pkg_path.exists() else {}
    known_npm_scripts = set(root_pkg.get("scripts", {}).keys()) | set(lr_pkg.get("scripts", {}).keys())

    pol = json.loads((ROOT / "config" / "harness-policy.json").read_text(encoding="utf-8"))
    known_ports = {str(v) for v in pol.get("ports", {}).values()}

    skill_md_txt = (CANONICAL_SKILL_DIR / "SKILL.md").read_text(encoding="utf-8")
    for port in known_ports:
        if f":{port}" not in skill_md_txt:
            errors.append(
                f"Port :{port} from config/harness-policy.json is not documented in SKILL.md (run Phase 4 skill self-update)."
            )

    for rel in EXPECTED_SKILL_FILES:
        fp = CANONICAL_SKILL_DIR / rel
        if not fp.exists():
            continue
        txt = fp.read_text(encoding="utf-8")

        # 1) Verify `npm run <script>` references exist in root or local-runtime package.json
        for m in re.finditer(r"npm\s+run\s+([a-zA-Z0-9:_-]+)", txt):
            scr = m.group(1)
            if scr not in known_npm_scripts:
                errors.append(f"{rel} references unknown npm script `npm run {scr}` (trigger Phase 4 self-update).")

        # 2) Verify backticked repo-relative concrete paths exist on disk
        for token in re.findall(r"`([^`\n]+)`", txt):
            cand = token.strip()
            if any(ch in cand for ch in ("*", "<", ">", " ", "{", "}", "|", "$", "..")):
                continue
            if cand.startswith("D:/Agent-Studio/gemigravity-mcp-harness/"):
                cand = cand[len("D:/Agent-Studio/gemigravity-mcp-harness/") :]
            if not cand.startswith(CHECKED_REPO_PATHS_PREFIXES):
                continue
            target = ROOT / cand.rstrip("/")
            if not target.exists():
                errors.append(
                    f"{rel} references non-existent repo path `{token}` -> Trigger Phase 4 skill self-update & bump version!"
                )
    return errors


def check_mirror_parity() -> list[str]:
    errors: list[str] = []
    for mirror in MIRROR_SKILL_DIRS:
        if not mirror.exists():
            errors.append(
                f"Host mirror missing: {mirror} (run `py -3.14 scripts/verify_harness_sync.py --sync-skills`)"
            )
            continue
        for rel in EXPECTED_SKILL_FILES:
            src = CANONICAL_SKILL_DIR / rel
            dst = mirror / rel
            if not dst.exists():
                errors.append(f"Missing mirrored file {dst} (run `--sync-skills`)")
            elif src.exists() and src.read_bytes() != dst.read_bytes():
                errors.append(f"Mirror drift in {dst} != canonical {src.relative_to(ROOT)} (run `--sync-skills`)")
    for src_dir, dst_dir in MULTI_FILE_SKILL_MIRRORS:
        if not src_dir.exists():
            continue
        if not dst_dir.exists():
            errors.append(
                f"Host mirror missing: {dst_dir} (run `py -3.14 scripts/verify_harness_sync.py --sync-skills`)"
            )
            continue
        for rel in _iter_skill_files(src_dir):
            src = src_dir / rel
            dst = dst_dir / rel
            if not dst.exists():
                errors.append(f"Missing mirrored file {dst} (run `--sync-skills`)")
            elif src.read_bytes() != dst.read_bytes():
                errors.append(f"Mirror drift in {dst} != canonical {src.relative_to(ROOT)} (run `--sync-skills`)")
    for src_md, dst_md in EXTRA_SINGLE_SKILL_MIRRORS:
        if not src_md.exists():
            continue
        if not dst_md.exists():
            errors.append(f"Missing mirrored skill {dst_md} (run `--sync-skills`)")
        elif _render_single_skill_bytes(src_md) != dst_md.read_bytes():
            errors.append(f"Mirror drift in {dst_md} != canonical {src_md.relative_to(ROOT)} (run `--sync-skills`)")
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify gemigravity-mcp-harness & gemigravity-dev skill sync.")
    parser.add_argument("--sync-skills", action="store_true", help="Mirror canonical skills/gemigravity-dev to local host skill dirs first.")
    args = parser.parse_args()

    if args.sync_skills:
        synced = sync_mirrors()
        print(f"[SYNC] Mirrored gemigravity-dev to: {', '.join(synced)}")

    errs: list[str] = []
    errs.extend(check_encoding_and_presence())
    errs.extend(check_semver_and_changelog())
    errs.extend(check_skill_path_and_script_drift())
    errs.extend(check_mirror_parity())

    if errs:
        print(f"[FAIL] verify_harness_sync found {len(errs)} issue(s):")
        for e in errs:
            print(f"  - {e}")
        return 1

    print("[PASS] gemigravity-mcp-harness SSOT ports, skill path/script references, SemVer changelog, mirrors, and UTF-8/LF hygiene all green.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
