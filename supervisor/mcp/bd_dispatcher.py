# -*- coding: utf-8 -*-
"""Zero-token deterministic Beads (bd) Auto-Dispatcher for multi-pool coding workflows.

Design invariants (post two-round red-team audit):
  1. Single-writer Beads: Worker/Judge agents NEVER run `bd`; only this main-repo loop invokes
     `bd --no-daemon` with `BEADS_USE_DAEMON=0`.
  2. External fixed worktree slots (e.g. D:\\Agent-Studio\\_slots\\dhs-slot-1 / slot-2) bound to
     isolated 6-tool supergateway endpoints (:17881 / :17882), preventing cross-worktree corruption.
  3. Hard quota guardrails: Antigravity self-use pool and $40 credits pool are NEVER dispatched;
     shared monthly CLI pool (pi/opencode) is skipped when remaining <= 15%; SOLO_ULTRA_MODE
     protects Gemini Web Ultra 5h quota (60% defers heavy new-module tasks, 75% stops intake,
     low-risk small diffs skip redundant LLM judge).
  4. 3-second deterministic failover triage: on 429/quota failover, decide `reset_clean` vs
     `wip_snapshot` from local typecheck/tamper/diff stats.
  5. Deterministic 4-layer gate (semantic non-empty diff, anti-tamper, gate command) followed by
     clean-session Maker != Judge review (max 2 rejection rounds circuit breaker).
"""

from __future__ import annotations

import argparse
import dataclasses
import datetime
import json
import os
import re
import shlex
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Callable, Literal

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import harness_policy  # noqa: E402
from transport import quota_policy  # noqa: E402

_POLICY = harness_policy.load_harness_policy()
_ROT_CFG = _POLICY["sessionRotation"]
_PRICE_CFG = _POLICY["pricingAndCache"]

LOCKED_POOLS = frozenset({"antigravity", "pool1-agy", "pool3-credits", "credits"})
PROTECTED_APP_MARKERS: tuple[str, ...] = harness_policy.get_protected_app_markers()
UNHEALTHY_WORKER_STATES = frozenset({"quota_exhausted", "offline_or_crashed", "error", "circuit_breaker"})

# Three-tier SSOT session rotation & mid-task / hard ceiling thresholds (config/harness-policy.json)
PRE_DISPATCH_ROTATE_TOKENS = int(_ROT_CFG["contextTokens"]["preDispatch"])
GEMINI_CARBON_ROTATE_TOKENS = int(_ROT_CFG["contextTokens"]["geminiCarbonRotate"])
PRE_DISPATCH_ROTATE_DOM_NODES = int(_ROT_CFG["domNodes"]["preDispatch"])
PRE_DISPATCH_ROTATE_TURNS = int(_ROT_CFG["turns"]["preDispatch"])
PRE_DISPATCH_ROTATE_HEAP_MB = float(_ROT_CFG["jsHeapMb"]["preDispatch"])
MID_TASK_CEILING_TOKENS = int(_ROT_CFG["contextTokens"]["midTaskSoft"])
MID_TASK_CEILING_DOM_NODES = int(_ROT_CFG["domNodes"]["midTaskSoft"])
MID_TASK_CEILING_HEAP_MB = float(_ROT_CFG["jsHeapMb"]["midTaskSoft"])
HARD_ROTATE_TOKENS = int(_ROT_CFG["contextTokens"]["hardRotate"])
HARD_ROTATE_DOM_NODES = int(_ROT_CFG["domNodes"]["hardRotate"])
HARD_ROTATE_HEAP_MB = float(_ROT_CFG["jsHeapMb"]["hardRotate"])
IDLE_RECLAIM_SECONDS = float(_ROT_CFG["idleReclaimSeconds"])
HOT_REUSE_HYSTERESIS_MULTIPLIER = float(_ROT_CFG["hotReuseHysteresisMultiplier"])
HOT_CACHE_TTL_SECONDS = float(_PRICE_CFG["hotCacheTtlSeconds"])

_FORBIDDEN_NEW_APP_RE = re.compile(
    r"(?:^new_app$|^create_app$|/apps/(?:create|new)(?:[/?#]|$)|[?&]create(?:_app|NewApp)=true)",
    re.IGNORECASE,
)


def assert_no_new_app_navigation(action_or_url: str) -> None:
    """I-17 hard guardrail: forbid automated Build new-app creation (10 apps/day hard quota)."""
    raw = str(action_or_url or "").strip()
    if not raw:
        return
    if _FORBIDDEN_NEW_APP_RE.search(raw) or raw.rstrip("/").lower() == "https://aistudio.google.com/apps":
        raise ValueError(
            f"Blocked by I-17 new-app guardrail: automated Build new-app navigation/action is forbidden ({raw!r})."
        )
TEST_FILE_PATH_RE = re.compile(
    r"(^|/)(?:tests?/|__tests__/|test_[^/]+\.py|[^/]+_test\.py|[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$)",
    re.IGNORECASE,
)
GATE_SCRIPT_PATH_RE = re.compile(
    r"(^|/)(?:scripts/self-gate\.mjs|\.harness/gate[^/]*)$",
    re.IGNORECASE,
)
NON_SEMANTIC_PATH_RE = re.compile(
    r"(^|/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|\.beads/.*|\.harness/.*|.*\.log)$",
    re.IGNORECASE,
)
SENSITIVE_PATH_RE = re.compile(
    r"(quota|auth|oauth|security|policy|cordis\.patch|self-gate|AGENTS\.md)",
    re.IGNORECASE,
)
TAMPER_ADDED_LINE_RE = re.compile(
    r"^\+(?!\+\+).*(\.(?:skip|only)\s*\(|@pytest\.mark\.skip\b|unittest\.skip\b)",
    re.MULTILINE,
)
JUDGE_VERDICT_RE = re.compile(
    r"\[\[JUDGE_VERDICT\s*:\s*(PASS|REJECT)(?:\s*\|\s*([^\]]*))?\]\]",
    re.IGNORECASE,
)

TASK_ROUTING_ORDER: dict[str, tuple[str, ...]] = {
    "new-module": ("aistudio_build", "gemini_web", "cli_pi"),
    "local-debug": ("gemini_web", "cli_pi", "aistudio_build"),
    "heavy-cli": ("cli_pi", "gemini_web", "aistudio_build"),
    "judge-review": ("gemini_web", "aistudio_build", "cli_pi"),
}


@dataclasses.dataclass(frozen=True)
class SlotSpec:
    slot_id: str
    path: Path
    mcp_url: str


@dataclasses.dataclass(frozen=True)
class PoolSnapshot:
    build_available: bool = False
    build_exhausted_today: bool = False
    build_tab_id: int | None = None
    gemini_available: bool = False
    gemini_tab_id: int | None = None
    gemini_5h_pct: float = 0.0
    gemini_weekly_pct: float = 0.0
    cli_pi_available: bool = False
    cli_monthly_remaining_pct: float = 0.0
    gemini_quota_captured_at: float | str | None = None
    gemini_5h_sum_input_tokens: int = 0
    gemini_5h_managed_turns: int = 0
    gemini_usage_tab_id: int | None = None
    raw_gemini_quota_state: dict[str, Any] | None = None
    idle_managed_build_tab_ids: tuple[int, ...] = ()


@dataclasses.dataclass(frozen=True)
class RouteDecision:
    action: str  # "dispatch" | "defer_until_build_reset" | "pause_quota" | "no_healthy_pool"
    pool: str | None
    solo_ultra_mode: bool
    reason: str


@dataclasses.dataclass(frozen=True)
class GateResult:
    passed: bool
    exit_code: int
    semantic_files: list[str]
    net_changed_lines: int
    touches_sensitive: bool
    tamper_violations: list[str]
    summary: str


@dataclasses.dataclass(frozen=True)
class FailoverDecision:
    strategy: str  # "reset_clean" | "wip_snapshot"
    reason: str
    snapshot_stat: str = ""


def _run_cmd(
    args: list[str],
    *,
    cwd: Path,
    timeout_sec: int = 120,
    extra_env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env["BEADS_USE_DAEMON"] = "0"
    if extra_env:
        env.update(extra_env)
    return subprocess.run(
        args,
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout_sec,
    )


# --- 1. Single-writer Beads (`bd --sandbox`) + zero-dependency `.harness/tasks.json` DAG fallback ---


def _local_tasks_file(repo_root: Path) -> Path:
    return repo_root / ".harness" / "tasks.json"


def _load_local_tasks(path: Path) -> list[dict[str, Any]]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(raw, list):
        return [x for x in raw if isinstance(x, dict)]
    if isinstance(raw, dict) and isinstance(raw.get("tasks"), list):
        return [x for x in raw["tasks"] if isinstance(x, dict)]
    return []


def bd_ready(repo_root: Path, runner: Callable[..., Any] = _run_cmd) -> list[dict[str, Any]]:
    local_file = _local_tasks_file(repo_root)
    if local_file.is_file():
        items = _load_local_tasks(local_file)
        closed_ids = {str(x.get("id")) for x in items if str(x.get("status") or "open").lower() == "closed"}
        ready: list[dict[str, Any]] = []
        for item in items:
            if str(item.get("status") or "open").lower() != "open":
                continue
            deps = [str(d) for d in (item.get("depends_on") or []) if str(d).strip()]
            if all(d in closed_ids for d in deps):
                ready.append(item)
        return ready

    cp = runner(["bd", "--sandbox", "ready", "--json"], cwd=repo_root, timeout_sec=30)
    if cp.returncode != 0:
        raise RuntimeError(f"bd ready failed (rc={cp.returncode}): {(cp.stderr or cp.stdout).strip()[:240]}")
    raw = (cp.stdout or "").strip()
    if not raw:
        return []
    parsed = json.loads(raw)
    if isinstance(parsed, list):
        return [x for x in parsed if isinstance(x, dict)]
    if isinstance(parsed, dict) and isinstance(parsed.get("issues"), list):
        return [x for x in parsed["issues"] if isinstance(x, dict)]
    return []


def bd_close(repo_root: Path, task_id: str, reason: str, runner: Callable[..., Any] = _run_cmd) -> None:
    local_file = _local_tasks_file(repo_root)
    if local_file.is_file():
        items = _load_local_tasks(local_file)
        matched = False
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
        for item in items:
            if str(item.get("id")) == str(task_id):
                item["status"] = "closed"
                item["closed_reason"] = reason[:300]
                item["closed_at"] = now_iso
                matched = True
        if not matched:
            raise RuntimeError(f"Local task {task_id} not found in {local_file}")
        tmp = local_file.with_suffix(".json.tmp")
        tmp.write_text(json.dumps({"tasks": items}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.replace(local_file)
        return

    cp = runner(
        ["bd", "--sandbox", "close", task_id, "--reason", reason[:300]],
        cwd=repo_root,
        timeout_sec=30,
    )
    if cp.returncode != 0:
        raise RuntimeError(f"bd close {task_id} failed: {(cp.stderr or cp.stdout).strip()[:240]}")


def infer_task_type(task: dict[str, Any]) -> str:
    labels = [str(x).lower() for x in (task.get("labels") or task.get("tags") or [])]
    text = f"{task.get('title') or ''} {task.get('description') or ''}".lower()
    for candidate in (
        "new-module",
        "local-debug",
        "heavy-cli",
        "judge-review",
        "architect-spec",
        "docs-adr",
        "test-fix",
        "repo-map",
        "quick-triage",
        "code",
    ):
        if candidate in labels or f"type:{candidate}" in labels:
            return candidate
    if any(k in text for k in ("audit", "review", "盲审", "审查")):
        return "judge-review"
    if any(k in text for k in ("from scratch", "new module", "scaffold", "新建", "脚手架", "0->80")):
        return "new-module"
    if any(k in text for k in ("refactor", "migrate", "批量重构", "cli")):
        return "heavy-cli"
    return "local-debug"


# --- 2. Quota-aware deterministic router + SOLO_ULTRA_MODE ---


def is_solo_ultra_mode(snap: PoolSnapshot) -> bool:
    build_ok = snap.build_available and not snap.build_exhausted_today
    cli_ok = snap.cli_pi_available and snap.cli_monthly_remaining_pct > 15.0
    return (not build_ok) and (not cli_ok) and snap.gemini_available


def trigger_silent_usage_refresh(
    usage_tab_id: int | None = None,
    *,
    http_json_fn: Callable[..., dict[str, Any]] | None = None,
    rpc_fn: Callable[..., dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Silently refresh an existing background /usage tab via bridge:17755 without touching foreground user tabs."""
    try:
        if http_json_fn is None or rpc_fn is None:
            import supervisor_mcp as sup

            http_cb = http_json_fn or sup._http_json
            rpc_cb = rpc_fn or sup._rpc
        else:
            http_cb = http_json_fn
            rpc_cb = rpc_fn

        if usage_tab_id is not None and int(usage_tab_id) > 0:
            res = rpc_cb("reload_worker", tab_id=int(usage_tab_id), payload={"silent": True}, timeout_sec=8.0)
            return {"ok": bool(res.get("ok")), "tabId": int(usage_tab_id), "via": "reload_existing_usage_tab"}

        res = http_cb("POST", "/supervisor/refresh_usage", {"silent": True}, timeout=4.0)
        return res if isinstance(res, dict) else {"ok": False, "error": "invalid_refresh_response"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def select_85_15_route_detail(
    task_type: str,
    snap: PoolSnapshot,
    *,
    mode: Literal["batch", "interactive"] | str = "batch",
    exclude_pools: set[str] | None = None,
    now_utc: datetime.datetime | None = None,
    hydrogen_downgrade_streak: int = 0,
    raw_quota_state: dict[str, Any] | None = None,
    recent_5h_ledger_stats: dict[str, Any] | None = None,
    usage_refresh_fn: Callable[[], Any] | None = None,
) -> quota_policy.Route8515Decision:
    """Build-First 85/15 (batch) & 70/30 (interactive) dynamic quota router with 00:10 PT drain sprint."""
    eff_now_ts = now_utc.timestamp() if now_utc is not None else time.time()
    has_live_quota_ctx = (
        raw_quota_state is not None
        or recent_5h_ledger_stats is not None
        or snap.raw_gemini_quota_state is not None
        or snap.gemini_quota_captured_at is not None
        or snap.gemini_5h_sum_input_tokens > 0
        or snap.gemini_5h_managed_turns > 0
        or snap.gemini_usage_tab_id is not None
    )
    q_input: dict[str, Any] = dict(raw_quota_state or snap.raw_gemini_quota_state or {})
    if "fiveHourPct" not in q_input:
        q_input["fiveHourPct"] = snap.gemini_5h_pct
    if "capturedAt" not in q_input and snap.gemini_quota_captured_at is not None:
        q_input["capturedAt"] = snap.gemini_quota_captured_at
    elif "capturedAt" not in q_input and not has_live_quota_ctx:
        q_input["capturedAt"] = eff_now_ts

    l_input: dict[str, Any] = dict(recent_5h_ledger_stats or {})
    l_input.setdefault("gemini_sum_input_tokens", int(snap.gemini_5h_sum_input_tokens or 0))
    l_input.setdefault("gemini_managed_turns", int(snap.gemini_5h_managed_turns or 0))

    eff_q = quota_policy.evaluate_effective_gemini_quota(q_input, l_input, now_ts=eff_now_ts)
    if eff_q.require_usage_refresh and (usage_refresh_fn is not None or has_live_quota_ctx):
        try:
            if usage_refresh_fn is not None:
                usage_refresh_fn()
            elif snap.raw_gemini_quota_state is not None or snap.gemini_usage_tab_id is not None:
                trigger_silent_usage_refresh(snap.gemini_usage_tab_id)
        except Exception:
            pass

    eff_5h_pct = eff_q.effective_five_hour_pct
    eff_excluded = set(exclude_pools or set())
    if eff_q.throttle_gemini_pool and str(mode).strip().lower() != "interactive":
        eff_5h_pct = max(eff_5h_pct, 85.0)
        if snap.build_available and not snap.build_exhausted_today:
            eff_excluded.add("gemini_web")

    dec = quota_policy.select_85_15_route(
        task_type,
        build_available=snap.build_available,
        build_exhausted_today=snap.build_exhausted_today,
        gemini_available=snap.gemini_available,
        gemini_5h_pct=eff_5h_pct,
        gemini_weekly_pct=snap.gemini_weekly_pct,
        cli_pi_available=snap.cli_pi_available,
        cli_monthly_remaining_pct=snap.cli_monthly_remaining_pct,
        mode=mode,
        exclude_pools=eff_excluded,
        hydrogen_downgrade_streak=hydrogen_downgrade_streak,
        now_utc=now_utc,
    )
    if eff_q.throttle_gemini_pool and "gemini_5h_pessimistic_circuit_open" not in dec.reason:
        dec = dataclasses.replace(
            dec,
            reason=f"{dec.reason} [gemini_5h_pessimistic_circuit_open: {eff_q.reason}]",
        )
    return dec


def select_85_15_execution_pool(
    task_type: str,
    snap: PoolSnapshot,
    *,
    mode: Literal["batch", "interactive"] | str = "batch",
    exclude_pools: set[str] | None = None,
    now_utc: datetime.datetime | None = None,
    hydrogen_downgrade_streak: int = 0,
) -> RouteDecision:
    r = select_85_15_route_detail(
        task_type,
        snap,
        mode=mode,
        exclude_pools=exclude_pools,
        now_utc=now_utc,
        hydrogen_downgrade_streak=hydrogen_downgrade_streak,
    )
    return RouteDecision(action=r.action, pool=r.pool, solo_ultra_mode=r.solo_ultra_mode, reason=r.reason)


def select_execution_pool(
    task_type: str,
    snap: PoolSnapshot,
    *,
    exclude_pools: set[str] | None = None,
    router_mode: Literal["batch", "interactive"] | str | None = None,
    now_utc: datetime.datetime | None = None,
    hydrogen_downgrade_streak: int = 0,
) -> RouteDecision:
    if router_mode in ("batch", "interactive"):
        return select_85_15_execution_pool(
            task_type,
            snap,
            mode=router_mode,
            exclude_pools=exclude_pools,
            now_utc=now_utc,
            hydrogen_downgrade_streak=hydrogen_downgrade_streak,
        )
    excluded = set(exclude_pools or set()) | set(LOCKED_POOLS)
    solo = is_solo_ultra_mode(snap)

    if solo:
        if snap.gemini_5h_pct >= 75.0 or snap.gemini_weekly_pct >= 90.0:
            return RouteDecision(
                action="pause_quota",
                pool=None,
                solo_ultra_mode=True,
                reason=f"SOLO_ULTRA_MODE brake: 5h={snap.gemini_5h_pct:.0f}% (>=75%) or weekly={snap.gemini_weekly_pct:.0f}%.",
            )
        if task_type == "new-module" and snap.gemini_5h_pct >= 60.0:
            return RouteDecision(
                action="defer_until_build_reset",
                pool=None,
                solo_ultra_mode=True,
                reason=f"SOLO_ULTRA_MODE defers heavy new-module at 5h={snap.gemini_5h_pct:.0f}% (>=60%) until 16:10 CST Build reset.",
            )

    def _pool_healthy(pool: str) -> bool:
        if pool in excluded:
            return False
        if pool == "aistudio_build":
            return snap.build_available and not snap.build_exhausted_today
        if pool == "gemini_web":
            cap = 75.0 if solo else 80.0
            return snap.gemini_available and snap.gemini_5h_pct < cap and snap.gemini_weekly_pct < 90.0
        if pool == "cli_pi":
            return snap.cli_pi_available and snap.cli_monthly_remaining_pct > 15.0
        return False

    order = TASK_ROUTING_ORDER.get(task_type, TASK_ROUTING_ORDER["local-debug"])
    for pool in order:
        if _pool_healthy(pool):
            return RouteDecision(
                action="dispatch",
                pool=pool,
                solo_ultra_mode=solo,
                reason=f"Selected {pool} for {task_type} (solo_ultra={solo}).",
            )
    return RouteDecision(
        action="no_healthy_pool",
        pool=None,
        solo_ultra_mode=solo,
        reason=f"No healthy non-locked pool for {task_type} (excluded={sorted(exclude_pools or set())}).",
    )


def can_skip_llm_judge(gate: GateResult, *, solo_ultra_mode: bool) -> bool:
    """In SOLO_ULTRA_MODE, low-risk small verified diffs bypass redundant LLM judge to save 40% quota."""
    if not solo_ultra_mode or not gate.passed:
        return False
    return (
        len(gate.semantic_files) <= 2
        and gate.net_changed_lines < 80
        and not gate.touches_sensitive
        and not gate.tamper_violations
    )


# --- 3. 3-second deterministic failover triage ---


def evaluate_failover_state(
    *,
    tamper_violations: list[str],
    out_of_scope_files: list[str],
    semantic_changed_lines: int,
    typecheck_error_count: int,
    failed_test_count: int,
    diff_stat: str = "",
) -> FailoverDecision:
    """Decide in 0 LLM tokens whether to reset dirty slot or snapshot WIP for failover takeover."""
    if tamper_violations:
        return FailoverDecision("reset_clean", f"Tamper detected: {tamper_violations[0]}")
    if out_of_scope_files:
        return FailoverDecision("reset_clean", f"Out-of-scope edits: {', '.join(out_of_scope_files[:3])}")
    if semantic_changed_lines < 40:
        return FailoverDecision("reset_clean", f"Too small partial diff ({semantic_changed_lines} lines < 40)")
    if typecheck_error_count > 5:
        return FailoverDecision("reset_clean", f"Broken syntax/types ({typecheck_error_count} errors > 5)")
    if typecheck_error_count == 0 and (failed_test_count <= 3 or semantic_changed_lines >= 80):
        return FailoverDecision(
            "wip_snapshot",
            f"Compilable partial work ({semantic_changed_lines} lines, {failed_test_count} test failures); commit WIP snapshot for failover pool.",
            snapshot_stat=diff_stat[:1400],
        )
    return FailoverDecision(
        "reset_clean",
        f"Uncompilable partial work (typecheck_errors={typecheck_error_count}, failed_tests={failed_test_count})",
    )


# --- 4. Deterministic 4-layer gate & slot git operations ---


def parse_shortstat_net_lines(shortstat: str) -> int:
    ins = re.search(r"(\d+)\s+insertion", shortstat)
    dels = re.search(r"(\d+)\s+deletion", shortstat)
    return (int(ins.group(1)) if ins else 0) + (int(dels.group(1)) if dels else 0)


def _is_protected_url(url: str) -> bool:
    low = str(url or "").lower()
    extra = [
        m.strip().lower()
        for m in str(os.environ.get("DHS_PROTECTED_URL_MARKERS") or "").split(",")
        if m.strip()
    ]
    return any(marker in low for marker in (*PROTECTED_APP_MARKERS, *extra))


def _scan_untracked_semantic_files(slot_dir: Path, untracked_files: list[str]) -> tuple[int, list[str], str]:
    """Count lines, scan for test-tampering, and build synthetic unified diff for untracked semantic files."""
    added_lines = 0
    violations: list[str] = []
    diff_chunks: list[str] = []
    for rel in untracked_files:
        if NON_SEMANTIC_PATH_RE.search(rel):
            continue
        fp = slot_dir / rel
        if not fp.is_file():
            continue
        try:
            text = fp.read_text(encoding="utf-8", errors="replace")
        except Exception:
            continue
        lines = text.splitlines()
        added_lines += len(lines)
        prefixed = "\n".join(f"+{ln}" for ln in lines)
        for m in TAMPER_ADDED_LINE_RE.finditer(prefixed):
            violations.append(f"Forbidden test skip/only added in new file {rel}: {m.group(0).strip()[:100]}")
        chunk = [
            f"diff --git a/{rel} b/{rel}",
            "new file mode 100644",
            "--- /dev/null",
            f"+++ b/{rel}",
            f"@@ -0,0 +1,{len(lines)} @@",
        ]
        chunk.extend(f"+{ln}" for ln in lines[:400])
        if len(lines) > 400:
            chunk.append(f"+... ({len(lines) - 400} more lines truncated)")
        diff_chunks.append("\n".join(chunk))
    return added_lines, violations, "\n".join(diff_chunks)


def build_full_semantic_diff(slot_dir: Path, *, base_ref: str = "HEAD", runner: Callable[..., Any] = _run_cmd) -> str:
    """Combine tracked `git diff` with synthetic unified diff chunks for untracked semantic files."""
    tracked = runner(["git", "diff", base_ref], cwd=slot_dir, timeout_sec=20).stdout or ""
    untracked_cp = runner(["git", "ls-files", "--others", "--exclude-standard"], cwd=slot_dir, timeout_sec=20)
    untracked = [
        line.strip().replace("\\", "/")
        for line in (untracked_cp.stdout or "").splitlines()
        if line.strip()
    ]
    _, _, untracked_diff = _scan_untracked_semantic_files(slot_dir, untracked)
    if tracked and untracked_diff:
        return tracked.rstrip() + "\n" + untracked_diff
    return tracked or untracked_diff


def run_deterministic_gate(
    slot_dir: Path,
    *,
    gate_cmd: list[str],
    base_ref: str = "HEAD",
    runner: Callable[..., Any] = _run_cmd,
) -> GateResult:
    name_cp = runner(["git", "diff", "--name-only", base_ref], cwd=slot_dir, timeout_sec=20)
    untracked_cp = runner(["git", "ls-files", "--others", "--exclude-standard"], cwd=slot_dir, timeout_sec=20)
    untracked_list = sorted(
        {
            line.strip().replace("\\", "/")
            for line in (untracked_cp.stdout or "").splitlines()
            if line.strip()
        }
    )
    all_files = sorted(
        {
            line.strip().replace("\\", "/")
            for line in (name_cp.stdout or "").splitlines()
            if line.strip()
        }
        | set(untracked_list)
    )
    semantic_files = [f for f in all_files if not NON_SEMANTIC_PATH_RE.search(f)]
    touches_sensitive = any(SENSITIVE_PATH_RE.search(f) for f in semantic_files)

    stat_cp = runner(["git", "diff", "--shortstat", base_ref], cwd=slot_dir, timeout_sec=20)
    net_lines = parse_shortstat_net_lines(stat_cp.stdout or "")

    diff_cp = runner(["git", "diff", "-U0", base_ref], cwd=slot_dir, timeout_sec=20)
    violations: list[str] = []
    for m in TAMPER_ADDED_LINE_RE.finditer(diff_cp.stdout or ""):
        violations.append(f"Forbidden test skip/only added: {m.group(0).strip()[:100]}")

    status_cp = runner(["git", "diff", "--name-status", base_ref], cwd=slot_dir, timeout_sec=20)
    for raw_st in (status_cp.stdout or "").splitlines():
        parts_st = [p.strip().replace("\\", "/") for p in raw_st.split("\t") if p.strip()]
        if len(parts_st) >= 2:
            code_st = parts_st[0].upper()
            old_p = parts_st[1]
            new_p = parts_st[2] if len(parts_st) >= 3 else ""
            if code_st.startswith("D") and TEST_FILE_PATH_RE.search(old_p):
                violations.append(f"Forbidden test file deletion: {old_p}")
            elif code_st.startswith("R") and TEST_FILE_PATH_RE.search(old_p) and not TEST_FILE_PATH_RE.search(new_p):
                violations.append(f"Forbidden test file rename out of test suite: {old_p} -> {new_p}")

    gate_script_targets = {Path(p).as_posix() for p in gate_cmd[1:] if "/" in p or "\\" in p or p.endswith((".mjs", ".py", ".ps1", ".sh"))}
    for sf in semantic_files:
        if GATE_SCRIPT_PATH_RE.search(sf) or sf in gate_script_targets:
            violations.append(f"Forbidden gate script tampering: {sf}")

    untracked_lines, untracked_violations, _ = _scan_untracked_semantic_files(slot_dir, untracked_list)
    net_lines += untracked_lines
    violations.extend(untracked_violations)

    if not semantic_files:
        return GateResult(
            passed=False,
            exit_code=3,
            semantic_files=[],
            net_changed_lines=net_lines,
            touches_sensitive=False,
            tamper_violations=violations,
            summary="[NO_SEMANTIC_DIFF] Zero semantic code/config changes detected.",
        )
    if violations:
        return GateResult(
            passed=False,
            exit_code=4,
            semantic_files=semantic_files,
            net_changed_lines=net_lines,
            touches_sensitive=touches_sensitive,
            tamper_violations=violations,
            summary=f"[ANTI_TAMPER_FAIL] {'; '.join(violations[:3])}",
        )

    gate_cp = runner(gate_cmd, cwd=slot_dir, timeout_sec=180)
    combined = ((gate_cp.stdout or "") + "\n" + (gate_cp.stderr or "")).strip()
    tail_summary = combined[-1400:] if len(combined) > 1400 else combined
    return GateResult(
        passed=(gate_cp.returncode == 0),
        exit_code=int(gate_cp.returncode),
        semantic_files=semantic_files,
        net_changed_lines=net_lines,
        touches_sensitive=touches_sensitive,
        tamper_violations=[],
        summary=tail_summary or f"exitCode={gate_cp.returncode}",
    )


def prepare_slot_branch(
    slot: SlotSpec,
    task_id: str,
    *,
    base_branch: str = "main",
    runner: Callable[..., Any] = _run_cmd,
) -> str:
    safe_id = re.sub(r"[^A-Za-z0-9._-]+", "-", task_id).strip("-") or "task"
    branch = f"feat/{safe_id}"
    runner(["git", "reset", "--hard", "HEAD"], cwd=slot.path, timeout_sec=30)
    runner(["git", "clean", "-fd"], cwd=slot.path, timeout_sec=30)
    cp = runner(["git", "checkout", "-B", branch, base_branch], cwd=slot.path, timeout_sec=30)
    if cp.returncode != 0:
        raise RuntimeError(f"Failed to prepare slot {slot.slot_id} on {branch}: {(cp.stderr or cp.stdout).strip()[:200]}")
    return branch


def parse_judge_verdict(reply_text: str) -> tuple[str | None, str]:
    m = JUDGE_VERDICT_RE.search(str(reply_text or ""))
    if not m:
        return None, ""
    return m.group(1).upper(), (m.group(2) or "").strip()


def should_rotate_before_dispatch(worker_snap: dict[str, Any]) -> tuple[bool, str]:
    """Return (True, reason) if worker tab exceeded pre-dispatch rotation watermarks."""
    if not isinstance(worker_snap, dict):
        return False, ""
    tokens = int(worker_snap.get("contextTokens") or worker_snap.get("context_tokens") or 0)
    dom_nodes = int(worker_snap.get("domNodes") or worker_snap.get("dom_nodes") or 0)
    turns = int(worker_snap.get("turnCount") or worker_snap.get("turn_count") or 0)
    heap_mb = float(worker_snap.get("jsHeapUsedMB") or worker_snap.get("js_heap_used_mb") or 0.0)
    reasons: list[str] = []
    if tokens >= PRE_DISPATCH_ROTATE_TOKENS:
        reasons.append(f"tokens={tokens}>={PRE_DISPATCH_ROTATE_TOKENS}")
    if dom_nodes >= PRE_DISPATCH_ROTATE_DOM_NODES:
        reasons.append(f"domNodes={dom_nodes}>={PRE_DISPATCH_ROTATE_DOM_NODES}")
    if turns >= PRE_DISPATCH_ROTATE_TURNS:
        reasons.append(f"turns={turns}>={PRE_DISPATCH_ROTATE_TURNS}")
    if heap_mb >= PRE_DISPATCH_ROTATE_HEAP_MB:
        reasons.append(f"jsHeapMB={heap_mb:.0f}>={PRE_DISPATCH_ROTATE_HEAP_MB:.0f}")
    if reasons:
        return True, "pre_dispatch_rotate:" + ",".join(reasons)
    return False, ""


def exceeds_mid_task_ceiling(worker_snap: dict[str, Any]) -> tuple[bool, str]:
    """Return (True, reason) if worker tab exceeded mid-task hard ceiling."""
    if not isinstance(worker_snap, dict):
        return False, ""
    tokens = int(worker_snap.get("contextTokens") or worker_snap.get("context_tokens") or 0)
    dom_nodes = int(worker_snap.get("domNodes") or worker_snap.get("dom_nodes") or 0)
    heap_mb = float(worker_snap.get("jsHeapUsedMB") or worker_snap.get("js_heap_used_mb") or 0.0)
    reasons: list[str] = []
    if tokens >= MID_TASK_CEILING_TOKENS:
        reasons.append(f"tokens={tokens}>={MID_TASK_CEILING_TOKENS}")
    if dom_nodes >= MID_TASK_CEILING_DOM_NODES:
        reasons.append(f"domNodes={dom_nodes}>={MID_TASK_CEILING_DOM_NODES}")
    if heap_mb >= MID_TASK_CEILING_HEAP_MB:
        reasons.append(f"jsHeapMB={heap_mb:.0f}>={MID_TASK_CEILING_HEAP_MB:.0f}")
    if reasons:
        return True, "mid_task_ceiling:" + ",".join(reasons)
    return False, ""


SessionSurface = Literal["gemini_web", "aistudio_build"]
TaskRelation = Literal["same_module", "same_repo_diff_module", "unrelated", "maker_to_judge"]
SessionRoutingAction = Literal["REUSE_HOT", "ROTATE_NEW_CHAT", "ROTATE_WITH_HANDOFF"]


@dataclasses.dataclass
class SessionState:
    surface: SessionSurface
    model: str  # "carbon" | "neon" | "helium" | "web_ultra"
    prompt_tokens: int
    turn_count: int
    dom_nodes: int = 0
    idle_seconds: float = 0.0
    has_mcp: bool = True


def decide_session_routing(
    state: SessionState,
    relation: TaskRelation = "same_module",
    expected_turns: int = 3,
    post_jan12_pricing: bool = False,
) -> SessionRoutingAction:
    """Three-tier + 270s implicit-cache TTL aware hot-reuse vs cold-rotate decision engine.

    Balances cold-start uncached/thinking tax against cached-read carry cost, 5-min implicit cache
    eviction risk, Ultra 5h non-linear penalty, and AI Studio Build 100K TPM headroom.
    """
    if state.turn_count <= 0:
        return "REUSE_HOT"
    if relation == "maker_to_judge":
        return "ROTATE_NEW_CHAT"

    _creu = _PRICE_CFG["creuWeights"]["post2027" if post_jan12_pricing else "pre2027"]
    alpha = int(_creu["uncachedInput"])
    out_weight = int(_creu["output"])
    cache_likely_warm = float(state.idle_seconds) <= HOT_CACHE_TTL_SECONDS
    model_l = str(state.model or "").lower()

    if state.surface == "aistudio_build":
        base_floor = 25_200 if "helium" in model_l else 27_000
        net_history_h = max(0, int(state.prompt_tokens) - base_floor)

        if (
            state.prompt_tokens >= PRE_DISPATCH_ROTATE_TOKENS
            or state.dom_nodes >= PRE_DISPATCH_ROTATE_DOM_NODES
            or state.turn_count >= PRE_DISPATCH_ROTATE_TURNS
        ):
            return "ROTATE_WITH_HANDOFF" if relation != "unrelated" else "ROTATE_NEW_CHAT"
        if relation == "unrelated" and net_history_h >= 8_000:
            return "ROTATE_NEW_CHAT"
        if not cache_likely_warm and state.prompt_tokens >= int(PRE_DISPATCH_ROTATE_TOKENS * 2 // 3):
            return "ROTATE_WITH_HANDOFF"
        if net_history_h < 20_000 and relation in ("same_module", "same_repo_diff_module"):
            return "REUSE_HOT"

        u_boot = 9_100 if "helium" in model_l else 16_800
        o_reboot = 3_500 if ("carbon" in model_l and relation == "same_module") else 1_800
        h_star = ((alpha - 1) * u_boot + out_weight * o_reboot) / max(1, int(expected_turns))
        return "REUSE_HOT" if net_history_h <= h_star * HOT_REUSE_HYSTERESIS_MULTIPLIER else "ROTATE_WITH_HANDOFF"

    # Gemini Web (Pro / Ultra)
    if relation == "unrelated":
        if (not state.has_mcp) or state.prompt_tokens >= 12_000:
            return "ROTATE_NEW_CHAT"
    if (
        state.prompt_tokens >= GEMINI_CARBON_ROTATE_TOKENS
        or state.dom_nodes >= PRE_DISPATCH_ROTATE_DOM_NODES
        or state.turn_count >= 40
    ):
        return "ROTATE_WITH_HANDOFF"
    if not cache_likely_warm and state.prompt_tokens >= 80_000:
        return "ROTATE_WITH_HANDOFF"
    if state.prompt_tokens < 25_000 and relation == "same_module":
        return "REUSE_HOT"

    u_boot = 7_500 if state.has_mcp else 800
    o_reboot = 2_500 if relation == "same_module" else 800
    if "neon" in model_l and relation == "same_module":
        o_reboot = 2_000
    h_star_api = ((alpha - 1) * u_boot + 100 * o_reboot) / max(1, int(expected_turns))
    h_star_ultra = h_star_api * 0.65
    return "REUSE_HOT" if state.prompt_tokens <= h_star_ultra else "ROTATE_WITH_HANDOFF"


def session_state_from_worker_snap(worker_snap: dict[str, Any]) -> SessionState:
    """Convert a live web_supervise_worker snapshot into a SessionState for routing decisions."""
    snap = worker_snap if isinstance(worker_snap, dict) else {}
    ch = str(snap.get("channelMode") or snap.get("site") or "").lower()
    surface: SessionSurface = "aistudio_build" if ("build" in ch or "aistudio" in ch) else "gemini_web"
    raw_model = str(snap.get("contextModel") or snap.get("liveDomModelLabel") or "").lower()
    if "carbon" in raw_model:
        model = "carbon"
    elif "neon" in raw_model:
        model = "neon"
    elif "helium" in raw_model or "hydrogen" in raw_model:
        model = "helium"
    else:
        model = "web_ultra"
    tokens = int(snap.get("estimatedTrueContextTokens") or snap.get("contextTokens") or snap.get("context_tokens") or 0)
    turns = int(snap.get("turnCount") or snap.get("turn_count") or 0)
    dom_nodes = int(snap.get("domNodes") or snap.get("dom_nodes") or 0)
    wd = _raw_wd_852 if isinstance((_raw_wd_852 := snap.get("watchdog")), dict) else {}
    idle_ms = float(wd.get("idleMs") or 0.0)
    has_mcp = bool(snap.get("mcpConnected", True))
    return SessionState(
        surface=surface,
        model=model,
        prompt_tokens=tokens,
        turn_count=turns,
        dom_nodes=dom_nodes,
        idle_seconds=max(0.0, idle_ms / 1000.0),
        has_mcp=has_mcp,
    )


def build_minimal_role_card(role: Literal["maker", "judge", "architect"], slot: SlotSpec) -> str:
    """<=12-line pure role identity card (static contract; dynamic task context goes in HANDOFF/prompt)."""
    wt = slot.path.as_posix()
    sentinel = "[[JUDGE_VERDICT: PASS]] / [[JUDGE_VERDICT: REJECT | P0/P1]]" if role == "judge" else "[[SUPERVISOR_DONE]]"
    return "\n".join([
        f"[ROLE={role.upper()} | SLOT={slot.slot_id}]",
        f"Workdir: {wt} | MCP: {slot.mcp_url}",
        "1. Local-only MCP tools; NEVER run `bd`, `git push`, or `browser_*` tools.",
        "2. Never touch protected app c076e051 or RAG repositories.",
        "3. Read outlines/slices (<250 lines); keep single tool stdout < 12KB; UTF-8 no-BOM.",
        f"4. Verify with real tests before finishing; end final reply with {sentinel}.",
    ])


class AiStudioBuildAppletRegistry:
    """Fixed AI Studio Build Applet UUID registry preventing 10-new-apps/day exhaustion (E-02/E-07)."""

    def __init__(self, state_file: Path):
        self.state_file = Path(state_file)

    def load(self) -> dict[str, dict[str, Any]]:
        if not self.state_file.is_file():
            return {}
        try:
            raw = json.loads(self.state_file.read_text(encoding="utf-8"))
            return raw if isinstance(raw, dict) else {}
        except Exception:
            return {}

    def save(self, data: dict[str, dict[str, Any]]) -> None:
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_file.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self.state_file)

    def register_applet(self, slot_id: str, url_or_uuid: str, *, tab_id: int | None = None) -> str:
        assert_no_new_app_navigation(url_or_uuid)
        norm = quota_policy.normalize_aistudio_build_url(url_or_uuid)
        assert_no_new_app_navigation(norm)
        if _is_protected_url(norm):
            raise ValueError(f"Refusing to register protected AI Studio applet URL: {norm}")
        data = self.load()
        data[str(slot_id)] = {
            "appletUrl": norm,
            "tabId": tab_id,
            "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        }
        self.save(data)
        return norm

    def get_applet_url(self, slot_id: str) -> str | None:
        entry = self.load().get(str(slot_id))
        if not isinstance(entry, dict):
            return None
        url = str(entry.get("appletUrl") or "").strip()
        if not url or _is_protected_url(url):
            return None
        return quota_policy.normalize_aistudio_build_url(url)


def should_reclaim_idle_heavy_worker(worker_snap: dict[str, Any], *, agent_managed: bool) -> tuple[bool, str]:
    """E-07 + Issue #9 ('护航不越权'): Reclaim ONLY agent-managed idle tabs with high memory or >=30m idle."""
    if not agent_managed or not isinstance(worker_snap, dict):
        return False, ""
    url = str(worker_snap.get("url") or "")
    if _is_protected_url(url):
        return False, ""
    if worker_snap.get("busy") or str(worker_snap.get("state") or "idle") != "idle":
        return False, ""
    if int(worker_snap.get("composerDraftLen") or 0) > 0:
        return False, ""
    wd = _raw_wd_937 if isinstance((_raw_wd_937 := worker_snap.get("watchdog")), dict) else {}
    idle_sec = float(wd.get("idleMs") or 0.0) / 1000.0
    heap_mb = float(worker_snap.get("jsHeapUsedMB") or 0.0)
    ram_mb = float(worker_snap.get("rendererRamMb") or 0.0)
    if heap_mb >= MID_TASK_CEILING_HEAP_MB and idle_sec >= 120.0:
        return True, f"heavy_heap_idle:jsHeapMB={heap_mb:.0f},idleSec={idle_sec:.0f}"
    if ram_mb >= 1800.0 and idle_sec >= 300.0:
        return True, f"heavy_renderer_idle:ramMB={ram_mb:.0f},idleSec={idle_sec:.0f}"
    if idle_sec >= IDLE_RECLAIM_SECONDS and (heap_mb >= PRE_DISPATCH_ROTATE_HEAP_MB or int(worker_snap.get("domNodes") or 0) >= PRE_DISPATCH_ROTATE_DOM_NODES):
        return True, f"long_idle_bloated:idleSec={idle_sec:.0f},jsHeapMB={heap_mb:.0f}"
    return False, ""


def build_local_env_header(slot: SlotSpec) -> str:
    """Compact ~150-200 token local environment & Golden 4 Tools header."""
    wt = slot.path.as_posix()
    return (
        "[LOCAL ENV]\n"
        f"OS=Windows | Workdir={wt} | Slot={slot.slot_id} | MCP={slot.mcp_url}\n"
        "Runtime=Node v26 | Python=py -3.14 | Search=rg.exe\n"
        "Tools=ctx_execute,ctx_search,edit_file,write_file "
        "(Golden 4 Tools; NEVER call `browser_*` tools; NEVER run `bd` commands)."
    )


_TOP_SYMBOL_RE = re.compile(
    r"^(?:def |async def |class |export (?:async )?function |export class |export const |function )([A-Za-z_][A-Za-z0-9_]*)"
)


def build_scoped_repo_map(
    worktree_dir: Path,
    target_files: list[str] | None = None,
    max_chars: int = 3600,
) -> str:
    """Build a compact repo map of key files and top-level symbols, strictly capped at max_chars."""
    root = Path(worktree_dir)
    if not root.exists():
        return ""
    lines: list[str] = ["[SCOPED REPO MAP]"]
    skip_dirs = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", ".pytest_cache"}
    listed: list[str] = []
    try:
        for entry in sorted(root.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if entry.name in skip_dirs:
                continue
            if entry.is_dir():
                sub_files = [
                    f"{entry.name}/{c.name}"
                    for c in sorted(entry.iterdir(), key=lambda p: p.name.lower())
                    if c.is_file()
                ][:8]
                if sub_files:
                    listed.extend(sub_files)
            elif entry.is_file():
                listed.append(entry.name)
    except Exception:
        pass
    if listed:
        lines.append("Files: " + ", ".join(listed[:40]))

    for rel in (target_files or []):
        rel_norm = str(rel).replace("\\", "/").lstrip("/")
        fpath = root / rel_norm
        if not fpath.is_file():
            continue
        syms: list[str] = []
        try:
            for idx, raw_line in enumerate(fpath.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
                m = _TOP_SYMBOL_RE.match(raw_line)
                if m:
                    syms.append(f"L{idx}:{m.group(1)}")
                if len(syms) >= 24:
                    break
        except Exception:
            continue
        sym_str = ", ".join(syms) if syms else "(no top-level symbols)"
        lines.append(f"- {rel_norm}: {sym_str}")

    text = "\n".join(lines)
    if len(text) > max_chars:
        suffix = "\n... [truncated]"
        cut = max(0, max_chars - len(suffix))
        text = text[:cut] + suffix
    return text[:max_chars]


def build_worker_prompt(task: dict[str, Any], slot: SlotSpec, *, feedback: str = "") -> str:
    tid = task.get("id") or "unknown"
    title = task.get("title") or ""
    desc = task.get("description") or ""
    target_files = task.get("target_files") or task.get("files")
    if not isinstance(target_files, list):
        target_files = None
    parts = [
        build_local_env_header(slot),
        f"[AUTO-DISPATCH TASK {tid}] {title}",
        f"Active Slot Worktree: {slot.path} (MCP: {slot.mcp_url})",
        "Rules: "
        "(1) STRICT GROUND TRUTH: Base all changes ONLY on files on disk in this slot and this task spec — "
        "IGNORE any legacy UI quota panels or old architecture remembered in Gemini account memory; "
        "(2) Golden 4 Tools Discipline: NEVER run `bd` commands and NEVER call `browser_*` tools — "
        "batch-read multiple files in a single `ctx_execute` (javascript/powershell), use `write_file` only for new or <12KB small files, "
        "and edit existing files strictly via `edit_file`; "
        "(3) Prefer Node `execFileSync` with forward-slash paths on Windows; keep `ctx_execute` timeout <= 55000ms and each stdout < 14 KB (<=250-line slices or `rg`/`ctx_search`); "
        "(4) Run tests before finishing, then end your final reply with plain `[[SUPERVISOR_DONE]]` (or `[[SUPERVISOR_BLOCKED: reason]]`).",
    ]
    if slot.path.exists():
        repo_map = build_scoped_repo_map(slot.path, target_files=target_files)
        if repo_map:
            parts.append(repo_map)
    if desc:
        parts.append(f"Spec:\n{desc[:3000]}")
    if feedback:
        parts.append(f"Previous Gate/Judge Feedback (fix cleanly):\n{feedback[:1500]}")
    return "\n\n".join(parts)


def build_judge_prompt(task: dict[str, Any], git_diff_text: str, gate: GateResult) -> str:
    tid = task.get("id") or "unknown"
    title = task.get("title") or ""
    return (
        f"[INDEPENDENT CLEAN JUDGE · TASK {tid}] {title}\n"
        f"Gate passed (exitCode=0, files={gate.semantic_files}, netLines={gate.net_changed_lines}).\n"
        "STRICT GROUND TRUTH: Judge ONLY against this task spec and diff — ignore any legacy requirements from account memory.\n"
        "Audit the semantic diff strictly for P0/P1 bugs, regressions, security issues, or missing edge-case tests.\n"
        "Do NOT edit files and NEVER call `browser_*` tools. End your reply with `[[JUDGE_VERDICT: PASS]]` or `[[JUDGE_VERDICT: REJECT | concise P0/P1 list]]`.\n\n"
        f"```diff\n{git_diff_text[:18000]}\n```"
    )


def dispatch_cli_pi(
    slot: SlotSpec,
    prompt: str,
    *,
    timeout_sec: int = 300,
    runner: Callable[..., Any] = _run_cmd,
) -> tuple[bool, str]:
    cp = runner(["pi", "--print", prompt], cwd=slot.path, timeout_sec=timeout_sec)
    out = ((cp.stdout or "") + "\n" + (cp.stderr or "")).strip()
    return (cp.returncode == 0), out[-2000:]


def probe_live_pool_snapshot(
    *,
    build_tab_override: int | None = None,
    gemini_tab_override: int | None = None,
) -> PoolSnapshot:
    """Read live worker/quota status from local antigravity-web-supervisor at 0 LLM token cost."""
    import mode_state
    import supervisor_mcp as sup

    mstate = mode_state.load_mode_state()
    build_ex_at = str(mstate.get("buildQuotaExhaustedAt") or "")
    build_exhausted = bool(build_ex_at) and quota_policy.is_exhausted_in_current_aistudio_cycle(build_ex_at)

    build_tab: int | None = build_tab_override
    gemini_tab: int | None = gemini_tab_override
    usage_tab: int | None = None
    idle_managed_build_tabs: list[int] = []
    five_h = 0.0
    weekly = 0.0
    gq_raw: dict[str, Any] | None = None
    gq_captured_at: float | str | None = None
    managed_gemini_tabs: set[int] = set()
    try:
        listing = sup._handle_tool_call("web_list_workers", {})
        if isinstance(listing, str):
            listing = json.loads(listing)
        for w in (listing.get("workers") or []):
            url = str(w.get("url") or "")
            tid_val = w.get("tabId")
            tid_int = int(tid_val) if isinstance(tid_val, int) and not isinstance(tid_val, bool) else None
            if tid_int is not None and "/usage" in url.lower() and not _is_protected_url(url):
                usage_tab = tid_int
            if _is_protected_url(url):
                continue
            state = str(w.get("state") or "")
            diag = str(w.get("diagnosis") or "")
            cm = str(w.get("channelMode") or "")
            if tid_int is not None and cm == "gemini" and mode_state.is_tab_agent_managed(mstate, tid_int, app_id=url):
                managed_gemini_tabs.add(tid_int)
            if w.get("quotaExhausted") and cm.startswith("aistudio"):
                build_exhausted = True
            if (
                not w.get("ok")
                or w.get("busy")
                or w.get("quotaExhausted")
                or state in UNHEALTHY_WORKER_STATES
                or diag in UNHEALTHY_WORKER_STATES
            ):
                continue
            if cm == "aistudio_build_app":
                if build_tab is None and tid_int is not None:
                    build_tab = tid_int
                if tid_int is not None and mode_state.is_tab_agent_managed(mstate, tid_int, app_id=url):
                    idle_managed_build_tabs.append(tid_int)
            elif cm == "gemini" and gemini_tab is None and tid_int is not None:
                gemini_tab = tid_int
        gq = listing.get("geminiQuota")
        if isinstance(gq, dict):
            gq_raw = dict(gq)
            gq_captured_at = gq.get("capturedAt") or gq.get("updatedAt")
            if gq.get("available"):
                five_h = float(gq.get("fiveHourPct") or 0.0)
                weekly = float(gq.get("weeklyPct") or 0.0)
    except Exception as exc:
        print(f"[bd_dispatcher] probe_live_pool_snapshot warning: {exc}", file=sys.stderr)

    gem_5h_in = 0
    gem_5h_turns = 0
    try:
        import token_ledger as tl

        stats_5h = tl.summarize_recent_gemini_5h(
            managed_tab_ids=managed_gemini_tabs if managed_gemini_tabs else None
        )
        gem_5h_in = int(stats_5h.get("gemini_sum_input_tokens") or 0)
        gem_5h_turns = int(stats_5h.get("gemini_managed_turns") or 0)
    except Exception:
        pass

    cli_pct = float(os.environ.get("DHS_POOL2_REMAINING_PCT") or "3.0")
    where_bin = "where" if os.name == "nt" else "which"
    pi_ok = subprocess.run([where_bin, "pi"], capture_output=True).returncode == 0
    return PoolSnapshot(
        build_available=(build_tab is not None) and not build_exhausted,
        build_exhausted_today=build_exhausted,
        build_tab_id=build_tab,
        gemini_available=(gemini_tab is not None),
        gemini_tab_id=gemini_tab,
        gemini_5h_pct=five_h,
        gemini_weekly_pct=weekly,
        cli_pi_available=pi_ok,
        cli_monthly_remaining_pct=cli_pct,
        gemini_quota_captured_at=gq_captured_at,
        gemini_5h_sum_input_tokens=gem_5h_in,
        gemini_5h_managed_turns=gem_5h_turns,
        gemini_usage_tab_id=usage_tab,
        raw_gemini_quota_state=gq_raw,
        idle_managed_build_tab_ids=tuple(idle_managed_build_tabs),
    )


def ff_merge_slot_to_main(
    repo_root: Path,
    slot: SlotSpec,
    branch: str,
    commit_msg: str,
    *,
    base_branch: str = "main",
    runner: Callable[..., Any] = _run_cmd,
) -> tuple[bool, str]:
    """Commit verified slot work and fast-forward merge into main repo."""
    runner(["git", "add", "-A"], cwd=slot.path, timeout_sec=30)
    st = runner(["git", "status", "--porcelain"], cwd=slot.path, timeout_sec=20)
    if (st.stdout or "").strip():
        cm = runner(["git", "commit", "-m", commit_msg[:180]], cwd=slot.path, timeout_sec=30)
        if cm.returncode != 0:
            return False, f"slot commit failed: {(cm.stderr or cm.stdout).strip()[:200]}"
    mg = runner(["git", "merge", "--ff-only", branch], cwd=repo_root, timeout_sec=30)
    if mg.returncode != 0:
        return False, f"main ff-merge failed: {(mg.stderr or mg.stdout).strip()[:200]}"
    return True, f"Fast-forward merged {branch} into {base_branch}"


def execute_single_task(
    task: dict[str, Any],
    *,
    repo_root: Path,
    slot: SlotSpec,
    pool_snap: PoolSnapshot,
    gate_cmd: list[str],
    dispatch_fn: Callable[[str, str, SlotSpec, PoolSnapshot], tuple[str, str]],
    judge_fn: Callable[[str, str, PoolSnapshot], str] | None = None,
    gate_fn: Callable[[Path, list[str]], GateResult] | None = None,
    failover_eval_fn: Callable[[Path], FailoverDecision] | None = None,
    merge_fn: Callable[[Path, SlotSpec, str, str], tuple[bool, str]] | None = None,
    close_fn: Callable[[Path, str, str], None] | None = None,
    prepare_fn: Callable[[SlotSpec, str], str] | None = None,
    read_diff_fn: Callable[[Path], str] | None = None,
    base_branch: str = "main",
    max_rounds: int = 2,
    router_mode: Literal["batch", "interactive"] | str | None = None,
) -> dict[str, Any]:
    """Run one complete 0-token Maker -> Gate -> Failover -> Clean Judge -> Merge -> bd close cycle.

    `dispatch_fn(pool, prompt, slot, snap)` returns `(status, output)` where status is one of:
      - "done" | "quota_exhausted" | "login_required" | "blocked" | "error"
    """
    tid = str(task.get("id") or "task")
    title = str(task.get("title") or tid)
    task_type = infer_task_type(task)

    excluded: set[str] = set()
    route = select_execution_pool(task_type, pool_snap, exclude_pools=excluded, router_mode=router_mode)
    if route.action != "dispatch" or not route.pool:
        return {"ok": False, "taskId": tid, "outcome": route.action, "reason": route.reason}

    branch = (
        prepare_fn(slot, tid)
        if prepare_fn
        else prepare_slot_branch(slot, tid, base_branch=base_branch)
    )
    active_pool = route.pool
    feedback = ""
    history: list[dict[str, Any]] = []

    for round_idx in range(1, max_rounds + 1):
        prompt = build_worker_prompt(task, slot, feedback=feedback)
        status, reply = dispatch_fn(active_pool, prompt, slot, pool_snap)
        history.append({"round": round_idx, "pool": active_pool, "status": status})

        if status == "login_required":
            return {"ok": False, "taskId": tid, "outcome": "login_required", "reason": reply, "history": history}

        if status == "quota_exhausted":
            excluded.add(active_pool)
            fo = (
                failover_eval_fn(slot.path)
                if failover_eval_fn
                else FailoverDecision("reset_clean", "Default clean failover")
            )
            history[-1]["failover"] = dataclasses.asdict(fo)
            if prepare_fn is None and slot.path.exists():
                if fo.strategy == "reset_clean":
                    _run_cmd(["git", "reset", "--hard", "HEAD"], cwd=slot.path, timeout_sec=30)
                    _run_cmd(["git", "clean", "-fd"], cwd=slot.path, timeout_sec=30)
                elif fo.strategy == "wip_snapshot":
                    _run_cmd(["git", "add", "-A"], cwd=slot.path, timeout_sec=30)
                    _run_cmd(["git", "commit", "-m", "wip: failover-snapshot"], cwd=slot.path, timeout_sec=30)
            next_route = select_execution_pool(task_type, pool_snap, exclude_pools=excluded, router_mode=router_mode)
            if next_route.action != "dispatch" or not next_route.pool:
                return {
                    "ok": False,
                    "taskId": tid,
                    "outcome": next_route.action,
                    "reason": next_route.reason,
                    "history": history,
                }
            active_pool = next_route.pool
            feedback = (
                f"Failover from previous pool ({fo.strategy}): {fo.reason}\n{fo.snapshot_stat}"
                if fo.strategy == "wip_snapshot"
                else ""
            )
            continue

        if status != "done":
            return {"ok": False, "taskId": tid, "outcome": status, "reason": reply[:300], "history": history}

        gate = (
            gate_fn(slot.path, gate_cmd)
            if gate_fn
            else run_deterministic_gate(slot.path, gate_cmd=gate_cmd)
        )
        history[-1]["gatePassed"] = gate.passed
        if not gate.passed:
            feedback = f"Gate failed (exit={gate.exit_code}): {gate.summary}"
            continue

        if can_skip_llm_judge(gate, solo_ultra_mode=route.solo_ultra_mode) or judge_fn is None:
            history[-1]["judge"] = "skipped_low_risk_solo_ultra" if can_skip_llm_judge(gate, solo_ultra_mode=route.solo_ultra_mode) else "no_judge_configured"
        else:
            judge_route = select_execution_pool("judge-review", pool_snap, exclude_pools={active_pool}, router_mode=router_mode)
            if judge_route.action != "dispatch" or not judge_route.pool:
                judge_route = select_execution_pool("judge-review", pool_snap, router_mode=router_mode)
            if judge_route.action != "dispatch" or not judge_route.pool:
                return {
                    "ok": False,
                    "taskId": tid,
                    "outcome": "awaiting_judge_quota",
                    "reason": judge_route.reason,
                    "history": history,
                }
            diff_text = (
                read_diff_fn(slot.path)
                if read_diff_fn
                else build_full_semantic_diff(slot.path)
            )
            j_prompt = build_judge_prompt(task, diff_text, gate)
            j_reply = judge_fn(judge_route.pool, j_prompt, pool_snap)
            verdict, j_notes = parse_judge_verdict(j_reply)
            history[-1]["judge"] = {"pool": judge_route.pool, "verdict": verdict, "notes": j_notes[:300]}
            if verdict != "PASS":
                feedback = f"Independent Judge ({judge_route.pool}) REJECTED: {j_notes or j_reply[:400]}"
                continue

        ok_merge, merge_msg = (
            merge_fn(repo_root, slot, branch, f"feat({tid}): {title}")
            if merge_fn
            else ff_merge_slot_to_main(repo_root, slot, branch, f"feat({tid}): {title}", base_branch=base_branch)
        )
        if not ok_merge:
            return {"ok": False, "taskId": tid, "outcome": "merge_failed", "reason": merge_msg, "history": history}

        (close_fn or bd_close)(repo_root, tid, f"Verified via {active_pool} ({branch})")
        return {
            "ok": True,
            "taskId": tid,
            "outcome": "verified_closed",
            "pool": active_pool,
            "branch": branch,
            "history": history,
        }

    return {
        "ok": False,
        "taskId": tid,
        "outcome": "circuit_breaker_tripped",
        "reason": f"Exceeded {max_rounds} rounds without passing gate+judge. Last feedback: {feedback[:300]}",
        "history": history,
    }


def build_structured_handoff_packet(
    *,
    mission_id: str,
    epoch: int,
    goal: str,
    modified_files: list[dict[str, str]] | None = None,
    key_symbols: list[str] | None = None,
    pending_verifications: list[str] | None = None,
    max_bytes: int = 3900,
) -> dict[str, Any]:
    """Build compact (<4 KB) structured handoff packet for 80K/30-turn managed session rotation."""
    clean_files: list[dict[str, str]] = []
    for item in (modified_files or [])[:24]:
        if isinstance(item, dict) and item.get("path"):
            clean_files.append(
                {
                    "path": str(item.get("path"))[:160],
                    "sha8": str(item.get("sha8") or "00000000")[:8],
                }
            )
    packet: dict[str, Any] = {
        "missionId": str(mission_id or "default-mission")[:80],
        "epoch": max(1, int(epoch or 1)),
        "goal": str(goal or "").strip()[:900],
        "modifiedFiles": clean_files,
        "keySymbols": [str(s)[:96] for s in (key_symbols or [])[:20] if str(s).strip()],
        "pendingVerifications": [str(v)[:160] for v in (pending_verifications or [])[:12] if str(v).strip()],
    }
    while len(json.dumps(packet, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > max_bytes:
        if len(packet["modifiedFiles"]) > 4:
            packet["modifiedFiles"] = packet["modifiedFiles"][:-2]
        elif len(packet["keySymbols"]) > 4:
            packet["keySymbols"] = packet["keySymbols"][:-2]
        elif len(packet["pendingVerifications"]) > 2:
            packet["pendingVerifications"] = packet["pendingVerifications"][:-1]
        elif len(packet["goal"]) > 200:
            packet["goal"] = packet["goal"][: max(120, len(packet["goal"]) // 2)]
        else:
            break
    return packet


def prepare_managed_tab_for_subtask(
    *,
    tab_id: int,
    worker_snap: dict[str, Any],
    mode_state_obj: dict[str, Any] | None = None,
    goal: str = "",
    modified_files: list[dict[str, str]] | None = None,
    key_symbols: list[str] | None = None,
    pending_verifications: list[str] | None = None,
    idle_managed_build_tabs: tuple[int, ...] = (),
    intervene_fn: Callable[[str, int], Any] | None = None,
) -> dict[str, Any]:
    """Check 80K/30-turn session rotation policy strictly on agentManaged tabs; NEVER create new Build apps."""
    import mode_state

    eff_state = mode_state_obj if isinstance(mode_state_obj, dict) else mode_state.load_mode_state()
    url_or_app = str(worker_snap.get("appletId") or worker_snap.get("url") or "")
    channel_mode = str(worker_snap.get("channelMode") or "")
    ctx_tokens = int(worker_snap.get("contextTokens") or 0)
    turn_count = int(worker_snap.get("turnCount") or 0)

    agent_managed = mode_state.is_tab_agent_managed(eff_state, tab_id, app_id=url_or_app)
    pol = quota_policy.check_session_rotation_policy(
        agent_managed=agent_managed,
        tab_id=tab_id,
        app_id=url_or_app,
        current_ctx_tokens=ctx_tokens,
        turn_count=turn_count,
    )
    if pol.get("action") != "rotate_handoff":
        return {
            "rotated": False,
            "targetTabId": tab_id,
            "rotationMethod": "none",
            "agentManaged": agent_managed,
            "policy": pol,
            "handoffPacket": None,
        }

    watermarks = mode_state.get_tab_watermarks(eff_state, tab_id)
    packet = build_structured_handoff_packet(
        mission_id=str(eff_state.get("missionId") or "auto-mission"),
        epoch=watermarks["missionEpoch"],
        goal=goal,
        modified_files=modified_files,
        key_symbols=key_symbols,
        pending_verifications=pending_verifications,
    )

    target_tab = tab_id
    method = "gemini_new_session"
    if channel_mode.startswith("aistudio"):
        alt_tabs = [
            t
            for t in idle_managed_build_tabs
            if t != tab_id and mode_state.is_tab_agent_managed(eff_state, t)
        ]
        if alt_tabs:
            target_tab = alt_tabs[0]
            method = "aistudio_switch_idle_managed_slot"
        else:
            # Strictly clear in-app chat thread only; NEVER invoke new_app (10 apps/day hard cap)
            method = "aistudio_in_app_clear_chat_only"
            if intervene_fn is not None:
                assert_no_new_app_navigation("new_session")
                intervene_fn("new_session", tab_id)
    else:
        if intervene_fn is not None:
            assert_no_new_app_navigation("new_session")
            intervene_fn("new_session", tab_id)

    return {
        "rotated": True,
        "targetTabId": target_tab,
        "rotationMethod": method,
        "agentManaged": True,
        "policy": pol,
        "handoffPacket": packet,
    }


def _dispatch_to_edge_tab(
    tab_id: int,
    prompt: str,
    *,
    reset_session: bool = False,
    ensure_carbon: bool = True,
    max_minutes: float = 20.0,
    relation: TaskRelation = "same_module",
    expected_turns: int = 3,
) -> tuple[str, str]:
    """Send prompt to a visible Edge tab via supervisor_mcp._handle_tool_call + 0-token watch_worker."""
    import mode_state
    import supervisor_mcp as sup
    import watch_worker

    _ = (relation, expected_turns)
    mstate = mode_state.load_mode_state()
    eff_prompt = prompt

    if reset_session:
        probe_check = sup._rpc("inspect", tab_id=tab_id, payload={"summaryOnly": True}, timeout_sec=10.0)
        app_or_url = str(probe_check.get("appletId") or probe_check.get("url") or "")
        if mode_state.is_tab_agent_managed(mstate, tab_id, app_id=app_or_url):
            sup._handle_tool_call("web_intervene", {"action": "new_session", "tab_id": tab_id})
            time.sleep(2.0)
    else:
        try:
            probe_res = sup._handle_tool_call("web_supervise_worker", {"tab_id": tab_id, "recent_turns": 1})
            if isinstance(probe_res, str):
                probe_res = json.loads(probe_res)
            if isinstance(probe_res, dict):
                w_snap = _raw_ws if isinstance((_raw_ws := probe_res.get("worker")), dict) else probe_res
                rot = prepare_managed_tab_for_subtask(
                    tab_id=tab_id,
                    worker_snap=w_snap,
                    mode_state_obj=mstate,
                    goal=prompt[:600],
                    intervene_fn=lambda act, tid: sup._handle_tool_call(
                        "web_intervene", {"action": act, "tab_id": tid}
                    ),
                )
                if rot.get("rotated"):
                    tab_id = int(rot.get("targetTabId") or tab_id)
                    pkt_json = json.dumps(rot["handoffPacket"], ensure_ascii=False, separators=(",", ":"))
                    eff_prompt = f"[STRUCTURED_HANDOFF_PACKET]\n{pkt_json}\n[/STRUCTURED_HANDOFF_PACKET]\n\n{prompt}"
                    time.sleep(2.0)
        except Exception:
            pass
    if ensure_carbon:
        sup._handle_tool_call("web_intervene", {"action": "select_model", "tab_id": tab_id, "model": "carbon"})
        time.sleep(0.5)

    pre = sup._rpc("inspect", tab_id=tab_id, payload={"recentTurns": 1}, timeout_sec=15.0)
    before_turns = int(pre.get("turnCount") or 0)
    prompt = eff_prompt

    dres = sup._handle_tool_call(
        "web_dispatch_task",
        {"tab_id": tab_id, "prompt": prompt, "wait_mode": "async", "append_sentinel": True},
    )
    if isinstance(dres, str):
        dres = json.loads(dres)
    if not dres.get("ok"):
        return "error", f"web_dispatch_task failed: {dres.get('error') or dres}"

    # Anti-throttle check (ISS-001): if Edge background tab froze Angular submit, activate tab & let it fire
    time.sleep(3.0)
    post = sup._rpc("inspect", tab_id=tab_id, payload={"recentTurns": 1}, timeout_sec=15.0)
    def _can_rescue_stuck_dispatch(snap_obj: dict[str, Any]) -> bool:
        return (
            int(snap_obj.get("composerDraftLen") or 0) > 0
            and not snap_obj.get("stopVisible")
            and int(snap_obj.get("runningExecCards") or 0) == 0
        )

    if _can_rescue_stuck_dispatch(post) and int(post.get("turnCount") or 0) == before_turns:
        sup._handle_tool_call("web_intervene", {"action": "focus", "tab_id": tab_id})
        time.sleep(2.5)
        post2 = sup._rpc("inspect", tab_id=tab_id, payload={"recentTurns": 1}, timeout_sec=15.0)
        if _can_rescue_stuck_dispatch(post2):
            sup._handle_tool_call("web_intervene", {"action": "rescue", "tab_id": tab_id})
            time.sleep(2.0)

    rc = watch_worker.run_watcher(
        tab_id=tab_id,
        poll_sec=10.0,
        settle_grace_sec=18.0,
        max_minutes=max_minutes,
        auto_rescue=True,
        auto_rescue_drafts=True,
    )
    final_snap = sup._rpc("inspect", tab_id=tab_id, payload={"recentTurns": 1}, timeout_sec=15.0)
    fault, fmsg = quota_policy.classify_worker_fault(final_snap)
    if fault == "LOGIN_REQUIRED":
        return "login_required", fmsg
    if fault == "CHAT_QUOTA_EXHAUSTED":
        return "quota_exhausted", fmsg
    full_text = str(final_snap.get("lastReplyTail") or "")
    try:
        full_res = sup._handle_tool_call("web_intervene", {"action": "read_full_reply", "tab_id": tab_id})
        if isinstance(full_res, str):
            full_res = json.loads(full_res)
        if isinstance(full_res, dict) and full_res.get("text"):
            full_text = str(full_res["text"])
    except Exception:
        pass
    if rc == 0:
        return "done", full_text
    return "blocked", f"watcher rc={rc}: {fmsg or final_snap.get('sentinelReason') or ''}"


def _default_web_or_cli_dispatch(
    pool: str,
    prompt: str,
    slot: SlotSpec,
    snap: PoolSnapshot,
    *,
    reset_session: bool = False,
) -> tuple[str, str]:
    """Live dispatcher bridging to visible Edge (via supervisor_mcp + watch_worker) or local pi CLI."""
    if pool == "cli_pi":
        ok, out = dispatch_cli_pi(slot, prompt)
        return ("done" if ok else "error"), out

    tab_id = snap.build_tab_id if pool == "aistudio_build" else snap.gemini_tab_id
    if tab_id is None:
        return "error", f"No live idle Edge tab bound for pool {pool}"
    return _dispatch_to_edge_tab(
        tab_id,
        prompt,
        reset_session=reset_session,
        ensure_carbon=(pool == "gemini_web"),
    )


def _default_judge_dispatch(
    pool: str,
    prompt: str,
    snap: PoolSnapshot,
    *,
    judge_tab_override: int | None = None,
) -> str:
    """Clean-session Judge reviewer (rotates to fresh session when sharing same pool)."""
    tab_id = judge_tab_override
    if tab_id is None:
        tab_id = snap.build_tab_id if pool == "aistudio_build" else snap.gemini_tab_id
    if tab_id is None:
        return "[[JUDGE_VERDICT: REJECT | no judge tab available]]"
    status, reply = _dispatch_to_edge_tab(
        tab_id,
        prompt,
        reset_session=True,
        ensure_carbon=(pool == "gemini_web"),
        max_minutes=10.0,
    )
    if status != "done":
        return f"[[JUDGE_VERDICT: REJECT | judge run {status}: {reply[:200]}]]"
    return reply


def _parse_gate_cmd(raw: str) -> list[str]:
    parts = shlex.split(raw, posix=(os.name != "nt"))
    return [p.strip('"').strip("'") for p in parts if p.strip()]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Zero-token deterministic Beads multi-pool Auto-Dispatcher")
    parser.add_argument("--repo", required=True, help="Main git repo root (single-writer for bd --no-daemon)")
    parser.add_argument("--slot-dir", default=r"D:\Agent-Studio\_slots\dhs-slot-1", help="External fixed slot worktree")
    parser.add_argument("--slot-mcp-url", default="http://127.0.0.1:3006/sse", help="Slot supergateway MCP URL")
    parser.add_argument("--gate-cmd", default="node scripts/self-gate.mjs", help="Deterministic gate command")
    parser.add_argument("--base-branch", default="main", help="Base git branch in main repo for slot checkout & FF-merge")
    parser.add_argument("--build-tab", type=int, default=None, help="Explicit AI Studio Build Edge tabId override")
    parser.add_argument("--gemini-tab", type=int, default=None, help="Explicit Gemini Web Edge tabId override")
    parser.add_argument("--judge-tab", type=int, default=None, help="Explicit clean Judge Edge tabId override")
    parser.add_argument("--new-session", action="store_true", help="Rotate target worker tab via new_session before dispatch")
    parser.add_argument("--no-judge", action="store_true", help="Disable live LLM Judge (still runs 4-layer deterministic gate)")
    parser.add_argument("--dry-run", action="store_true", help="Inspect ready bd tasks and pool routing without executing")
    parser.add_argument("--max-tasks", type=int, default=1, help="Max ready bd tasks to run in one invocation")
    parser.add_argument(
        "--mode",
        choices=["batch", "interactive", "legacy"],
        default="batch",
        help="Quota router mode: batch (85/15 Build-first + <=240m 00:10 PT drain sprint) or interactive (70/30)",
    )
    args = parser.parse_args(argv)
    eff_router_mode = None if args.mode == "legacy" else args.mode

    repo = Path(args.repo).resolve()
    slot = SlotSpec("slot-1", Path(args.slot_dir).resolve(), args.slot_mcp_url)
    snap = probe_live_pool_snapshot(
        build_tab_override=args.build_tab,
        gemini_tab_override=args.gemini_tab,
    )
    try:
        tasks = bd_ready(repo)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc), "poolSnapshot": dataclasses.asdict(snap)}, ensure_ascii=False, indent=2))
        return 2

    if args.dry_run:
        plan = []
        for t in tasks[:5]:
            ttype = infer_task_type(t)
            dec = select_execution_pool(ttype, snap, router_mode=eff_router_mode)
            plan.append({
                "id": t.get("id"),
                "title": t.get("title"),
                "taskType": ttype,
                "decision": dataclasses.asdict(dec),
                "slot": {"id": slot.slot_id, "path": str(slot.path), "mcpUrl": slot.mcp_url},
            })
        out = {
            "ok": True,
            "dryRun": True,
            "ts": datetime.datetime.now().isoformat(timespec="seconds"),
            "poolSnapshot": dataclasses.asdict(snap),
            "readyCount": len(tasks),
            "plan": plan,
        }
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0

    gate_parts = _parse_gate_cmd(args.gate_cmd)

    def dispatch_cb(pool: str, prompt: str, sl: Any, sn: Any) -> Any:
        return _default_web_or_cli_dispatch(pool, prompt, sl, sn, reset_session=args.new_session)

    def _judge_fn(pool: str, prompt: str, sn: Any) -> Any:
        return _default_judge_dispatch(pool, prompt, sn, judge_tab_override=args.judge_tab)

    judge_cb = None if args.no_judge else _judge_fn
    results = []
    for t in tasks[: max(1, args.max_tasks)]:
        res = execute_single_task(
            t,
            repo_root=repo,
            slot=slot,
            pool_snap=snap,
            gate_cmd=gate_parts,
            dispatch_fn=dispatch_cb,
            judge_fn=judge_cb,
            base_branch=args.base_branch,
            router_mode=eff_router_mode,
        )
        results.append(res)
        if not res.get("ok"):
            break
        snap = probe_live_pool_snapshot(
            build_tab_override=args.build_tab,
            gemini_tab_override=args.gemini_tab,
        )

    all_ok = bool(results) and all(r.get("ok") for r in results)
    print(json.dumps({"ok": all_ok, "results": results}, ensure_ascii=False, indent=2))
    return 0 if all_ok else 2


if __name__ == "__main__":
    sys.exit(main())
