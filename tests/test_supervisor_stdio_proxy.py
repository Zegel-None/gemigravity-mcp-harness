# -*- coding: utf-8 -*-
"""Gate 4 tests for thin stdio-to-HTTP supervisor_stdio_proxy.py & zero cold-start daemonization."""

from __future__ import annotations

import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
MCP_DIR = ROOT / "mcp"
if str(MCP_DIR) not in sys.path:
    sys.path.insert(0, str(MCP_DIR))

import supervisor_mcp as sup  # noqa: E402
import supervisor_stdio_proxy as thin_proxy  # noqa: E402


class _ResidentBridgeHandler(http.server.BaseHTTPRequestHandler):
    expected_token = "test-bridge-secret-token"
    rpc_calls = 0

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _send_json(self, status: int, obj: Any) -> None:
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:  # noqa: N802
        if self.path.startswith("/supervisor/health"):
            self._send_json(200, {"ok": True, "residentSupervisorRpc": True})
            return
        self._send_json(404, {"ok": False})

    def do_POST(self) -> None:  # noqa: N802
        if not self.path.startswith("/mcp/supervisor-rpc"):
            self._send_json(404, {"ok": False})
            return
        tok = (self.headers.get("X-Supervisor-Token") or "").strip()
        if tok != self.expected_token:
            self._send_json(403, {"ok": False, "error": "forbidden_invalid_supervisor_token"})
            return
        length = int(self.headers.get("Content-Length") or "0")
        body = json.loads(self.rfile.read(length).decode("utf-8"))
        caller_hdr = (self.headers.get("X-Supervisor-Caller") or "host").strip().lower()
        type(self).rpc_calls += 1
        resp = sup.handle_jsonrpc_request(body, caller_role=caller_hdr)
        if resp is None:
            self.send_response(204)
            self.end_headers()
            return
        self._send_json(200, resp)


def test_thin_stdio_proxy_eliminates_cold_start_storm_and_preserves_caller_isolation() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        (tmp_path / "supervisor-bridge.token").write_text("test-bridge-secret-token\n", encoding="utf-8")
        (tmp_path / "supervisor-mode.json").write_text(
            json.dumps({"mode": "direct", "boundTabs": {"directorTabId": 101, "workerTabId": 202}}),
            encoding="utf-8",
        )
        log_file = tmp_path / "web-supervisor-mcp.log"

        prev_dir = os.environ.get("MCP_SUPERASSISTANT_DIR")
        os.environ["MCP_SUPERASSISTANT_DIR"] = str(tmp_path)
        _ResidentBridgeHandler.rpc_calls = 0
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _ResidentBridgeHandler)
        port = httpd.server_address[1]
        base_url = f"http://127.0.0.1:{port}"
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()

        try:
            stdin_payload = (
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}},
                    }
                )
                + "\n"
                + json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}})
                + "\n"
                + json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}})
                + "\n"
            )

            # Run 5 consecutive CLI subprocess invocations of supervisor_mcp.py with SUPERVISOR_THIN_PROXY=1
            # Even with a bogus HTTP_PROXY set (simulating Clash 127.0.0.1:7897), loopback ProxyHandler({}) must bypass it!
            for idx in range(5):
                env = dict(os.environ)
                env["MCP_SUPERASSISTANT_DIR"] = str(tmp_path)
                env["WEB_SUPERVISOR_BRIDGE"] = base_url
                env["SUPERVISOR_THIN_PROXY"] = "1"
                env["WEB_SUPERVISOR_CALLER"] = "browser" if idx % 2 == 1 else "host"
                env["HTTP_PROXY"] = "http://127.0.0.1:1"
                env["HTTPS_PROXY"] = "http://127.0.0.1:1"

                proc = subprocess.run(
                    [sys.executable, str(MCP_DIR / "supervisor_mcp.py")],
                    input=stdin_payload,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    env=env,
                    timeout=15,
                    check=False,
                )
                assert proc.returncode == 0, f"Run #{idx + 1} failed: {proc.stderr}"
                lines = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
                assert len(lines) == 2, lines
                assert lines[0]["id"] == 1 and "protocolVersion" in lines[0]["result"]
                tools = [t["name"] for t in lines[1]["result"]["tools"]]
                if idx % 2 == 1:
                    # Browser caller least-privilege schema filtering preserved!
                    assert "web_open_worker" not in tools
                    assert "web_list_workers" in tools
                else:
                    assert "web_open_worker" in tools

            assert _ResidentBridgeHandler.rpc_calls == 15  # 5 runs * 3 messages each

            # Zero cold-start storm verification: web-supervisor-mcp.log must have ZERO "supervisor_mcp.py ... started" lines!
            log_text = log_file.read_text(encoding="utf-8") if log_file.exists() else ""
            cold_starts = [
                ln for ln in log_text.splitlines() if "supervisor_mcp.py" in ln and "started" in ln
            ]
            assert len(cold_starts) == 0, f"Expected 0 cold starts across 5 invocations, got: {cold_starts}"
        finally:
            if prev_dir is None:
                os.environ.pop("MCP_SUPERASSISTANT_DIR", None)
            else:
                os.environ["MCP_SUPERASSISTANT_DIR"] = prev_dir
            httpd.shutdown()
            httpd.server_close()


def test_thin_stdio_proxy_returns_false_cleanly_when_bridge_offline() -> None:
    # When :17755 is unreachable, is_resident_endpoint_ready returns False in <1.5s so supervisor_mcp falls back locally
    assert thin_proxy.is_resident_endpoint_ready("http://127.0.0.1:1", timeout_sec=0.3) is False


if __name__ == "__main__":
    test_thin_stdio_proxy_eliminates_cold_start_storm_and_preserves_caller_isolation()
    test_thin_stdio_proxy_returns_false_cleanly_when_bridge_offline()
    print("ALL SUPERVISOR STDIO PROXY TESTS PASSED (2/2)!")
