# -*- coding: utf-8 -*-
"""Stateless thin stdio-to-HTTP JSON-RPC proxy for resident bridge:17755 supervisor daemon."""

from __future__ import annotations

import concurrent.futures
import json
import os
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

_NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_STDOUT_LOCK = threading.Lock()


def _resolve_bridge_base(explicit_base: str | None = None) -> str:
    env_url = (
        os.environ.get("WEB_SUPERVISOR_BRIDGE_URL")
        or os.environ.get("WEB_SUPERVISOR_BRIDGE")
        or ""
    ).strip()
    if explicit_base and explicit_base.strip():
        return explicit_base.strip().rstrip("/")
    if env_url:
        return env_url.rstrip("/")
    host = (os.environ.get("ATP_BRIDGE_HOST") or "127.0.0.1").strip() or "127.0.0.1"
    port = (os.environ.get("ATP_BRIDGE_PORT") or "17755").strip() or "17755"
    return f"http://{host}:{port}"


def _read_bridge_token() -> str:
    custom = (os.environ.get("MCP_SUPERASSISTANT_DIR") or "").strip()
    base_dir = Path(custom).expanduser() if custom else (Path.home() / "mcp-superassistant")
    tok_file = base_dir / "supervisor-bridge.token"
    try:
        if tok_file.is_file():
            return tok_file.read_text(encoding="utf-8", errors="replace").strip()
    except Exception:
        pass
    return ""


def probe_bridge_daemon(bridge_base: str | None = None, timeout_sec: float = 0.8) -> bool:
    base = _resolve_bridge_base(bridge_base)
    req = urllib.request.Request(f"{base}/supervisor/health", method="GET")
    try:
        with _NO_PROXY_OPENER.open(req, timeout=timeout_sec) as resp:
            if int(getattr(resp, "status", 0) or 0) != 200:
                return False
            raw = resp.read().decode("utf-8", errors="replace").strip()
            if not raw:
                return True
            data = json.loads(raw)
            if isinstance(data, dict) and "residentSupervisorRpc" in data:
                return bool(data.get("residentSupervisorRpc"))
            return True
    except Exception:
        return False


is_resident_endpoint_ready = probe_bridge_daemon


def forward_rpc_to_bridge(
    msg: dict[str, Any],
    *,
    bridge_base: str | None = None,
    caller_role: str | None = None,
    timeout_sec: float = 135.0,
) -> tuple[bool, dict[str, Any] | None]:
    base = _resolve_bridge_base(bridge_base)
    tok = _read_bridge_token()
    caller = (caller_role or os.environ.get("WEB_SUPERVISOR_CALLER") or "host").strip().lower()
    raw = json.dumps(msg, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "X-Supervisor-Caller": "browser" if caller == "browser" else "host",
    }
    if tok:
        headers["X-Supervisor-Token"] = tok
    req = urllib.request.Request(f"{base}/mcp/supervisor-rpc", data=raw, headers=headers, method="POST")
    try:
        with _NO_PROXY_OPENER.open(req, timeout=timeout_sec) as resp:
            status = int(getattr(resp, "status", 0) or 0)
            if status == 204:
                return (True, None)
            body = resp.read().decode("utf-8", errors="replace").strip()
            return (True, json.loads(body) if body else None)
    except urllib.error.HTTPError:
        return (False, None)
    except Exception:
        return (False, None)


def _write_stdout_jsonrpc(payload: dict[str, Any]) -> None:
    line = (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    with _STDOUT_LOCK:
        sys.stdout.buffer.write(line)
        sys.stdout.buffer.flush()


def try_run_thin_proxy(bridge_base: str | None = None) -> bool:
    base = _resolve_bridge_base(bridge_base)
    if not probe_bridge_daemon(base):
        return False

    def _handle_one(rpc_msg: dict[str, Any]) -> None:
        ok, resp = forward_rpc_to_bridge(rpc_msg, bridge_base=base)
        if not ok:
            if rpc_msg.get("id") is None:
                return
            import supervisor_mcp as _local_sup

            resp = _local_sup.handle_jsonrpc_request(rpc_msg)
        if isinstance(resp, dict) and rpc_msg.get("id") is not None:
            _write_stdout_jsonrpc(resp)

    pool = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="sup-thin")
    try:
        for raw_line in sys.stdin.buffer:
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(msg, dict) or (msg.get("id") is None and "method" not in msg):
                continue
            method_name = str(msg.get("method") or "")
            if msg.get("id") is None or method_name in ("initialize", "tools/list", "ping"):
                _handle_one(msg)
            else:
                pool.submit(_handle_one, msg)
    finally:
        pool.shutdown(wait=True)
    return True


if __name__ == "__main__":
    if not try_run_thin_proxy():
        os.environ["SUPERVISOR_THIN_PROXY"] = "0"
        import supervisor_mcp

        supervisor_mcp.main()
