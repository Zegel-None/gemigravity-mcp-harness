# -*- coding: utf-8 -*-
"""Unit tests for the web_intervene(select_model) MCP handler."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "mcp"
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import supervisor_mcp as sup  # noqa: E402


def _handle(args: dict):
    calls: list[tuple[str, dict]] = []

    def fake_rpc(action: str, **kwargs):
        calls.append((action, kwargs))
        return {"ok": True}

    original = sup._rpc
    sup._rpc = fake_rpc
    try:
        result = sup._handle_tool_call("web_intervene", args)
    finally:
        sup._rpc = original
    return result, calls


def main() -> int:
    tools = {tool["name"]: tool for tool in sup.TOOLS}
    schema = tools["web_intervene"]["inputSchema"]
    assert "select_model" in schema["properties"]["action"]["enum"]
    assert schema["properties"]["model"]["enum"] == ["neon", "carbon", "hydrogen"]

    for model in ("neon", "carbon", "hydrogen"):
        result, calls = _handle({"tab_id": 123, "action": "select_model", "model": model})
        assert result == {"ok": True}, result
        assert calls == [
            (
                "intervene",
                {
                    "tab_id": 123,
                    "payload": {"interveneAction": "select_model", "model": model},
                    "timeout_sec": 45.0,
                },
            )
        ], calls

    result, calls = _handle({"tab_id": 123, "action": "select_model", "model": "oxygen"})
    assert result["ok"] is False and result["error"] == "invalid_model", result
    assert calls == []

    result, calls = _handle({"tab_id": 123, "action": "select_model"})
    assert result["ok"] is False and result["error"] == "invalid_model", result
    assert calls == []

    # Gemini Web mechanical Task/Chat work-mode selection (zero Computer Use)
    assert "select_gemini_mode" in schema["properties"]["action"]["enum"]
    assert schema["properties"]["gemini_mode"]["enum"] == ["task", "chat"]
    assert tools["web_dispatch_task"]["inputSchema"]["properties"]["gemini_mode"]["default"] == "task"
    assert tools["web_subagent"]["inputSchema"]["properties"]["gemini_mode"]["default"] == "task"

    for gmode in ("task", "chat"):
        result, calls = _handle({"tab_id": 123, "action": "select_gemini_mode", "gemini_mode": gmode})
        assert result == {"ok": True}, result
        assert calls == [
            (
                "intervene",
                {
                    "tab_id": 123,
                    "payload": {"interveneAction": "select_gemini_mode", "geminiMode": gmode},
                    "timeout_sec": 20.0,
                },
            )
        ], calls

    result, calls = _handle({"tab_id": 123, "action": "select_gemini_mode", "gemini_mode": "invalid"})
    assert result["ok"] is False and result["error"] == "invalid_gemini_mode", result
    assert calls == []

    # Default web_dispatch_task on Gemini Web injects geminiMode='task' into dispatch payload
    dispatch_calls: list[tuple[str, dict]] = []

    def fake_dispatch_rpc(action: str, **kwargs):
        dispatch_calls.append((action, kwargs))
        if action == "inspect":
            return {
                "ok": True,
                "channelMode": "gemini",
                "state": "idle",
                "turnCount": 0,
                "liveDomModelLabel": "Carbon",
                "contextModel": "Carbon",
                "composerDraftLen": 0,
            }
        return {"ok": True, "inserted": True, "submitted": True, "geminiWorkMode": "task"}

    orig_rpc = sup._rpc
    orig_quota = sup.load_gemini_quota_state
    sup._rpc = fake_dispatch_rpc
    sup.load_gemini_quota_state = lambda: {"brakeState": "ok", "fiveHourPct": 0}
    try:
        disp_res = sup._handle_tool_call(
            "web_dispatch_task",
            {"tab_id": 123, "prompt": "Audit repo", "wait_mode": "async"},
        )
    finally:
        sup._rpc = orig_rpc
        sup.load_gemini_quota_state = orig_quota

    assert disp_res["ok"] is True, disp_res
    sent_dispatch = [kw for act, kw in dispatch_calls if act == "dispatch"]
    assert len(sent_dispatch) == 1 and sent_dispatch[0]["payload"]["geminiMode"] == "task", dispatch_calls

    # Fail-closed weak-model guard: cooldown_after_recent_failure / auto_restore_model=False / quota-blocked Helium must NEVER silently dispatch
    weak_calls: list[tuple[str, dict]] = []

    def fake_weak_rpc(action: str, **kwargs):
        weak_calls.append((action, kwargs))
        if action == "inspect":
            return {
                "ok": True,
                "channelMode": "gemini",
                "state": "idle",
                "turnCount": 0,
                "liveDomModelLabel": "基础 4 Helium",
                "contextModel": "gemini-auto-downgraded",
                "modelDowngraded": True,
                "composerDraftLen": 0,
            }
        return {"ok": True, "inserted": True, "submitted": True}

    orig_rpc = sup._rpc
    orig_quota = sup.load_gemini_quota_state
    orig_restore = sup.attempt_auto_restore_gemini_model
    sup._rpc = fake_weak_rpc
    sup.load_gemini_quota_state = lambda: {"brakeState": "ok", "fiveHourPct": 0}
    sup.attempt_auto_restore_gemini_model = lambda *_a, **_kw: {
        "attempted": False,
        "restored": False,
        "reason": "cooldown_after_recent_failure",
    }
    try:
        r_cd = sup._handle_tool_call(
            "web_dispatch_task",
            {"tab_id": 123, "prompt": "Audit repo", "wait_mode": "async"},
        )
        assert r_cd["ok"] is False and r_cd["error"] == "gemini_weak_model_restore_failed", r_cd

        r_explicit_prof = sup._handle_tool_call(
            "web_dispatch_task",
            {
                "tab_id": 123,
                "prompt": "Audit repo",
                "profile": "gemini_iterative",
                "inject_instructions": "never",
                "auto_restore_model": False,
                "wait_mode": "async",
            },
        )
        assert r_explicit_prof["ok"] is False and r_explicit_prof["error"] == "gemini_weak_model_restore_failed", r_explicit_prof

        r_nudge_weak = sup._handle_tool_call(
            "web_intervene",
            {"tab_id": 123, "action": "nudge", "message": "继续"},
        )
        assert r_nudge_weak["ok"] is False and r_nudge_weak["error"] == "gemini_weak_model_restore_failed", r_nudge_weak

        # Negative case: inject_instructions='never' or 'always' on nudge MUST STILL fail closed on weak Helium
        for inj_flag in ("never", "always"):
            r_nudge_inj = sup._handle_tool_call(
                "web_intervene",
                {"tab_id": 123, "action": "nudge", "message": "继续", "inject_instructions": inj_flag},
            )
            assert r_nudge_inj["ok"] is False and r_nudge_inj["error"] == "gemini_weak_model_restore_failed", (
                inj_flag,
                r_nudge_inj,
            )
        assert all(act != "dispatch" for act, _ in weak_calls), weak_calls
    finally:
        sup._rpc = orig_rpc
        sup.load_gemini_quota_state = orig_quota
        sup.attempt_auto_restore_gemini_model = orig_restore

    # Fail-closed subagent spawn rollback: failed select_model on Carbon/Neon or failed dispatch must close & unregister slot
    import os
    import tempfile
    import mode_state

    orig_env_mf = os.environ.get("WEB_SUPERVISOR_MODE_FILE")
    orig_rpc2 = sup._rpc
    try:
        with tempfile.TemporaryDirectory() as tmp_sub:
            sf_sub = Path(tmp_sub) / "supervisor-mode.json"
            os.environ["WEB_SUPERVISOR_MODE_FILE"] = str(sf_sub)
            mode_state.update_mode_state(mode="direct", director_tab_id=101, worker_tab_id=202, path=sf_sub)
            closed_tabs: list[int] = []

            def fake_sub_fail_model(action: str, tab_id: int | None = None, payload=None, timeout_sec: float = 25.0):
                if action == "open_worker":
                    return {"ok": True, "tabId": 701}
                if action == "inspect":
                    return {"ok": True, "state": "idle", "channelMode": "gemini"}
                if action == "intervene":
                    return {"ok": False, "error": "model_option_disabled", "model": "carbon"}
                if action == "close_worker":
                    if tab_id is not None:
                        closed_tabs.append(int(tab_id))
                    return {"ok": True}
                return {"ok": True}

            sup._rpc = fake_sub_fail_model
            sub_res = sup._handle_tool_call(
                "web_subagent",
                {"action": "spawn", "role": "auditor", "model": "carbon", "prompt": "Audit diff"},
            )
            assert sub_res["ok"] is False and sub_res["error"] == "gemini_weak_model_restore_failed", sub_res
            assert sub_res.get("rolledBack") is True
            assert 701 in closed_tabs
            assert 701 not in mode_state.get_subagent_tab_ids(mode_state.load_mode_state(sf_sub))
    finally:
        sup._rpc = orig_rpc2
        if orig_env_mf is None:
            os.environ.pop("WEB_SUPERVISOR_MODE_FILE", None)
        else:
            os.environ["WEB_SUPERVISOR_MODE_FILE"] = orig_env_mf

    print("MODEL_SELECTION_TESTS_OK")
    return 0


def test_model_selection_suite():
    import importlib.util
    import pathlib
    import subprocess
    py315 = pathlib.Path(r"C:\Python315\python.exe")
    if importlib.util.find_spec("tiktoken") is None and py315.is_file():
        r = subprocess.run([str(py315), str(pathlib.Path(__file__).resolve())], capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r.returncode == 0, r.stdout + r.stderr
    else:
        assert main() == 0


if __name__ == "__main__":
    raise SystemExit(main())
