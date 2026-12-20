"""Unit & CLI smoke tests for toggle-stealth-worker.py."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import subprocess
import sys

SCRIPT_PATH = Path(__file__).resolve().parent / "toggle-stealth-worker.py"


def _load_module():
    spec = importlib.util.spec_from_file_location("toggle_stealth_worker", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


mod = _load_module()


def test_compute_stealth_coords_single_monitor():
    x, y = mod.compute_stealth_coords(0, 1280)
    assert x == -1800
    assert y == 100
    assert x > -28000
    assert x != -32000


def test_compute_stealth_coords_left_secondary_monitor():
    x, y = mod.compute_stealth_coords(-1920, 1280)
    assert x == -3720
    assert y == 100
    assert x > -28000
    assert x != -32000


def test_compute_stealth_coords_avoids_minimized_zone():
    x, y = mod.compute_stealth_coords(-27000, 1600, virtual_right=1920)
    assert x > 0
    assert x == 3720
    assert y == 100
    assert x != -32000

    x2, y2 = mod.compute_stealth_coords(-30000, 1280)
    assert x2 >= 1800
    assert y2 == 100
    assert x2 != -32000


def test_is_eligible_worker_window():
    assert mod.is_eligible_worker_window(
        "Chrome_WidgetWin_1", "Gemini - Personal - Microsoft Edge", "Gemini"
    )
    assert mod.is_eligible_worker_window(
        "Chrome_WidgetWin_1", "google gemini worker", "GEMINI"
    )
    assert not mod.is_eligible_worker_window(
        "Chrome_WidgetWin_1", "Antigravity - Gemini Workspace", "Gemini"
    )
    assert not mod.is_eligible_worker_window(
        "Chrome_WidgetWin_1", "antigravity IDE", "antigravity"
    )
    assert not mod.is_eligible_worker_window(
        "Notepad", "Gemini notes.txt", "Gemini"
    )
    assert not mod.is_eligible_worker_window(
        "Chrome_WidgetWin_1", "GitHub Dashboard", "Gemini"
    )


def test_state_roundtrip_atomic(tmp_path: Path):
    state_file = tmp_path / "stealth-state.json"
    assert mod.load_state(state_file) == {"windows": {}}

    sample = {
        "windows": {
            "123456": {
                "hwnd": 123456,
                "title": "Gemini - Edge",
                "rect": {"left": 100, "top": 80, "right": 1380, "bottom": 980, "width": 1280, "height": 900},
                "ex_style": 0x00040100,
            }
        }
    }
    mod.save_state(sample, state_file)
    loaded = mod.load_state(state_file)
    assert loaded == sample


def test_cli_status_and_hide_dry_run(tmp_path: Path):
    state_file = tmp_path / "stealth-state.json"

    proc_status = subprocess.run(
        [sys.executable, str(SCRIPT_PATH), "status", "--json", "--state-file", str(state_file)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    assert proc_status.returncode == 0, proc_status.stderr
    status_data = json.loads(proc_status.stdout)
    assert status_data["ok"] is True
    assert status_data["action"] == "status"
    assert isinstance(status_data["windows"], list)
    assert "virtual_screen" in status_data

    proc_hide = subprocess.run(
        [
            sys.executable,
            str(SCRIPT_PATH),
            "hide",
            "--dry-run",
            "--json",
            "--state-file",
            str(state_file),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    assert proc_hide.returncode == 0, proc_hide.stderr
    hide_data = json.loads(proc_hide.stdout)
    assert hide_data["ok"] is True
    assert hide_data["action"] == "hide"
    assert hide_data["dry_run"] is True
    assert isinstance(hide_data["results"], list)
    assert not state_file.exists()


def test_handle_minimize_event():
    state_map = {"windows": {}}
    rect = {"left": 150, "top": 90, "width": 1280, "height": 900}
    res = mod.handle_minimize_event(999001, rect, 0, state_map)

    assert res["action"] == "stealth_minimize"
    assert res["strip_appwindow"] is False
    assert res["show_cmd"] == mod.SW_SHOWNOACTIVATE
    assert res["z_order"] == mod.HWND_BOTTOM
    assert res["swp_flags"] == mod.SWP_NOACTIVATE
    assert res["target_coords"]["x"] < 0
    assert res["target_coords"]["x"] != -32000
    assert res["target_coords"]["x"] > -28000
    assert state_map["windows"]["999001"]["rect"]["left"] == 150
    assert state_map["windows"]["999001"]["rect"]["top"] == 90
    assert state_map["windows"]["999001"]["rect"]["width"] == 1280
    assert state_map["windows"]["999001"]["rect"]["height"] == 900


def test_handle_foreground_event():
    state_map = {
        "windows": {
            "999002": {
                "hwnd": 999002,
                "rect": {"left": 200, "top": 110, "width": 1400, "height": 880},
            }
        }
    }
    res_restore = mod.handle_foreground_event(999002, -1800, 0, state_map)
    assert res_restore["action"] == "restore"
    assert res_restore["used_fallback"] is False
    assert res_restore["target_coords"] == {"x": 200, "y": 110, "width": 1400, "height": 880}
    assert res_restore["z_order"] == mod.HWND_TOP
    assert res_restore["swp_flags"] == mod.SWP_SHOWWINDOW

    res_noop = mod.handle_foreground_event(999002, 200, 0, state_map)
    assert res_noop["action"] == "noop"

    res_fallback = mod.handle_foreground_event(999003, -2200, 0, state_map)
    assert res_fallback["action"] == "restore"
    assert res_fallback["used_fallback"] is True
    assert res_fallback["target_coords"] == {"x": 120, "y": 120, "width": 1280, "height": 900}


def test_cli_watch_minimize_graceful_exit(tmp_path: Path):
    state_file = tmp_path / "stealth-state.json"
    proc = subprocess.run(
        [
            sys.executable,
            str(SCRIPT_PATH),
            "watch-minimize",
            "--max-seconds",
            "0.5",
            "--json",
            "--state-file",
            str(state_file),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    assert "UnicodeEncodeError" not in proc.stderr
    data = json.loads(proc.stdout)
    assert data["ok"] is True
    assert data["action"] == "watch-minimize"
    assert data["hooks_installed"] == 2
    assert data["hooks_unhooked"] == 2
