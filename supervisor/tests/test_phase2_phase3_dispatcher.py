# -*- coding: utf-8 -*-
"""Comprehensive regression & E2E unit tests for Phase 2 supervisor fixes & Phase 3 bd_dispatcher."""

from __future__ import annotations

import datetime
import json
import subprocess
import sys
import time
from pathlib import Path

import pytest

_MCP_DIR = Path(__file__).resolve().parent.parent / "mcp"
if str(_MCP_DIR) not in sys.path:
    sys.path.insert(0, str(_MCP_DIR))

import bd_dispatcher as disp  # noqa: E402
import mode_state  # noqa: E402
import supervisor_mcp as sup  # noqa: E402
import watch_worker as ww  # noqa: E402
from transport import openai_compat_adapter as oca  # noqa: E402
from transport import quota_policy as qp  # noqa: E402


# --- Phase 2: Inline + Standalone Sentinel Parsing ---


def test_extract_terminal_sentinel_inline_standalone_and_fenced_guard():
    assert oca.extract_terminal_sentinel("已完成修复并跑通门禁。[[SUPERVISOR_DONE]]") == ("DONE", "")
    assert oca.extract_terminal_sentinel("All green.\n[[SUPERVISOR_DONE]]\n") == ("DONE", "")
    assert oca.extract_terminal_sentinel("受阻了 [[SUPERVISOR_BLOCKED: missing oauth secret]]") == (
        "BLOCKED",
        "[[SUPERVISOR_BLOCKED: missing oauth secret]]",
    )
    # Fenced code block mention MUST NOT trigger false DONE
    code_echo = "说明示例：\n```text\n[[SUPERVISOR_DONE]]\n```\n我还在继续排查中。"
    assert oca.extract_terminal_sentinel(code_echo) == (None, "")


def test_classify_health_recovers_inline_sentinel_when_extension_returns_null():
    snap = {
        "ok": True,
        "state": "stalled",
        "mcpConnected": True,
        "sentinel": None,
        "lastReplyTail": "待工头通知释放文件锁后立刻接手。[[SUPERVISOR_DONE]]",
        "turnCount": 5,
        "watchdog": {"idleMs": 1000},
    }
    telem = {"available": False, "consecutiveTailErrors": 0, "recentCalls": []}
    diag, _ = sup._classify_health(snap, telem)
    assert diag == "done_sentinel"
    assert snap["sentinel"] == "DONE"


# --- Phase 2: Per-Tab Telemetry Bucketing ---


def test_telemetry_bucketing_isolates_tabs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(mode_state, "get_base_dir", lambda: tmp_path)
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    telem_file = tmp_path / "tool-telemetry.jsonl"
    rows = [
        {"ts": now_iso, "tabId": 101, "sessionId": "s-a", "tool": "run_script", "status": "rpc_error", "error": "-32602 bad arg"},
        {"ts": now_iso, "tabId": 202, "sessionId": "s-b", "tool": "ctx_search", "status": "ok", "duration_ms": 12},
    ]
    telem_file.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

    t101 = sup._read_telemetry_summary(10, tab_id=101)
    t202 = sup._read_telemetry_summary(10, tab_id=202)
    assert t101["errorCalls"] == 1
    assert t101["consecutiveTailErrors"] == 1
    assert t202["errorCalls"] == 0
    assert t202["okCalls"] == 1

    # Tab 202 watcher must NOT wake on Tab 101's rpc_error
    seen, errs = ww._collect_new_wake_errors(t202, set(), watcher_start_ts=time.time() - 60)
    assert errs == []
    seen2, errs2 = ww._collect_new_wake_errors(t101, set(), watcher_start_ts=time.time() - 60)
    assert len(errs2) == 1
    assert errs2[0]["tabId"] == 101


# --- Phase 2: 4 Orthogonal Fault Classes + Renderer RAM Watchdog ---


def test_four_orthogonal_fault_classes_and_ram_watchdog():
    # 1. NEW_APP_LIMIT must NOT trigger chat quota cooldown
    app_limit_msg = "You've reached the daily limit of 10 new apps. You can continue editing existing apps."
    assert qp.is_aistudio_new_app_limit_text(app_limit_msg) is True
    assert qp.classify_quota_cooldown(http_status=429, message=app_limit_msg) is None

    snap_new_app = {
        "ok": True,
        "state": "quota_exhausted",
        "channelMode": "aistudio_build_app",
        "quotaExhausted": True,
        "quotaMessage": app_limit_msg,
        "mcpConnected": True,
    }
    fault, _ = qp.classify_worker_fault(snap_new_app)
    assert fault == "NEW_APP_LIMIT"
    diag, _ = sup._classify_health(snap_new_app, {"consecutiveTailErrors": 0})
    assert diag == "new_app_limit"

    # 2. LOGIN_REQUIRED wakes immediately with exit code 2
    snap_login = {
        "ok": True,
        "state": "idle",
        "url": "https://accounts.google.com/v3/signin/identifier",
        "mcpConnected": True,
    }
    fault_login, _ = qp.classify_worker_fault(snap_login)
    assert fault_login == "LOGIN_REQUIRED"
    diag_login, _ = sup._classify_health(snap_login, {"consecutiveTailErrors": 0})
    assert diag_login == "login_required"
    ev, code, _, _ = ww.evaluate_role_tabs({"maker": snap_login}, now=time.time())
    assert ev == "maker_login_required" and code == 2

    # 3. Renderer RAM >= 2048 MB triggers immediate oom_high_risk (unless DONE sentinel already emitted)
    snap_oom = {"ok": True, "state": "idle", "mcpConnected": True, "rendererRamMb": 2150.0, "turnCount": 10}
    fault_oom, _ = qp.classify_worker_fault(snap_oom)
    assert fault_oom == "OOM_OR_STALL"
    diag_oom, _ = sup._classify_health(snap_oom, {"consecutiveTailErrors": 0})
    assert diag_oom == "oom_high_risk"

    # 3b. Already-emitted [[SUPERVISOR_DONE]] must NOT be swallowed by renderer RAM spike
    snap_done_oom = {
        "ok": True,
        "state": "idle",
        "mcpConnected": True,
        "rendererRamMb": 2209.0,
        "turnCount": 20,
        "lastReplyTail": "Finished cleanly. [[SUPERVISOR_DONE]]",
    }
    diag_done_oom, _ = sup._classify_health(snap_done_oom, {"consecutiveTailErrors": 0})
    assert diag_done_oom == "done_oom_warning"
    assert snap_done_oom.get("sentinel") == "DONE"

    # 4. Real chat 429 triggers CHAT_QUOTA_EXHAUSTED
    snap_q = {"ok": True, "state": "quota_exhausted", "quotaExhausted": True, "quotaMessage": "429 RESOURCE_EXHAUSTED RPD"}
    fault_q, _ = qp.classify_worker_fault(snap_q)
    assert fault_q == "CHAT_QUOTA_EXHAUSTED"


def test_evaluate_role_tabs_surfaces_maker_done_independently():
    maker = {
        "ok": True,
        "state": "idle",
        "mcpConnected": True,
        "lastReplyTail": "Done. [[SUPERVISOR_DONE]]",
        "turnCount": 4,
    }
    director = {"ok": True, "state": "idle", "mcpConnected": True, "turnCount": 2}
    ev, code, diags, _ = ww.evaluate_role_tabs({"maker": maker, "director": director}, now=time.time())
    assert ev == "maker_done" and code == 0
    assert diags["maker"] == "done_sentinel"


# --- Phase 3: bd_dispatcher Routing, SOLO_ULTRA_MODE, Failover Triage & E2E Loop ---


def test_routing_protects_locked_pools_and_solo_ultra_mode():
    # Pool C at 3% must be skipped; Build exhausted -> SOLO_ULTRA_MODE
    solo_62 = disp.PoolSnapshot(
        build_available=True,
        build_exhausted_today=True,
        gemini_available=True,
        gemini_5h_pct=62.0,
        gemini_weekly_pct=40.0,
        cli_pi_available=True,
        cli_monthly_remaining_pct=3.0,
    )
    assert disp.is_solo_ultra_mode(solo_62) is True
    # Heavy new-module deferred at >=60%
    dec_heavy = disp.select_execution_pool("new-module", solo_62)
    assert dec_heavy.action == "defer_until_build_reset"
    # Local debug still allowed at 62% (<75%)
    dec_dbg = disp.select_execution_pool("local-debug", solo_62)
    assert dec_dbg.action == "dispatch" and dec_dbg.pool == "gemini_web"

    # At >=75% in SOLO_ULTRA_MODE, intake pauses completely
    solo_76 = disp.PoolSnapshot(
        build_available=False,
        gemini_available=True,
        gemini_5h_pct=76.0,
        cli_pi_available=True,
        cli_monthly_remaining_pct=3.0,
    )
    assert disp.select_execution_pool("local-debug", solo_76).action == "pause_quota"

    # When Build & Pool C (>15%) are healthy, new-module prefers Build, heavy-cli prefers cli_pi
    healthy = disp.PoolSnapshot(
        build_available=True,
        build_exhausted_today=False,
        gemini_available=True,
        gemini_5h_pct=20.0,
        cli_pi_available=True,
        cli_monthly_remaining_pct=50.0,
    )
    assert disp.select_execution_pool("new-module", healthy).pool == "aistudio_build"
    assert disp.select_execution_pool("heavy-cli", healthy).pool == "cli_pi"


def test_solo_ultra_low_risk_judge_bypass():
    small_safe = disp.GateResult(True, 0, ["src/ui.ts"], 32, False, [], "ok")
    sensitive = disp.GateResult(True, 0, ["src/quota-radar.ts"], 20, True, [], "ok")
    large = disp.GateResult(True, 0, ["src/a.ts", "src/b.ts", "src/c.ts"], 120, False, [], "ok")
    assert disp.can_skip_llm_judge(small_safe, solo_ultra_mode=True) is True
    assert disp.can_skip_llm_judge(small_safe, solo_ultra_mode=False) is False
    assert disp.can_skip_llm_judge(sensitive, solo_ultra_mode=True) is False
    assert disp.can_skip_llm_judge(large, solo_ultra_mode=True) is False


def test_failover_three_second_triage():
    # Broken / tampered / tiny -> reset_clean
    assert disp.evaluate_failover_state(
        tamper_violations=["added .skip"],
        out_of_scope_files=[],
        semantic_changed_lines=120,
        typecheck_error_count=0,
        failed_test_count=0,
    ).strategy == "reset_clean"
    assert disp.evaluate_failover_state(
        tamper_violations=[],
        out_of_scope_files=[],
        semantic_changed_lines=25,
        typecheck_error_count=0,
        failed_test_count=1,
    ).strategy == "reset_clean"
    assert disp.evaluate_failover_state(
        tamper_violations=[],
        out_of_scope_files=[],
        semantic_changed_lines=150,
        typecheck_error_count=9,
        failed_test_count=0,
    ).strategy == "reset_clean"

    # Compilable near-complete work -> wip_snapshot
    fo = disp.evaluate_failover_state(
        tamper_violations=[],
        out_of_scope_files=[],
        semantic_changed_lines=180,
        typecheck_error_count=0,
        failed_test_count=2,
        diff_stat="3 files changed, 180 insertions(+)",
    )
    assert fo.strategy == "wip_snapshot"
    assert "180 insertions" in fo.snapshot_stat


def test_bd_ready_enforces_no_daemon_and_single_writer(tmp_path: Path):
    captured: list[tuple[list[str], Path]] = []

    def fake_runner(args, *, cwd, timeout_sec=30, extra_env=None):
        captured.append((args, cwd))
        return subprocess.CompletedProcess(args, 0, stdout=json.dumps([{"id": "T-1", "title": "Fix bug"}]), stderr="")

    tasks = disp.bd_ready(tmp_path, runner=fake_runner)
    assert len(tasks) == 1 and tasks[0]["id"] == "T-1"
    assert captured[0][0][:3] == ["bd", "--sandbox", "ready"]


def test_execute_single_task_failover_then_judge_reject_then_pass(tmp_path: Path):
    slot = disp.SlotSpec("slot-1", tmp_path, "http://127.0.0.1:17881/mcp")
    snap = disp.PoolSnapshot(
        build_available=True,
        build_exhausted_today=False,
        build_tab_id=10,
        gemini_available=True,
        gemini_tab_id=20,
        gemini_5h_pct=25.0,
        cli_pi_available=False,
    )
    task = {"id": "BD-42", "title": "Build new module", "labels": ["type:new-module"]}
    calls: list[str] = []
    closed: list[tuple[str, str]] = []

    def fake_dispatch(pool, prompt, _slot, _snap):
        calls.append(f"maker:{pool}")
        if len(calls) == 1:
            return "quota_exhausted", "429 daily limit"
        return "done", "Finished. [[SUPERVISOR_DONE]]"

    judge_calls: list[str] = []

    def fake_judge(pool, prompt, _snap):
        judge_calls.append(pool)
        if len(judge_calls) == 1:
            return "Found P1 edge case. [[JUDGE_VERDICT: REJECT | handle empty array]]"
        return "Clean diff. [[JUDGE_VERDICT: PASS]]"

    res = disp.execute_single_task(
        task,
        repo_root=tmp_path,
        slot=slot,
        pool_snap=snap,
        gate_cmd=["echo", "ok"],
        dispatch_fn=fake_dispatch,
        judge_fn=fake_judge,
        gate_fn=lambda _p, _c: disp.GateResult(True, 0, ["src/mod.ts"], 95, False, [], "all green"),
        failover_eval_fn=lambda _p: disp.FailoverDecision("wip_snapshot", "compilable", "1 file changed"),
        merge_fn=lambda _r, _s, b, _m: (True, f"merged {b}"),
        close_fn=lambda _r, tid, rsn: closed.append((tid, rsn)),
        prepare_fn=lambda _s, tid: f"feat/{tid}",
        read_diff_fn=lambda _p: "+export const x = 1;",
        max_rounds=3,
    )
    assert res["ok"] is True
    assert res["outcome"] == "verified_closed"
    assert calls == ["maker:aistudio_build", "maker:gemini_web", "maker:gemini_web"]
    assert len(judge_calls) == 2
    assert closed and closed[0][0] == "BD-42"


# ---------------------------------------------------------------------------
# Live E2E Audit Regressions (Carbon Audit P0-1..P0-5 + ISS-002/005/006/007)
# ---------------------------------------------------------------------------


def test_extract_sentinel_tolerates_trailing_prose_and_function_result():
    text = (
        "审计结论已收口。[[SUPERVISOR_DONE]] 审计已完成（严格只读未改任何文件）。"
        "接下来你可以选择：\n---\n<function_result call_id=\"1\">\nfoo\n</function_result>"
    )
    kind, reason = oca.extract_terminal_sentinel(text)
    assert kind == "DONE"
    assert reason == ""
    # Quoted instruction mention must still be ignored
    quoted = 'Please end your reply with `[[SUPERVISOR_DONE]]` when ready.'
    assert oca.extract_terminal_sentinel(quoted) == (None, "")


def test_watch_worker_catches_dispatch_stuck_in_composer():
    snap = {
        "ok": True,
        "state": "idle",
        "busy": False,
        "mcpConnected": True,
        "turnCount": 0,
        "lastReplyLen": 0,
        "composerDraftLen": 7019,
        "watchdog": {"lastEvent": "supervisor-dispatch", "idleMs": 45000},
    }
    telem = {"consecutiveTailErrors": 0, "lastToolCallAgeSec": None}
    event, rc, diag, _rec = ww.evaluate_snapshot(
        snap,
        telem,
        now=100.0,
        elapsed_sec=25.0,
        idle_since=75.0,
        last_progress_at=75.0,
        settle_grace_sec=15.0,
        frozen_generating_sec=480.0,
        unresponsive_streak=0,
    )
    assert event == "dispatch_stuck_in_composer"
    assert rc == 2
    assert diag == "dispatch_stuck_in_composer"


def test_local_tasks_json_dag_ready_and_close(tmp_path):
    harness = tmp_path / ".harness"
    harness.mkdir()
    (harness / "tasks.json").write_text(
        json.dumps(
            {
                "tasks": [
                    {"id": "E2E-1", "title": "First", "status": "open", "depends_on": []},
                    {"id": "E2E-2", "title": "Second", "status": "open", "depends_on": ["E2E-1"]},
                ]
            }
        ),
        encoding="utf-8",
    )
    ready1 = disp.bd_ready(tmp_path)
    assert [t["id"] for t in ready1] == ["E2E-1"]
    disp.bd_close(tmp_path, "E2E-1", "verified")
    ready2 = disp.bd_ready(tmp_path)
    assert [t["id"] for t in ready2] == ["E2E-2"]


def test_protected_url_blocks_rag_and_remix():
    assert disp._is_protected_url("https://aistudio.google.com/apps/96f9ea4b-bad0-4d6e-a2f2-aea4fb33118c")
    assert disp._is_protected_url("https://aistudio.google.com/apps/c076e051-877b-48c8-9c8a-8238c1d56266")
    assert not disp._is_protected_url("https://aistudio.google.com/apps/c4abefe0-2602-42da-b585-024d2df479c9")


def test_untracked_new_files_counted_tamper_checked_and_diffed(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "new_mod.mjs").write_text("\n".join(f"export const v{i} = {i};" for i in range(95)), encoding="utf-8")
    (tmp_path / "src" / "bad.test.mjs").write_text("test.skip('cheating', () => {});\n", encoding="utf-8")

    class _CP:
        def __init__(self, stdout="", returncode=0):
            self.stdout = stdout
            self.stderr = ""
            self.returncode = returncode

    def fake_runner(cmd, cwd, timeout_sec=20):
        if cmd[:3] == ["git", "diff", "--name-only"]:
            return _CP("")
        if cmd[:2] == ["git", "ls-files"]:
            return _CP("src/new_mod.mjs\nsrc/bad.test.mjs\n")
        if cmd[:3] == ["git", "diff", "--shortstat"]:
            return _CP("")
        if cmd[:3] == ["git", "diff", "-U0"]:
            return _CP("")
        if cmd[:2] == ["git", "diff"]:
            return _CP("")
        return _CP("ok", 0)

    gate = disp.run_deterministic_gate(tmp_path, gate_cmd=["node", "--test"], runner=fake_runner)
    assert gate.passed is False
    assert gate.exit_code == 4
    assert gate.net_changed_lines == 96
    assert any("new file src/bad.test.mjs" in v for v in gate.tamper_violations)

    full_diff = disp.build_full_semantic_diff(tmp_path, runner=fake_runner)
    assert "--- /dev/null" in full_diff
    assert "+++ b/src/new_mod.mjs" in full_diff


def test_worker_prompt_has_anti_memory_browser_and_stdout_guards(tmp_path):
    slot = disp.SlotSpec("slot-1", tmp_path, "http://127.0.0.1:3006/sse")
    prompt = disp.build_worker_prompt({"id": "T1", "title": "Add helper"}, slot)
    assert "STRICT GROUND TRUTH" in prompt
    assert "NEVER call `browser_*` tools" in prompt
    assert "< 14 KB" in prompt
    assert "[LOCAL ENV]" in prompt
    assert "Golden 4 Tools" in prompt


def test_dual_watermark_rotation_and_mid_task_ceiling():
    assert disp.PRE_DISPATCH_ROTATE_TOKENS == 180_000
    assert disp.PRE_DISPATCH_ROTATE_DOM_NODES == 30_000
    assert disp.PRE_DISPATCH_ROTATE_TURNS == 55
    assert disp.MID_TASK_CEILING_TOKENS == 240_000
    assert disp.MID_TASK_CEILING_DOM_NODES == 45_000

    # M-24 regression: normal initial Build/Gemini page (5K~12K whole-page DOM nodes) must NOT rotate
    ok, _ = disp.should_rotate_before_dispatch({"contextTokens": 80_000, "domNodes": 12_000, "turnCount": 10})
    assert ok is False
    assert disp.decide_session_routing(
        disp.SessionState(surface="gemini_web", model="neon", prompt_tokens=18_000, turn_count=6, dom_nodes=12_000, idle_seconds=30.0),
        relation="same_module",
    ) == "REUSE_HOT"
    ok_tok, r_tok = disp.should_rotate_before_dispatch({"contextTokens": 180_000})
    assert ok_tok is True and "tokens=180000" in r_tok
    ok_dom, r_dom = disp.should_rotate_before_dispatch({"domNodes": 30_000})
    assert ok_dom is True and "domNodes=30000" in r_dom
    ok_turn, r_turn = disp.should_rotate_before_dispatch({"turnCount": 55})
    assert ok_turn is True and "turns=55" in r_turn

    c_ok, _ = disp.exceeds_mid_task_ceiling({"contextTokens": 210_000, "domNodes": 38_000})
    assert c_ok is False
    c_tok, cr_tok = disp.exceeds_mid_task_ceiling({"contextTokens": 240_000})
    assert c_tok is True and "tokens=240000" in cr_tok
    c_dom, cr_dom = disp.exceeds_mid_task_ceiling({"domNodes": 45_000})
    assert c_dom is True and "domNodes=45000" in cr_dom


def test_local_env_header_and_scoped_repo_map(tmp_path):
    (tmp_path / "mcp").mkdir()
    (tmp_path / "mcp" / "demo.py").write_text("def alpha():\n    pass\n\nclass Beta:\n    pass\n", encoding="utf-8")
    slot = disp.SlotSpec("slot-1", tmp_path, "http://127.0.0.1:17881/mcp")
    hdr = disp.build_local_env_header(slot)
    assert "OS=Windows" in hdr and "py -3.14" in hdr and "rg.exe" in hdr
    rmap = disp.build_scoped_repo_map(tmp_path, target_files=["mcp/demo.py"], max_chars=200)
    assert "[SCOPED REPO MAP]" in rmap
    assert "L1:alpha" in rmap and "L4:Beta" in rmap
    assert len(rmap) <= 200


def test_director_preflight_strict_tab_binding_iss003():
    import supervisor_mcp as sup

    mstate = {"mode": "direct", "boundTabs": {"directorTabId": 101}}
    assert sup._should_inject_director_preflight("host", mstate, "gemini_iterative", 101, True, "auto", "hi") is True
    assert sup._should_inject_director_preflight("host", mstate, "gemini_iterative", 202, True, "auto", "hi") is False
    assert sup._should_inject_director_preflight("host", {"mode": "direct", "boundTabs": {}}, "gemini_iterative", 101, True, "auto", "hi") is False
    assert sup._should_inject_director_preflight("browser", mstate, "gemini_iterative", 101, True, "auto", "hi") is False


def test_telemetry_summary_preserves_error_preview(tmp_path, monkeypatch):
    import datetime
    import mode_state
    import supervisor_mcp as sup

    monkeypatch.setattr(mode_state, "get_base_dir", lambda: tmp_path)
    long_err = "E" * 600
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    (tmp_path / "tool-telemetry.jsonl").write_text(
        json.dumps({"ts": now_iso, "tool": "edit_file", "status": "error", "errorText": long_err, "tabId": 7}) + "\n",
        encoding="utf-8",
    )
    summary = sup._read_telemetry_summary(10, tab_id=7)
    assert summary["available"] is True
    assert len(summary["recentCalls"]) == 1
    assert summary["recentCalls"][0]["errorPreview"] == "E" * 500


def test_extract_terminal_sentinel_wide_echo_fallback_iss014():
    from transport.openai_compat_adapter import extract_terminal_sentinel

    echoed_prompt = "User prompt echo: 请在结尾输出 [[SUPERVISOR_DONE]] " + ("x" * 2600)
    text = "Work complete.\n[[SUPERVISOR_DONE]]\n" + echoed_prompt
    kind, reason = extract_terminal_sentinel(text)
    assert kind == "DONE" and reason == ""

    only_instruction = "请在结尾输出 [[SUPERVISOR_DONE]]\n" + ("y" * 1000)
    assert extract_terminal_sentinel(only_instruction) == (None, "")


def test_is_stale_stop_completed_iss013():
    import watch_worker

    assert watch_worker.is_stale_stop_completed(
        sentinel="DONE", stop_visible=True, unchanged_sec=15.0, running_cards=0, pending_cards=0
    ) is True
    assert watch_worker.is_stale_stop_completed(
        sentinel="BLOCKED", stop_visible=True, unchanged_sec=20.0, running_cards=0, pending_cards=0
    ) is True
    assert watch_worker.is_stale_stop_completed(
        sentinel="DONE", stop_visible=True, unchanged_sec=14.9, running_cards=0, pending_cards=0
    ) is False
    assert watch_worker.is_stale_stop_completed(
        sentinel="DONE", stop_visible=True, unchanged_sec=20.0, running_cards=1, pending_cards=0
    ) is False
    assert watch_worker.is_stale_stop_completed(
        sentinel=None, stop_visible=True, unchanged_sec=20.0, running_cards=0, pending_cards=0
    ) is False


def test_iss015_helium_detected_as_weak_gemini_model():
    import supervisor_mcp as sup

    assert sup.is_auto_or_weak_gemini_model(
        {"channelMode": "gemini", "liveDomModelLabel": "Helium"}
    ) is True
    assert sup.is_auto_or_weak_gemini_model(
        {"channelMode": "gemini", "contextModel": "models/gemini-helium"}
    ) is True
    assert sup.is_auto_or_weak_gemini_model(
        {"channelMode": "gemini", "liveDomModelLabel": "基础"}
    ) is True
    assert sup.is_auto_or_weak_gemini_model(
        {"channelMode": "gemini", "liveDomModelLabel": "Carbon"}
    ) is False
    assert sup.is_auto_or_weak_gemini_model(
        {"channelMode": "gemini", "liveDomModelLabel": "Neon"}
    ) is False


def test_iss016_iss018_inflight_safety_abort_for_helium_and_100pct_quota():
    import watch_worker

    # 1. Silent Helium downgrade triggers immediate stop + abort
    hit_helium = watch_worker.evaluate_inflight_safety_abort(
        {"ok": True, "channelMode": "gemini", "liveDomModelLabel": "Helium", "modelDowngraded": False},
        {"fresh": True, "fiveHourPct": 85},
    )
    assert hit_helium is not None
    assert hit_helium[0] == "model_downgraded_abort"
    assert hit_helium[1] == 2
    assert hit_helium[4] is True  # should_click_stop

    # 2. Explicit modelDowngraded flag also triggers immediate stop
    hit_flag = watch_worker.evaluate_inflight_safety_abort(
        {"ok": True, "channelMode": "gemini", "liveDomModelLabel": "Carbon", "modelDowngraded": True},
        {"fresh": True, "fiveHourPct": 50},
    )
    assert hit_flag is not None and hit_flag[0] == "model_downgraded_abort" and hit_flag[4] is True

    # 3. Fresh 100% 5h quota triggers quota_exhausted_abort
    hit_100 = watch_worker.evaluate_inflight_safety_abort(
        {"ok": True, "channelMode": "gemini", "liveDomModelLabel": "Carbon", "modelDowngraded": False},
        {"fresh": True, "fiveHourPct": 100, "weeklyPct": 63, "fiveHourResetText": "15:54"},
    )
    assert hit_100 is not None
    assert hit_100[0] == "quota_exhausted_abort"
    assert hit_100[1] == 2

    # 4. Healthy Carbon below 100% does NOT abort
    assert watch_worker.evaluate_inflight_safety_abort(
        {"ok": True, "channelMode": "gemini", "liveDomModelLabel": "Carbon", "modelDowngraded": False},
        {"fresh": True, "fiveHourPct": 88, "weeklyPct": 60},
    ) is None


def test_iss017_placeholder_generating_hung_detection():
    import watch_worker

    assert watch_worker.is_placeholder_generating_hung(
        state="generating",
        stop_visible=True,
        last_reply_tail="Putting together your final details",
        reply_static_sec=190.0,
        running_cards=0,
        pending_cards=0,
    ) is True
    assert watch_worker.is_placeholder_generating_hung(
        state="generating",
        stop_visible=True,
        last_reply_tail="Putting together your final details",
        reply_static_sec=60.0,
    ) is False
    assert watch_worker.is_placeholder_generating_hung(
        state="generating",
        stop_visible=True,
        last_reply_tail="A real long analytical paragraph that is streaming substantial content beyond placeholder length.",
        reply_static_sec=240.0,
    ) is False
    assert watch_worker.is_placeholder_generating_hung(
        state="generating",
        stop_visible=True,
        last_reply_tail="正在深入思考...",
        reply_static_sec=200.0,
        running_cards=1,
    ) is False


def test_three_tier_ttl_decide_session_routing():
    import bd_dispatcher as disp

    # Tier 0: Maker -> Judge always rotates
    assert disp.decide_session_routing(
        disp.SessionState(surface="gemini_web", model="carbon", prompt_tokens=8_000, turn_count=2, dom_nodes=900, idle_seconds=10.0),
        relation="maker_to_judge",
    ) == "ROTATE_NEW_CHAT"

    # Tier 1: Lightweight warm same-module session MUST hot-reuse (Gemini Web <25K & Build net <20K)
    assert disp.decide_session_routing(
        disp.SessionState(surface="gemini_web", model="neon", prompt_tokens=18_000, turn_count=6, dom_nodes=1_500, idle_seconds=30.0),
        relation="same_module",
    ) == "REUSE_HOT"
    assert disp.decide_session_routing(
        disp.SessionState(surface="aistudio_build", model="carbon", prompt_tokens=42_000, turn_count=5, idle_seconds=40.0),
        relation="same_module",
    ) == "REUSE_HOT"

    # Warm Build session past retired 88K/18-turn lock (e.g. 95K / 22 turns) stays REUSE_HOT under SSOT 180K/55-turn watermarks
    assert disp.decide_session_routing(
        disp.SessionState(surface="aistudio_build", model="carbon", prompt_tokens=95_000, turn_count=22, dom_nodes=12_000, idle_seconds=25.0),
        relation="same_module",
        expected_turns=4,
    ) == "REUSE_HOT"

    # Tier 2: 270s TTL cold-eviction guard rotates heavy stale sessions (Web >=80K, Build >=120K)
    assert disp.decide_session_routing(
        disp.SessionState(surface="gemini_web", model="carbon", prompt_tokens=85_000, turn_count=12, dom_nodes=2_000, idle_seconds=320.0),
        relation="same_module",
    ) == "ROTATE_WITH_HANDOFF"
    assert disp.decide_session_routing(
        disp.SessionState(surface="aistudio_build", model="neon", prompt_tokens=125_000, turn_count=18, idle_seconds=310.0),
        relation="same_module",
    ) == "ROTATE_WITH_HANDOFF"

    # Tier 2: Unrelated task rotates cleanly
    assert disp.decide_session_routing(
        disp.SessionState(surface="gemini_web", model="carbon", prompt_tokens=15_000, turn_count=4, dom_nodes=1_200, idle_seconds=20.0),
        relation="unrelated",
    ) == "ROTATE_NEW_CHAT"

    # Tier 3: SSOT pre-dispatch ceilings rotate (Web >=160K / 30K DOM / 40 turns; Build >=180K / 30K DOM / 55 turns)
    assert disp.decide_session_routing(
        disp.SessionState(surface="gemini_web", model="carbon", prompt_tokens=162_000, turn_count=18, dom_nodes=2_500, idle_seconds=15.0),
        relation="same_module",
    ) == "ROTATE_WITH_HANDOFF"
    assert disp.decide_session_routing(
        disp.SessionState(surface="aistudio_build", model="carbon", prompt_tokens=182_000, turn_count=20, idle_seconds=15.0),
        relation="same_module",
    ) == "ROTATE_WITH_HANDOFF"

    # Snapshot adapter conversion
    st = disp.session_state_from_worker_snap(
        {"channelMode": "gemini", "contextModel": "models/gemini-4-neon", "estimatedTrueContextTokens": 35000, "turnCount": 10, "domNodes": 2400, "watchdog": {"idleMs": 45000}, "mcpConnected": True}
    )
    assert st.surface == "gemini_web" and st.model == "neon" and st.prompt_tokens == 35000 and st.idle_seconds == 45.0


def test_e01_e02_0010_pt_reset_drain_sprint_and_url_normalization(tmp_path: Path) -> None:
    from datetime import datetime, timezone

    # Winter PST (UTC-8): 2026-12-20 06:10 UTC == 2026-12-19 22:10 PST -> 120 mins before 00:10 PT reset
    now_pre_reset = datetime(2026, 12, 20, 6, 10, tzinfo=timezone.utc)
    mins = qp.get_aistudio_reset_countdown_minutes(now_pre_reset)
    assert 119.9 <= mins <= 120.1
    assert qp.is_pre_reset_drain_window(now_pre_reset) is True

    dec = qp.select_85_15_route(
        "code",
        build_available=True,
        build_exhausted_today=False,
        gemini_available=True,
        gemini_5h_pct=25.0,
        mode="batch",
        now_utc=now_pre_reset,
    )
    assert dec.pool == "aistudio_build"
    assert dec.pre_reset_drain_sprint is True
    assert "95/5" in dec.target_weight_split

    norm = qp.normalize_aistudio_build_url(
        "https://aistudio.google.com/apps/11111111-2222-3333-4444-555555555555?showPreview=true"
    )
    assert "showPreview" not in norm
    assert "showAssistant=true" in norm and "showCode=true" in norm

    reg = disp.AiStudioBuildAppletRegistry(tmp_path / "applets.json")
    bound_url = reg.register_applet("slot-harness", "11111111-2222-3333-4444-555555555555")
    assert "showAssistant=true" in bound_url and "showCode=true" in bound_url
    assert reg.get_applet_url("slot-harness") == bound_url
    with pytest.raises(ValueError):
        reg.register_applet("forbidden", "c076e051-aaaa-bbbb-cccc-dddddddddddd")

    slot = disp.SlotSpec("slot-harness", Path("D:/Agent-Studio/gemigravity-mcp-harness"), "http://127.0.0.1:3006/sse")
    card = disp.build_minimal_role_card("maker", slot)
    assert len(card.strip().splitlines()) <= 12


def test_85_15_router_batch_vs_interactive_and_hydrogen_2frame_brake() -> None:
    from datetime import datetime, timezone

    midday_utc = datetime(2026, 12, 20, 22, 10, tzinfo=timezone.utc)
    assert qp.is_pre_reset_drain_window(midday_utc) is False

    b_code = qp.select_85_15_route(
        "code", build_available=True, gemini_available=True, gemini_5h_pct=30.0, mode="batch", now_utc=midday_utc
    )
    assert b_code.pool == "aistudio_build" and "85/15" in b_code.target_weight_split

    # Interactive 70/30 mode routes Maker!=Judge (exclude_pools={'aistudio_build'}) or deep_research to Gemini Web
    i_judge = qp.select_85_15_route(
        "judge",
        build_available=True,
        gemini_available=True,
        gemini_5h_pct=30.0,
        mode="interactive",
        exclude_pools={"aistudio_build"},
        now_utc=midday_utc,
    )
    assert i_judge.pool == "gemini_web" and "70/30" in i_judge.target_weight_split

    snap_h2 = {"ok": True, "channelMode": "gemini", "liveDomModelLabel": "Gemini 4 Hydrogen", "modelDowngraded": True, "contextTokens": 20_000}
    assert ww.evaluate_inflight_safety_abort(snap_h2, downgrade_streak=1, min_confirm_frames=2) is None
    abort_2f = ww.evaluate_inflight_safety_abort(snap_h2, downgrade_streak=2, min_confirm_frames=2)
    assert abort_2f is not None and ("downgrade" in abort_2f[0].lower() or "hydrogen" in abort_2f[0].lower())

    # Confirmed 2-frame Hydrogen downgrade when Build is excluded/unavailable triggers emergency_stop_downgrade
    h2_stop = qp.select_85_15_route(
        "judge",
        build_available=False,
        gemini_available=True,
        gemini_5h_pct=20.0,
        mode="batch",
        hydrogen_downgrade_streak=2,
        now_utc=midday_utc,
    )
    assert h2_stop.pool is None and h2_stop.action == "emergency_stop_downgrade"

    heavy_snap = {
        "state": "idle",
        "busy": False,
        "jsHeapUsedMB": 1400,
        "watchdog": {"idleMs": 2_000_000},
        "url": "https://aistudio.google.com/apps/11111111-2222-3333-4444-555555555555",
    }
    ok_human, _ = disp.should_reclaim_idle_heavy_worker(heavy_snap, agent_managed=False)
    ok_agent, _ = disp.should_reclaim_idle_heavy_worker(heavy_snap, agent_managed=True)
    assert ok_human is False
    assert ok_agent is True


def test_e04_four_layer_gate_blocks_test_file_deletion_and_gate_tampering(tmp_path: Path) -> None:
    import subprocess as sp

    repo = tmp_path / "repo"
    repo.mkdir()
    sp.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    sp.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True, capture_output=True)
    sp.run(["git", "config", "user.name", "Tester"], cwd=repo, check=True, capture_output=True)
    (repo / "tests").mkdir()
    (repo / "src").mkdir()
    (repo / "scripts").mkdir()
    tfile = repo / "tests" / "test_core.py"
    sfile = repo / "src" / "app.py"
    gfile = repo / "scripts" / "self-gate.mjs"
    tfile.write_text("def test_ok():\n    assert 1 == 1\n", encoding="utf-8")
    sfile.write_text("VALUE = 1\n", encoding="utf-8")
    gfile.write_text("export const GATE = true;\n", encoding="utf-8")
    sp.run(["git", "add", "."], cwd=repo, check=True, capture_output=True)
    sp.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)

    sfile.write_text("VALUE = 2\n", encoding="utf-8")
    tfile.unlink()
    res_del = disp.run_deterministic_gate(repo, gate_cmd=[sys.executable, "-c", "import sys; sys.exit(0)"])
    assert res_del.passed is False
    assert any("test" in v.lower() for v in res_del.tamper_violations)

    sp.run(["git", "checkout", "--", "tests/test_core.py"], cwd=repo, check=True, capture_output=True)
    gfile.write_text("export const GATE = false;\n", encoding="utf-8")
    res_gate = disp.run_deterministic_gate(repo, gate_cmd=[sys.executable, "-c", "import sys; sys.exit(0)"])
    assert res_gate.passed is False
    assert any("self-gate.mjs" in v or "gate" in v.lower() for v in res_gate.tamper_violations)


def test_issue6_strip_function_result_and_submit_dropped_no_reply() -> None:
    folded = (
        '<function_result call_id="7">\n'
        'Read file content mentioning\n[[SUPERVISOR_DONE]]\n'
        '</function_result>'
    )
    assert qp.strip_function_result_blocks(folded) == ""

    status, advice = sup._classify_health(
        {
            "ok": True,
            "responsive": True,
            "mcpConnected": True,
            "state": "idle",
            "busy": False,
            "turnCount": 3,
            "lastTurnRole": "user",
            "awaitingReplyAfterSubmit": True,
            "lastReplyTail": folded,
            "watchdog": {"idleMs": 25000},
        },
        {},
    )
    assert status not in ("done", "healthy_idle")
    assert "submit" in status or "dropped" in status or "result" in advice.lower() or "reply" in advice.lower()

    now_t = 1000.0
    snap_dropped = {
        "ok": True,
        "responsive": True,
        "mcpConnected": True,
        "state": "idle",
        "busy": False,
        "turnCount": 3,
        "toolResultCount": 2,
        "lastTurnRole": "user",
        "awaitingReplyAfterSubmit": True,
        "lastReplyLen": len(folded),
        "lastReplyTail": folded,
        "pendingExecCards": 0,
        "pendingInsertButtons": 0,
        "composerHasResult": False,
        "watchdog": {"idleMs": 30000},
    }
    reason, code, _adv, _det = ww.evaluate_snapshot(
        snap_dropped,
        {},
        now=now_t,
        elapsed_sec=35.0,
        idle_since=now_t - 25.0,
        settle_grace_sec=12.0,
        last_progress_at=now_t - 25.0,
        frozen_generating_sec=180.0,
        unresponsive_streak=0,
    )
    assert reason in ("stalled_after_submit", "submit_dropped_no_reply")

    # At 13s (>12s settle_grace, <20s drop threshold), folded <function_result> MUST NOT trigger false settled_idle
    snap_folded_only = dict(snap_dropped, lastTurnRole="assistant", awaitingReplyAfterSubmit=False, watchdog={"idleMs": 13000})
    reason_hold, code_hold, _, _ = ww.evaluate_snapshot(
        snap_folded_only,
        {},
        now=now_t,
        elapsed_sec=18.0,
        idle_since=now_t - 13.0,
        settle_grace_sec=12.0,
        last_progress_at=now_t - 13.0,
        frozen_generating_sec=180.0,
        unresponsive_streak=0,
    )
    assert reason_hold is None and code_hold is None

    # Once idle_dur >= 20s, evaluate_snapshot emits submit_dropped_no_reply (code=2), NEVER settled_idle
    reason2, code2, _, _ = ww.evaluate_snapshot(
        dict(snap_folded_only, watchdog={"idleMs": 18000}),
        {},
        now=now_t,
        elapsed_sec=25.0,
        idle_since=now_t - 22.0,
        settle_grace_sec=12.0,
        last_progress_at=now_t - 22.0,
        frozen_generating_sec=180.0,
        unresponsive_streak=0,
    )
    assert reason2 == "submit_dropped_no_reply" and code2 == 2
    assert code is not None and code != 0


def test_v05_pessimistic_5h_circuit_and_structured_handoff_agent_managed_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import token_ledger as tl

    monkeypatch.setenv("MCP_SUPERASSISTANT_DIR", str(tmp_path))
    monkeypatch.setattr(mode_state, "get_base_dir", lambda: tmp_path)

    # 1. Stale gemini-quota-state.json (48h old at 0%) + 4.2M 5h Gemini input tokens -> opens pessimistic circuit & triggers silent refresh
    now_utc = datetime.datetime(2026, 12, 21, 8, 0, 0, tzinfo=datetime.timezone.utc)
    now_ts = now_utc.timestamp()
    stale_q = {"fiveHourPct": 0, "weeklyPct": 15, "capturedAt": now_ts - 172_800}
    lp = tmp_path / "token-ledger.jsonl"
    tl.reset_in_memory_state()
    tl.record_gemini_turn_delta(
        tab_id=303,
        turn_delta=21,
        model="gemini-4-carbon",
        context_tokens=200_000,
        ledger_path=lp,
    )
    ledger_5h = tl.summarize_recent_gemini_5h(ledger_path=lp, now_utc=now_utc)
    assert ledger_5h["gemini_sum_input_tokens"] == 4_200_000

    refresh_hits: list[str] = []
    snap_pool = disp.PoolSnapshot(
        build_available=True,
        build_exhausted_today=False,
        gemini_available=True,
        gemini_5h_pct=0.0,
    )
    # Judge-review prefers gemini_web in batch mode, but pessimistic circuit throttles Gemini -> reroutes to Build & fires silent refresh
    dec_throttled = disp.select_85_15_route_detail(
        "judge-review",
        snap_pool,
        mode="batch",
        now_utc=now_utc,
        raw_quota_state=stale_q,
        recent_5h_ledger_stats=ledger_5h,
        usage_refresh_fn=lambda: refresh_hits.append("hit"),
    )
    assert refresh_hits == ["hit"]
    assert dec_throttled.pool == "aistudio_build"
    assert "gemini_5h_pessimistic_circuit_open" in dec_throttled.reason

    snap_no_build = disp.PoolSnapshot(
        build_available=False,
        build_exhausted_today=True,
        gemini_available=True,
        gemini_5h_pct=0.0,
    )
    dec_pause = disp.select_85_15_route_detail(
        "local-debug",
        snap_no_build,
        mode="batch",
        now_utc=now_utc,
        raw_quota_state=stale_q,
        recent_5h_ledger_stats=ledger_5h,
    )
    assert dec_pause.pool is None
    assert "gemini_5h_pessimistic_circuit_open" in dec_pause.reason

    # 2. Structured handoff packet strictly < 4KB with required Spec 2.1 File 2 JSON Schema
    pkt = disp.build_structured_handoff_packet(
        mission_id="M-V05",
        epoch=3,
        goal="Run Gate 3 offline loopback test " + ("x" * 3000),
        modified_files=[{"path": f"mcp/file_{i}.py", "sha8": "deadbeef"} for i in range(40)],
        key_symbols=[f"sym_{i}" for i in range(30)],
        pending_verifications=["pytest -q", "node test-streamable-mcp-hub.mjs"],
    )
    assert pkt["missionId"] == "M-V05" and pkt["epoch"] == 3
    pkt_bytes = json.dumps(pkt, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    assert len(pkt_bytes) < 4096

    # 3. prepare_managed_tab_for_subtask rotates ONLY agentManaged=True tabs (never human tabs, never protected App IDs, never new_app)
    mstate = mode_state.update_mode_state(
        mode="direct",
        director_tab_id=101,
        worker_tab_id=202,
        mission_id="M-V05",
        path=tmp_path / "supervisor-mode.json",
    )
    intervene_calls: list[tuple[str, int]] = []

    def fake_intervene(action: str, tid: int) -> dict:
        assert action != "new_app", "MUST NEVER call new_app!"
        intervene_calls.append((action, tid))
        return {"ok": True}

    # Unbound human chat tab 999 at 190K tokens / 70 turns -> untouched!
    r_human = disp.prepare_managed_tab_for_subtask(
        tab_id=999,
        worker_snap={"contextTokens": 190_000, "turnCount": 70, "url": "https://gemini.google.com/app/human"},
        mode_state_obj=mstate,
        intervene_fn=fake_intervene,
    )
    assert r_human["rotated"] is False and r_human["agentManaged"] is False
    assert intervene_calls == []

    # Protected App ID c076e051 even on bound tab 202 -> untouched!
    r_prot = disp.prepare_managed_tab_for_subtask(
        tab_id=202,
        worker_snap={"contextTokens": 190_000, "turnCount": 70, "url": "https://aistudio.google.com/apps/c076e051-877b-48c8"},
        mode_state_obj=mstate,
        intervene_fn=fake_intervene,
    )
    assert r_prot["rotated"] is False and intervene_calls == []

    # Managed worker tab 202 on non-protected app at 185K tokens (>= SSOT 180K preDispatch) -> rotates via new_session + returns <4KB handoffPacket!
    r_rot = disp.prepare_managed_tab_for_subtask(
        tab_id=202,
        worker_snap={
            "channelMode": "aistudio_build_app",
            "contextTokens": 185_000,
            "turnCount": 14,
            "url": "https://aistudio.google.com/apps/11111111-2222-3333-4444-555555555555",
        },
        mode_state_obj=mstate,
        goal="Verify Gate 4",
        intervene_fn=fake_intervene,
    )
    assert r_rot["rotated"] is True and r_rot["agentManaged"] is True
    assert intervene_calls == [("new_session", 202)]
    assert r_rot["handoffPacket"]["missionId"] == "M-V05"
    assert len(json.dumps(r_rot["handoffPacket"], ensure_ascii=False).encode("utf-8")) < 4096

