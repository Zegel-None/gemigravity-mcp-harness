# -*- coding: utf-8 -*-
"""Unit tests for web_dispatch_task attachment schema alignment and Gemini extension guard."""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

MCP_ROOT = Path(__file__).resolve().parent.parent / "mcp"
if str(MCP_ROOT) not in sys.path:
    sys.path.insert(0, str(MCP_ROOT))

import supervisor_mcp as sup  # noqa: E402


def _run_dispatch(args: dict, *, channel_mode: str = "gemini"):
    calls: list[tuple[str, dict]] = []

    def fake_rpc(action: str, **kwargs):
        calls.append((action, kwargs))
        if action == "inspect":
            return {
                "ok": True,
                "channelMode": channel_mode,
                "turnCount": 1,
                "liveDomModelLabel": "Gemini 4 Carbon",
                "contextModel": "carbon",
            }
        if action == "dispatch":
            files = kwargs.get("payload", {}).get("files") or []
            return {"ok": True, "inserted": True, "submitted": True, "attachedCount": len(files)}
        return {"ok": True}

    orig_rpc = sup._rpc
    orig_quota = sup.load_gemini_quota_state
    sup._rpc = fake_rpc
    sup.load_gemini_quota_state = lambda *a, **kw: {"available": False, "brakeState": "ok"}
    try:
        res = sup._handle_tool_call("web_dispatch_task", args)
    finally:
        sup._rpc = orig_rpc
        sup.load_gemini_quota_state = orig_quota
    return res, calls


def test_web_dispatch_task_attachment_schema_descriptions():
    tools = {t["name"]: t for t in sup.TOOLS}
    props = tools["web_dispatch_task"]["inputSchema"]["properties"]
    for key in ("file_paths", "media_paths"):
        desc = props[key]["description"]
        assert "Gemini Web" in desc
        assert ".md" in desc and ".pdf" in desc and ".json" in desc and ".csv" in desc
        assert ":3008" in desc and "AI Studio Build" in desc


def test_gemini_rejects_raw_code_attachments_before_dispatch():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        py_file = tmp / "worker.py"
        ts_file = tmp / "module.ts"
        md_file = tmp / "spec.md"
        py_file.write_text("print('hi')\n", encoding="utf-8")
        ts_file.write_text("export const x = 1;\n", encoding="utf-8")
        md_file.write_text("# Spec\nDetails\n", encoding="utf-8")

        # 1) Gemini Web rejects .py / .ts via file_paths or media_paths without firing dispatch RPC
        for param, bad_file in (("file_paths", py_file), ("media_paths", ts_file)):
            res, calls = _run_dispatch(
                {"tab_id": 101, "prompt": "Review file", param: [str(bad_file)], "wait_mode": "async"},
                channel_mode="gemini",
            )
            assert res["ok"] is False, res
            assert res["error"] == "unsupported_gemini_attachment_ext", res
            assert str(bad_file) in res["unsupportedFiles"]
            assert all(act != "dispatch" for act, _ in calls), calls

        # 2) Gemini Web allows .md native upload
        ok_gem, gem_calls = _run_dispatch(
            {"tab_id": 101, "prompt": "Audit spec", "file_paths": [str(md_file)], "wait_mode": "async"},
            channel_mode="gemini",
        )
        assert ok_gem["ok"] is True, ok_gem
        assert any(act == "dispatch" for act, _ in gem_calls)

        # 3) AI Studio Build continues to allow .py / .ts attachments
        ok_build, build_calls = _run_dispatch(
            {
                "tab_id": 202,
                "prompt": "Inspect code",
                "media_paths": [str(py_file), str(ts_file)],
                "wait_mode": "async",
            },
            channel_mode="aistudio_build_app",
        )
        assert ok_build["ok"] is True, ok_build
        disp_calls = [kw for act, kw in build_calls if act == "dispatch"]
        assert len(disp_calls) == 1 and len(disp_calls[0]["payload"]["files"]) == 2
