#!/usr/bin/env python3
"""Single-monitor Win32 stealth keep-alive engine for Chromium/Edge worker windows."""

from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from typing import Any

DEFAULT_STATE_PATH = Path(__file__).resolve().parent / "stealth-state.json"
DEFAULT_WATCH_KEYWORDS = "Google Gemini,Google AI Studio"
DEFAULT_FALLBACK_RECT = (120, 120, 1280, 900)  # (left, top, width, height)

SM_XVIRTUALSCREEN = 76
SM_CXVIRTUALSCREEN = 78

GWL_EXSTYLE = -20
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_APPWINDOW = 0x00040000
WS_EX_NOACTIVATE = 0x08000000

SW_HIDE = 0
SW_SHOWNOACTIVATE = 4
SW_RESTORE = 9

HWND_TOP = 0
HWND_BOTTOM = 1
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040
SWP_FRAMECHANGED = 0x0020
SWP_NOMOVE = 0x0002
SWP_NOSIZE = 0x0001
SWP_NOZORDER = 0x0004

EVENT_SYSTEM_FOREGROUND = 0x0003
EVENT_SYSTEM_MINIMIZESTART = 0x0016
WINEVENT_OUTOFCONTEXT = 0x0000
PM_REMOVE = 0x0001
OBJID_WINDOW = 0


class RECT(ctypes.Structure):
    _fields_ = [
        ("left", wintypes.LONG),
        ("top", wintypes.LONG),
        ("right", wintypes.LONG),
        ("bottom", wintypes.LONG),
    ]


class POINT(ctypes.Structure):
    _fields_ = [
        ("x", wintypes.LONG),
        ("y", wintypes.LONG),
    ]


class MSG(ctypes.Structure):
    _fields_ = [
        ("hwnd", wintypes.HWND),
        ("message", wintypes.UINT),
        ("wParam", wintypes.WPARAM),
        ("lParam", wintypes.LPARAM),
        ("time", wintypes.DWORD),
        ("pt", POINT),
    ]


WINEVENTPROC = ctypes.WINFUNCTYPE(
    None,
    wintypes.HANDLE,
    wintypes.DWORD,
    wintypes.HWND,
    wintypes.LONG,
    wintypes.LONG,
    wintypes.DWORD,
    wintypes.DWORD,
)


def _get_user32():
    u32 = ctypes.windll.user32
    u32.GetSystemMetrics.argtypes = [ctypes.c_int]
    u32.GetSystemMetrics.restype = ctypes.c_int
    u32.IsWindow.argtypes = [wintypes.HWND]
    u32.IsWindow.restype = wintypes.BOOL
    u32.IsIconic.argtypes = [wintypes.HWND]
    u32.IsIconic.restype = wintypes.BOOL
    u32.IsWindowVisible.argtypes = [wintypes.HWND]
    u32.IsWindowVisible.restype = wintypes.BOOL
    u32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    u32.GetWindowTextLengthW.restype = ctypes.c_int
    u32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u32.GetWindowTextW.restype = ctypes.c_int
    u32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u32.GetClassNameW.restype = ctypes.c_int
    u32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(RECT)]
    u32.GetWindowRect.restype = wintypes.BOOL
    u32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    u32.ShowWindow.restype = wintypes.BOOL
    u32.SetWindowPos.argtypes = [
        wintypes.HWND,
        wintypes.HWND,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_uint,
    ]
    u32.SetWindowPos.restype = wintypes.BOOL
    if hasattr(u32, "GetWindowLongPtrW"):
        u32.GetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int]
        u32.GetWindowLongPtrW.restype = ctypes.c_ssize_t
        u32.SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t]
        u32.SetWindowLongPtrW.restype = ctypes.c_ssize_t
    else:
        u32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
        u32.GetWindowLongW.restype = ctypes.c_long
        u32.SetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_long]
        u32.SetWindowLongW.restype = ctypes.c_long
    u32.SetWinEventHook.argtypes = [
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HMODULE,
        WINEVENTPROC,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
    ]
    u32.SetWinEventHook.restype = wintypes.HANDLE
    u32.UnhookWinEvent.argtypes = [wintypes.HANDLE]
    u32.UnhookWinEvent.restype = wintypes.BOOL
    u32.PeekMessageW.argtypes = [
        ctypes.POINTER(MSG),
        wintypes.HWND,
        wintypes.UINT,
        wintypes.UINT,
        wintypes.UINT,
    ]
    u32.PeekMessageW.restype = wintypes.BOOL
    u32.TranslateMessage.argtypes = [ctypes.POINTER(MSG)]
    u32.TranslateMessage.restype = wintypes.BOOL
    u32.DispatchMessageW.argtypes = [ctypes.POINTER(MSG)]
    u32.DispatchMessageW.restype = ctypes.c_ssize_t
    return u32


def _get_ex_style(u32: Any, hwnd: int) -> int:
    if hasattr(u32, "GetWindowLongPtrW"):
        return int(u32.GetWindowLongPtrW(hwnd, GWL_EXSTYLE))
    return int(u32.GetWindowLongW(hwnd, GWL_EXSTYLE))


def _set_ex_style(u32: Any, hwnd: int, style: int) -> int:
    if hasattr(u32, "SetWindowLongPtrW"):
        return int(u32.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style))
    return int(u32.SetWindowLongW(hwnd, GWL_EXSTYLE, style))


def compute_stealth_coords(
    virtual_left: int,
    width: int = 1280,
    virtual_right: int | None = None,
) -> tuple[int, int]:
    """Compute safe off-screen (x, y) coordinates avoiding Windows minimized zone (-32000)."""
    safe_width = max(int(width), 320)
    stealth_x = int(virtual_left) - max(safe_width + 400, 1800)
    if stealth_x <= -28000:
        right_edge = (
            int(virtual_right)
            if virtual_right is not None
            else max(0, int(virtual_left) + safe_width)
        )
        stealth_x = max(right_edge + 1800, 1800)
    return (stealth_x, 100)


def is_eligible_worker_window(
    class_name: str,
    title: str,
    keyword: str = "Gemini",
) -> bool:
    """Allow only Chrome_WidgetWin_1 matching any comma-separated keyword, hard-rejecting Antigravity IDE."""
    if class_name != "Chrome_WidgetWin_1":
        return False
    if not title or not keyword:
        return False
    title_lower = title.lower()
    if "antigravity" in title_lower:
        return False
    terms = [part.strip().lower() for part in str(keyword).split(",") if part.strip()]
    if not terms:
        return False
    return any(term in title_lower for term in terms)


def load_state(state_path: Path = DEFAULT_STATE_PATH) -> dict[str, Any]:
    if not state_path.exists():
        return {"windows": {}}
    try:
        data = json.loads(state_path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("windows"), dict):
            return data
    except (OSError, json.JSONDecodeError):
        pass
    return {"windows": {}}


def save_state(state: dict[str, Any], state_path: Path = DEFAULT_STATE_PATH) -> None:
    state_path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(state, ensure_ascii=False, indent=2) + "\n"
    fd, tmp_name = tempfile.mkstemp(
        dir=str(state_path.parent),
        prefix=".stealth-state-",
        suffix=".tmp",
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(payload)
        os.replace(tmp_name, state_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def get_window_info(u32: Any, hwnd: int) -> dict[str, Any]:
    length = u32.GetWindowTextLengthW(hwnd)
    title_buf = ctypes.create_unicode_buffer(length + 1)
    if length > 0:
        u32.GetWindowTextW(hwnd, title_buf, length + 1)
    cls_buf = ctypes.create_unicode_buffer(128)
    u32.GetClassNameW(hwnd, cls_buf, 128)
    rect = RECT()
    u32.GetWindowRect(hwnd, ctypes.byref(rect))
    ex_style = _get_ex_style(u32, hwnd)
    width = max(rect.right - rect.left, 0)
    height = max(rect.bottom - rect.top, 0)
    return {
        "hwnd": int(hwnd),
        "class_name": cls_buf.value,
        "title": title_buf.value,
        "rect": {
            "left": int(rect.left),
            "top": int(rect.top),
            "right": int(rect.right),
            "bottom": int(rect.bottom),
            "width": int(width),
            "height": int(height),
        },
        "ex_style": int(ex_style),
        "visible": bool(u32.IsWindowVisible(hwnd)),
        "iconic": bool(u32.IsIconic(hwnd)),
        "is_toolwindow": bool(ex_style & WS_EX_TOOLWINDOW),
    }


def enum_eligible_windows(
    u32: Any,
    keyword: str = "Gemini",
    hwnd_filter: int | None = None,
) -> list[dict[str, Any]]:
    if hwnd_filter is not None:
        if not u32.IsWindow(hwnd_filter):
            return []
        info = get_window_info(u32, hwnd_filter)
        if is_eligible_worker_window(info["class_name"], info["title"], keyword):
            return [info]
        return []

    found: list[dict[str, Any]] = []
    enum_proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    @enum_proc
    def _cb(hwnd: int, _lparam: int) -> bool:
        info = get_window_info(u32, hwnd)
        if is_eligible_worker_window(info["class_name"], info["title"], keyword):
            found.append(info)
        return True

    u32.EnumWindows(_cb, 0)
    return found


def compute_stealth_ex_style(ex_style: int) -> int:
    return (int(ex_style) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) & ~WS_EX_APPWINDOW


def compute_restored_ex_style(ex_style: int) -> int:
    return (int(ex_style) & ~(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)) | WS_EX_APPWINDOW


def run_status(
    keyword: str,
    hwnd_filter: int | None,
    state_path: Path,
) -> dict[str, Any]:
    u32 = _get_user32()
    virtual_left = int(u32.GetSystemMetrics(SM_XVIRTUALSCREEN))
    virtual_width = int(u32.GetSystemMetrics(SM_CXVIRTUALSCREEN))
    virtual_right = virtual_left + virtual_width
    windows = enum_eligible_windows(u32, keyword=keyword, hwnd_filter=hwnd_filter)
    state = load_state(state_path)
    saved_keys = set(state.get("windows", {}).keys())
    for w in windows:
        w["has_saved_state"] = str(w["hwnd"]) in saved_keys
    return {
        "ok": True,
        "action": "status",
        "keyword": keyword,
        "virtual_screen": {
            "left": virtual_left,
            "width": virtual_width,
            "right": virtual_right,
        },
        "count": len(windows),
        "windows": windows,
    }


def run_hide(
    keyword: str,
    hwnd_filter: int | None,
    dry_run: bool,
    state_path: Path,
) -> dict[str, Any]:
    u32 = _get_user32()
    virtual_left = int(u32.GetSystemMetrics(SM_XVIRTUALSCREEN))
    virtual_width = int(u32.GetSystemMetrics(SM_CXVIRTUALSCREEN))
    virtual_right = virtual_left + virtual_width
    windows = enum_eligible_windows(u32, keyword=keyword, hwnd_filter=hwnd_filter)
    state = load_state(state_path)
    results: list[dict[str, Any]] = []

    for w in windows:
        hwnd = w["hwnd"]
        rect = w["rect"]
        width = rect["width"] if rect["width"] > 0 else DEFAULT_FALLBACK_RECT[2]
        height = rect["height"] if rect["height"] > 0 else DEFAULT_FALLBACK_RECT[3]
        target_x, target_y = compute_stealth_coords(
            virtual_left=virtual_left,
            width=width,
            virtual_right=virtual_right,
        )
        target_ex_style = compute_stealth_ex_style(w["ex_style"])
        entry = {
            "hwnd": hwnd,
            "title": w["title"],
            "dry_run": dry_run,
            "original_rect": rect,
            "original_ex_style": w["ex_style"],
            "target_coords": {"x": target_x, "y": target_y, "width": width, "height": height},
            "target_ex_style": target_ex_style,
        }

        if not dry_run:
            key = str(hwnd)
            if key not in state["windows"]:
                state["windows"][key] = {
                    "hwnd": hwnd,
                    "title": w["title"],
                    "rect": rect,
                    "ex_style": w["ex_style"],
                }
                save_state(state, state_path)

            if u32.IsIconic(hwnd):
                u32.ShowWindow(hwnd, SW_SHOWNOACTIVATE)

            # Brief SW_HIDE (<20ms) only to force taskbar button removal, never persistent
            u32.ShowWindow(hwnd, SW_HIDE)
            _set_ex_style(u32, hwnd, target_ex_style)
            time.sleep(0.015)
            u32.ShowWindow(hwnd, SW_SHOWNOACTIVATE)

            u32.SetWindowPos(
                hwnd,
                HWND_BOTTOM,
                target_x,
                target_y,
                width,
                height,
                SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED,
            )
            u32.ShowWindow(hwnd, SW_SHOWNOACTIVATE)

        results.append(entry)

    return {
        "ok": True,
        "action": "hide",
        "dry_run": dry_run,
        "keyword": keyword,
        "virtual_screen": {
            "left": virtual_left,
            "width": virtual_width,
            "right": virtual_right,
        },
        "count": len(results),
        "results": results,
    }


def run_show(
    keyword: str,
    hwnd_filter: int | None,
    dry_run: bool,
    state_path: Path,
) -> dict[str, Any]:
    u32 = _get_user32()
    windows = enum_eligible_windows(u32, keyword=keyword, hwnd_filter=hwnd_filter)
    state = load_state(state_path)
    results: list[dict[str, Any]] = []
    state_changed = False

    for w in windows:
        hwnd = w["hwnd"]
        key = str(hwnd)
        saved = state.get("windows", {}).get(key)
        if saved and isinstance(saved.get("rect"), dict):
            r = saved["rect"]
            left = int(r.get("left", DEFAULT_FALLBACK_RECT[0]))
            top = int(r.get("top", DEFAULT_FALLBACK_RECT[1]))
            width = int(r.get("width", DEFAULT_FALLBACK_RECT[2])) or DEFAULT_FALLBACK_RECT[2]
            height = int(r.get("height", DEFAULT_FALLBACK_RECT[3])) or DEFAULT_FALLBACK_RECT[3]
            base_style = int(saved.get("ex_style", w["ex_style"]))
            used_fallback = False
        else:
            left, top, width, height = DEFAULT_FALLBACK_RECT
            base_style = w["ex_style"]
            used_fallback = True

        target_ex_style = compute_restored_ex_style(base_style)
        entry = {
            "hwnd": hwnd,
            "title": w["title"],
            "dry_run": dry_run,
            "used_fallback": used_fallback,
            "target_coords": {"x": left, "y": top, "width": width, "height": height},
            "target_ex_style": target_ex_style,
        }

        if not dry_run:
            u32.ShowWindow(hwnd, SW_HIDE)
            _set_ex_style(u32, hwnd, target_ex_style)
            time.sleep(0.015)
            u32.ShowWindow(hwnd, SW_SHOWNOACTIVATE)
            u32.SetWindowPos(
                hwnd,
                0,
                left,
                top,
                width,
                height,
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED,
            )
            u32.ShowWindow(hwnd, SW_RESTORE)
            if key in state.get("windows", {}):
                del state["windows"][key]
                state_changed = True

        results.append(entry)

    if state_changed and not dry_run:
        save_state(state, state_path)

    return {
        "ok": True,
        "action": "show",
        "dry_run": dry_run,
        "keyword": keyword,
        "count": len(results),
        "results": results,
    }


def _normalize_rect(rect: dict[str, Any] | tuple[int, int, int, int] | list[int]) -> tuple[int, int, int, int]:
    if isinstance(rect, dict):
        left = int(rect.get("left", DEFAULT_FALLBACK_RECT[0]))
        top = int(rect.get("top", DEFAULT_FALLBACK_RECT[1]))
        if "width" in rect and "height" in rect:
            width = int(rect["width"])
            height = int(rect["height"])
        else:
            width = int(rect.get("right", left + DEFAULT_FALLBACK_RECT[2])) - left
            height = int(rect.get("bottom", top + DEFAULT_FALLBACK_RECT[3])) - top
        return (left, top, width, height)
    left, top, width, height = rect
    return (int(left), int(top), int(width), int(height))


def _state_bucket(state_map: dict[str, Any]) -> dict[str, Any]:
    if "windows" in state_map and isinstance(state_map["windows"], dict):
        return state_map["windows"]
    return state_map


def handle_minimize_event(
    hwnd: int,
    rect: dict[str, Any] | tuple[int, int, int, int] | list[int],
    virtual_left: int,
    state_map: dict[str, Any],
    virtual_right: int | None = None,
) -> dict[str, Any]:
    """Pure handler for fake-minimize keep-alive: save normal rect, compute off-screen coords, keep taskbar style."""
    key = str(int(hwnd))
    bucket = _state_bucket(state_map)
    left, top, width, height = _normalize_rect(rect)

    existing = bucket.get(key)
    # Allow up to 64px Windows DWM invisible border overhang on left-edge/maximized monitors (e.g. -1543 vs -1536)
    on_screen_x = (
        left > -28000
        and left >= int(virtual_left) - 64
        and (left + width) > int(virtual_left)
        and (virtual_right is None or left < int(virtual_right))
    )
    if on_screen_x and width > 0 and height > 0:
        saved_rect = {
            "left": left,
            "top": top,
            "right": left + width,
            "bottom": top + height,
            "width": width,
            "height": height,
        }
        bucket[key] = {"hwnd": int(hwnd), "rect": saved_rect}
    elif isinstance(existing, dict) and isinstance(existing.get("rect"), dict):
        saved_rect = existing["rect"]
        width = int(saved_rect.get("width", DEFAULT_FALLBACK_RECT[2])) or DEFAULT_FALLBACK_RECT[2]
        height = int(saved_rect.get("height", DEFAULT_FALLBACK_RECT[3])) or DEFAULT_FALLBACK_RECT[3]
    else:
        fx, fy, fw, fh = DEFAULT_FALLBACK_RECT
        saved_rect = {
            "left": fx,
            "top": fy,
            "right": fx + fw,
            "bottom": fy + fh,
            "width": fw,
            "height": fh,
        }
        bucket[key] = {"hwnd": int(hwnd), "rect": saved_rect}
        width, height = fw, fh

    stealth_x, stealth_y = compute_stealth_coords(
        virtual_left=int(virtual_left),
        width=width,
        virtual_right=virtual_right,
    )
    return {
        "action": "stealth_minimize",
        "hwnd": int(hwnd),
        "saved_rect": saved_rect,
        "target_coords": {
            "x": stealth_x,
            "y": stealth_y,
            "width": width,
            "height": height,
        },
        "strip_appwindow": False,
        "show_cmd": SW_SHOWNOACTIVATE,
        "z_order": HWND_BOTTOM,
        "swp_flags": SWP_NOACTIVATE,
    }


def handle_foreground_event(
    hwnd: int,
    current_left: int,
    virtual_left: int,
    state_map: dict[str, Any],
    virtual_right: int | None = None,
) -> dict[str, Any]:
    """Pure handler for foreground restore: pull window back from off-screen zone, or noop if already on-screen."""
    # Allow Windows DWM invisible shadow border (-7..-16px) on left/right monitor edges without false-triggering restore
    offscreen_left = int(current_left) < int(virtual_left) - 100
    offscreen_right = virtual_right is not None and int(current_left) >= int(virtual_right) + 100
    if not (offscreen_left or offscreen_right):
        return {
            "action": "noop",
            "hwnd": int(hwnd),
        }

    key = str(int(hwnd))
    bucket = _state_bucket(state_map)
    saved = bucket.get(key)
    if isinstance(saved, dict) and isinstance(saved.get("rect"), dict):
        r = saved["rect"]
        orig_x = int(r.get("left", DEFAULT_FALLBACK_RECT[0]))
        orig_y = int(r.get("top", DEFAULT_FALLBACK_RECT[1]))
        orig_w = int(r.get("width", DEFAULT_FALLBACK_RECT[2])) or DEFAULT_FALLBACK_RECT[2]
        orig_h = int(r.get("height", DEFAULT_FALLBACK_RECT[3])) or DEFAULT_FALLBACK_RECT[3]
        used_fallback = False
    else:
        orig_x, orig_y, orig_w, orig_h = DEFAULT_FALLBACK_RECT
        used_fallback = True

    return {
        "action": "restore",
        "hwnd": int(hwnd),
        "used_fallback": used_fallback,
        "target_coords": {
            "x": orig_x,
            "y": orig_y,
            "width": orig_w,
            "height": orig_h,
        },
        "z_order": HWND_TOP,
        "swp_flags": SWP_SHOWWINDOW,
    }


def run_watch_minimize(
    keyword: str,
    hwnd_filter: int | None,
    state_path: Path,
    poll_ms: int = 250,
    max_seconds: float | None = None,
) -> dict[str, Any]:
    u32 = _get_user32()
    state = load_state(state_path)
    last_known_rects: dict[int, dict[str, int]] = {}
    minimized_handled = 0
    restored_handled = 0
    hooks: list[int] = []
    start_ts = time.monotonic()

    def _virtual_bounds() -> tuple[int, int]:
        v_left = int(u32.GetSystemMetrics(SM_XVIRTUALSCREEN))
        v_width = int(u32.GetSystemMetrics(SM_CXVIRTUALSCREEN))
        return v_left, v_left + v_width

    def _is_target(hwnd: int) -> dict[str, Any] | None:
        if not hwnd or not u32.IsWindow(hwnd):
            return None
        if hwnd_filter is not None and int(hwnd) != int(hwnd_filter):
            return None
        info = get_window_info(u32, hwnd)
        if not is_eligible_worker_window(info["class_name"], info["title"], keyword):
            return None
        return info

    def _apply_minimize(hwnd: int, info: dict[str, Any]) -> None:
        nonlocal minimized_handled
        v_left, v_right = _virtual_bounds()
        rect = info["rect"]
        if rect["left"] <= -28000 and hwnd in last_known_rects:
            rect = last_known_rects[hwnd]
        plan = handle_minimize_event(hwnd, rect, v_left, state, virtual_right=v_right)
        save_state(state, state_path)
        coords = plan["target_coords"]
        u32.ShowWindow(hwnd, SW_SHOWNOACTIVATE)
        u32.SetWindowPos(
            hwnd,
            HWND_BOTTOM,
            coords["x"],
            coords["y"],
            coords["width"],
            coords["height"],
            SWP_NOACTIVATE,
        )
        minimized_handled += 1

    def _apply_foreground(hwnd: int, info: dict[str, Any]) -> None:
        nonlocal restored_handled
        v_left, v_right = _virtual_bounds()
        plan = handle_foreground_event(
            hwnd,
            info["rect"]["left"],
            v_left,
            state,
            virtual_right=v_right,
        )
        if plan["action"] == "restore":
            coords = plan["target_coords"]
            u32.SetWindowPos(
                hwnd,
                HWND_TOP,
                coords["x"],
                coords["y"],
                coords["width"],
                coords["height"],
                SWP_SHOWWINDOW,
            )
            restored_handled += 1

    @WINEVENTPROC
    def _event_cb(
        _hook: int,
        event: int,
        hwnd: int,
        id_object: int,
        _id_child: int,
        _thread_id: int,
        _event_time: int,
    ) -> None:
        if id_object != OBJID_WINDOW or not hwnd:
            return
        info = _is_target(int(hwnd))
        if info is None:
            return
        if event == EVENT_SYSTEM_MINIMIZESTART:
            if info["iconic"] or info["rect"]["left"] <= -28000:
                _apply_minimize(int(hwnd), info)
            else:
                last_known_rects[int(hwnd)] = info["rect"]
                _apply_minimize(int(hwnd), info)
        elif event == EVENT_SYSTEM_FOREGROUND:
            _apply_foreground(int(hwnd), info)

    for ev in (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_FOREGROUND):
        h = u32.SetWinEventHook(ev, ev, 0, _event_cb, 0, 0, WINEVENT_OUTOFCONTEXT)
        if h:
            hooks.append(int(h))

    poll_interval = max(int(poll_ms), 25) / 1000.0
    next_poll = time.monotonic()
    msg = MSG()
    unhooked = 0

    try:
        while True:
            while u32.PeekMessageW(ctypes.byref(msg), 0, 0, 0, PM_REMOVE):
                u32.TranslateMessage(ctypes.byref(msg))
                u32.DispatchMessageW(ctypes.byref(msg))

            now = time.monotonic()
            if max_seconds is not None and (now - start_ts) >= max_seconds:
                break

            if now >= next_poll:
                v_left, _ = _virtual_bounds()
                for w in enum_eligible_windows(u32, keyword=keyword, hwnd_filter=hwnd_filter):
                    wh = w["hwnd"]
                    if w["iconic"]:
                        _apply_minimize(wh, w)
                    elif w["rect"]["left"] >= v_left - 64 and w["rect"]["width"] > 0:
                        last_known_rects[wh] = w["rect"]
                next_poll = now + poll_interval

            time.sleep(0.015)
    except KeyboardInterrupt:
        pass
    finally:
        for h in hooks:
            if u32.UnhookWinEvent(h):
                unhooked += 1

    elapsed = round(time.monotonic() - start_ts, 3)
    return {
        "ok": True,
        "action": "watch-minimize",
        "keyword": keyword,
        "hooks_installed": len(hooks),
        "hooks_unhooked": unhooked,
        "minimized_handled": minimized_handled,
        "restored_handled": restored_handled,
        "elapsed_seconds": elapsed,
        "count": minimized_handled + restored_handled,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Win32 single-monitor stealth keep-alive controller for Chromium/Edge workers.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    for cmd in ("status", "hide", "show"):
        sub = subparsers.add_parser(cmd)
        sub.add_argument("--keyword", default="Gemini", help="Window title keyword (default: Gemini)")
        sub.add_argument("--hwnd", type=int, default=None, help="Optional exact HWND")
        sub.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output")
        sub.add_argument(
            "--dry-run",
            action="store_true",
            help="Compute target coordinates and styles without modifying windows",
        )
        sub.add_argument(
            "--state-file",
            type=Path,
            default=DEFAULT_STATE_PATH,
            help="Optional path to stealth-state.json",
        )

    watch_sub = subparsers.add_parser("watch-minimize")
    watch_sub.add_argument(
        "--keyword",
        default=DEFAULT_WATCH_KEYWORDS,
        help=f"Comma-separated window title keywords (default: {DEFAULT_WATCH_KEYWORDS})",
    )
    watch_sub.add_argument("--hwnd", type=int, default=None, help="Optional exact HWND")
    watch_sub.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output")
    watch_sub.add_argument(
        "--state-file",
        type=Path,
        default=DEFAULT_STATE_PATH,
        help="Optional path to stealth-state.json",
    )
    watch_sub.add_argument(
        "--poll-ms",
        type=int,
        default=250,
        help="Fallback polling interval in milliseconds (default: 250)",
    )
    watch_sub.add_argument(
        "--max-seconds",
        type=float,
        default=None,
        help="Optional max runtime in seconds before graceful exit",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        reconf = getattr(stream, "reconfigure", None)
        if callable(reconf):
            try:
                reconf(encoding="utf-8", errors="replace")
            except Exception:
                pass
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "status":
        result = run_status(args.keyword, args.hwnd, args.state_file)
    elif args.command == "hide":
        result = run_hide(args.keyword, args.hwnd, args.dry_run, args.state_file)
    elif args.command == "show":
        result = run_show(args.keyword, args.hwnd, args.dry_run, args.state_file)
    elif args.command == "watch-minimize":
        result = run_watch_minimize(
            args.keyword,
            args.hwnd,
            args.state_file,
            poll_ms=args.poll_ms,
            max_seconds=args.max_seconds,
        )
    else:
        parser.error(f"Unknown command: {args.command}")
        return 2

    if args.as_json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"[{result['action']}] count={result['count']} keyword={result['keyword']}")
        for item in result.get("windows", result.get("results", [])):
            print(f"  hwnd={item['hwnd']} title={item['title']!r}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
