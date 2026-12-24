#!/usr/bin/env python3
"""Combine lizard per-function CCN/NLOC with git commit churn to rank legacy tech-debt hotspots."""

from __future__ import annotations

import argparse
import csv
import io
import json
import math
import shutil
import subprocess
from collections import defaultdict
from pathlib import Path


DEFAULT_EXCLUDES = [
    "*/node_modules/*",
    "*/.git/*",
    "*/.venv/*",
    "*/venv/*",
    "*/dist/*",
    "*/build/*",
    "*/target/*",
    "*/.next/*",
    "*/vendor/*",
    "*/.gitnexus/*",
    "*/.beads/*",
]


def norm_rel(path_str: str, repo_root: Path) -> str:
    p = Path(path_str)
    try:
        rel = p.resolve().relative_to(repo_root.resolve())
        return rel.as_posix()
    except Exception:
        return path_str.replace("\\", "/").lstrip("./")


def load_ignore_revs(ignore_file: str | None) -> set[str]:
    if not ignore_file:
        return set()
    p = Path(ignore_file)
    if not p.is_file():
        return set()
    revs: set[str] = set()
    for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
        token = line.split("#", 1)[0].strip()
        if token:
            revs.add(token.lower())
    return revs


def collect_git_churn(
    repo_root: Path, since: str, ignore_revs: set[str], max_commit_files: int
) -> tuple[dict[str, tuple[int, int]], int]:
    """Return ({rel_path: (commit_count, churn_lines)}, skipped_bulk_commits)."""
    if not (repo_root / ".git").exists():
        return {}, 0
    cmd = [
        "git",
        "-C",
        str(repo_root),
        "log",
        f"--since={since}",
        "--numstat",
        "--format=COMMIT:%H",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0:
        return {}, 0

    file_commits: dict[str, int] = defaultdict(int)
    file_churn: dict[str, int] = defaultdict(int)
    skipped_bulk = 0

    current_sha = ""
    current_files: list[tuple[str, int]] = []

    def flush_commit() -> None:
        nonlocal skipped_bulk
        if not current_sha or not current_files:
            return
        if any(current_sha.startswith(ig) or ig.startswith(current_sha) for ig in ignore_revs):
            return
        if len(current_files) > max_commit_files:
            skipped_bulk += 1
            return
        seen: set[str] = set()
        for fpath, lines in current_files:
            file_churn[fpath] += lines
            if fpath not in seen:
                file_commits[fpath] += 1
                seen.add(fpath)

    for raw in res.stdout.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("COMMIT:"):
            flush_commit()
            current_sha = line[7:].strip().lower()
            current_files = []
            continue
        parts = raw.split("\t")
        if len(parts) == 3:
            add_s, del_s, fpath = parts
            added = int(add_s) if add_s.isdigit() else 0
            deleted = int(del_s) if del_s.isdigit() else 0
            current_files.append((fpath.replace("\\", "/"), added + deleted))

    flush_commit()
    return {f: (file_commits[f], file_churn[f]) for f in file_commits}, skipped_bulk


def run_lizard(repo_root: Path) -> list[dict]:
    lizard_bin = shutil.which("lizard")
    if not lizard_bin:
        raise RuntimeError("lizard executable not found on PATH")
    cmd = [lizard_bin, "--csv"]
    for pat in DEFAULT_EXCLUDES:
        cmd.extend(["-x", pat])
    cmd.append(str(repo_root))
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if not res.stdout.strip():
        return []

    rows: list[dict] = []
    reader = csv.reader(io.StringIO(res.stdout))
    for cols in reader:
        if len(cols) < 11:
            continue
        try:
            nloc = int(cols[0])
            ccn = int(cols[1])
            tokens = int(cols[2])
            params = int(cols[3])
            length = int(cols[4])
            start_line = int(cols[9])
            end_line = int(cols[10])
        except ValueError:
            continue
        rel_file = norm_rel(cols[6], repo_root)
        rows.append(
            {
                "file": rel_file,
                "function": cols[7],
                "start_line": start_line,
                "end_line": end_line,
                "nloc": nloc,
                "length": length,
                "ccn": ccn,
                "params": params,
                "tokens": tokens,
            }
        )
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="Rank legacy code hotspots via lizard CCN x git churn.")
    parser.add_argument("--repo", default=".", help="Target repository path")
    parser.add_argument("--since", default="12 months", help="Git log lookback window")
    parser.add_argument("--top", type=int, default=25, help="Max hotspots to emit")
    parser.add_argument("--ccn", type=int, default=15, help="CCN warning threshold")
    parser.add_argument("--nloc", type=int, default=80, help="NLOC warning threshold")
    parser.add_argument("--args", type=int, default=5, help="Parameter count warning threshold")
    parser.add_argument("--ignore-revs", default=None, help="File of commit SHAs to ignore")
    parser.add_argument("--max-commit-files", type=int, default=200, help="Skip bulk commits touching > N files")
    parser.add_argument("--out-json", default=None, help="Output JSON path")
    parser.add_argument("--out-md", default=None, help="Output Markdown path")
    args = parser.parse_args()

    repo_root = Path(args.repo).resolve()
    ignore_revs = load_ignore_revs(args.ignore_revs)
    churn_map, skipped_bulk = collect_git_churn(repo_root, args.since, ignore_revs, args.max_commit_files)
    functions = run_lizard(repo_root)

    enriched: list[dict] = []
    over_threshold_count = 0
    for fn in functions:
        commits, churn_lines = churn_map.get(fn["file"], (0, 0))
        over = fn["ccn"] > args.ccn or fn["nloc"] > args.nloc or fn["params"] > args.args
        if over:
            over_threshold_count += 1
        score = round(fn["ccn"] * (1.0 + math.log1p(commits)) * (1.0 + 0.25 * math.log1p(churn_lines)), 2)
        enriched.append(
            {
                **fn,
                "commits": commits,
                "churn_lines": churn_lines,
                "over_threshold": over,
                "score": score,
            }
        )

    flagged = [x for x in enriched if x["over_threshold"]]
    pool = flagged if flagged else enriched
    pool.sort(key=lambda x: (-x["score"], -x["ccn"], -x["nloc"]))
    top_items = pool[: args.top]

    payload = {
        "repo": str(repo_root),
        "since": args.since,
        "thresholds": {"ccn": args.ccn, "nloc": args.nloc, "args": args.args},
        "total_functions": len(enriched),
        "over_threshold_count": over_threshold_count,
        "skipped_bulk_commits": skipped_bulk,
        "hotspots": top_items,
    }

    if args.out_json:
        out_j = Path(args.out_json)
        out_j.parent.mkdir(parents=True, exist_ok=True)
        out_j.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    md_lines = [
        f"# Tech-Debt Hotspots ({repo_root.name})",
        f"- Functions scanned: {len(enriched)} | Over-threshold: {over_threshold_count} | Skipped bulk commits (>{args.max_commit_files} files): {skipped_bulk}",
        "",
        "| Score | CCN | NLOC | Args | Commits | Churn | File | Function |",
        "|---:|---:|---:|---:|---:|---:|---|---|",
    ]
    for item in top_items:
        loc = f"{item['file']}:{item['start_line']}-{item['end_line']}"
        md_lines.append(
            f"| {item['score']} | {item['ccn']} | {item['nloc']} | {item['params']} | {item['commits']} | {item['churn_lines']} | `{loc}` | `{item['function']}` |"
        )
    md_text = "\n".join(md_lines) + "\n"

    if args.out_md:
        out_m = Path(args.out_md)
        out_m.parent.mkdir(parents=True, exist_ok=True)
        out_m.write_text(md_text, encoding="utf-8")

    print(
        f"hotspot.py: scanned={len(enriched)} over_threshold={over_threshold_count} "
        f"skipped_bulk={skipped_bulk} emitted={len(top_items)}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
