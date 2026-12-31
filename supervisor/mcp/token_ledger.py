# -*- coding: utf-8 -*-
"""Unified zero-dependency Token Consumption Counter & JSONL Ledger.

Tracks every model turn (uncached input, cached input, thoughts/thinking, visible output,
tool-call prompt tokens, estimated USD cost) and every MCP tool call (argument output tokens,
response input tokens, dedup saved tokens) into `<MCP_SUPERASSISTANT_DIR>/token-ledger.jsonl`.

Pure Python standard library, 0 GPU VRAM, thread-safe, fail-safe.
"""

from __future__ import annotations

import json
import math
import os
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

# Official per-1M-token USD pricing table (verified from Gemini API / AIStudio2API pricing.go).
# Output price includes thinking/reasoning tokens.
# Tuple format: (input, cached_input, output, long_input, long_cached, long_output)
# When long_* is 0.0, the same base rates apply (or model uses flat tiering).
try:
    if __package__:
        from . import harness_policy as _harness_policy  # ty: ignore[import-not-found]
    else:
        import harness_policy as _harness_policy
except ImportError:
    try:
        import harness_policy as _harness_policy
    except ImportError:
        _harness_policy = None  # type: ignore[assignment]

if _harness_policy is not None:
    _POLICY = _harness_policy.load_harness_policy()
    LONG_CONTEXT_THRESHOLD = int(
        _POLICY.get("pricingAndCache", {}).get("longContextThresholdTokens", 200_000)
    )
    HARD_ROTATE_TOKENS = int(
        _POLICY.get("sessionRotation", {}).get("contextTokens", {}).get("hardRotate", 340_000)
    )
else:
    LONG_CONTEXT_THRESHOLD = 200_000
    HARD_ROTATE_TOKENS = 340_000

MODEL_PRICING_PER_M: dict[str, tuple[float, float, float, float, float, float]] = {
    "gemini-4-carbon": (4.0, 0.20, 20.0, 0.0, 0.0, 0.0),
    "gemini-4-argon": (4.0, 0.20, 20.0, 0.0, 0.0, 0.0),
    "gemini-4-neon": (3.0, 0.15, 15.0, 0.0, 0.0, 0.0),
    "gemini-4-hydrogen": (1.50, 0.075, 7.50, 0.0, 0.0, 0.0),
    "gemini-3.8-flash": (0.75, 0.075, 3.75, 0.0, 0.0, 0.0),
    "gemini-3.7-flash": (0.75, 0.075, 3.75, 0.0, 0.0, 0.0),
    "gemini-3.6-flash": (0.75, 0.075, 3.75, 0.0, 0.0, 0.0),
    "gemini-3.5-flash": (1.50, 0.15, 9.0, 0.0, 0.0, 0.0),
    "gemini-3.5-flash-lite": (0.30, 0.03, 2.50, 0.0, 0.0, 0.0),
    "gemini-3.1-pro-preview": (2.0, 0.20, 12.0, 4.0, 0.40, 18.0),
    "gemini-3.1-pro-preview-customtools": (2.0, 0.20, 12.0, 4.0, 0.40, 18.0),
    "gemini-3.1-flash-lite": (0.25, 0.025, 1.50, 0.0, 0.0, 0.0),
    "gemini-3-flash-preview": (0.50, 0.05, 3.0, 0.0, 0.0, 0.0),
    "gemini-2.5-pro": (1.25, 0.125, 10.0, 2.50, 0.25, 15.0),
    "gemini-2.5-flash": (0.30, 0.03, 2.50, 0.0, 0.0, 0.0),
    "gemini-2.5-flash-lite": (0.10, 0.01, 0.40, 0.0, 0.0, 0.0),
}

_LEDGER_LOCK = threading.Lock()
_UID_SEQ = 0
TOKEN_LEDGER_MAX_BYTES = int(os.environ.get("TOKEN_LEDGER_MAX_BYTES", str(10 * 1024 * 1024)) or str(10 * 1024 * 1024))
MAX_SINCE_MIN = 3650 * 24 * 60  # 10 years cap prevents timedelta OverflowError on inf / 1e20
# Deduplicate / correlate `(tab_id, stream_id)` and `(tab_id, last_exact_sig)` in memory so
# a `completed` event followed later by `refreshHistoryReadOnly` `usage_update` (or a lagging
# replay of the previous turn's history tuple) never double-counts.
_LAST_TURN_BY_TAB: dict[int, dict[str, Any]] = {}


def _next_uid_seq() -> int:
    global _UID_SEQ
    _UID_SEQ += 1
    return _UID_SEQ


def _parse_iso_utc(raw: str) -> datetime | None:
    s = str(raw or "").strip()
    if not s:
        return None
    try:
        if s.endswith(("Z", "z")):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def get_ledger_path() -> Path:
    base_raw = (os.environ.get("MCP_SUPERASSISTANT_DIR") or "").strip()
    base = Path(base_raw).expanduser() if base_raw else (Path.home() / "mcp-superassistant")
    return base / "token-ledger.jsonl"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


_HEARTBEAT_X_RE = re.compile(r"_x(\d+)$")


def _normalize_model_id(model: str) -> str:
    m = " ".join(str(model or "").strip().lower().split())
    if not m:
        return ""
    while m.startswith("models/"):
        m = m[7:].strip()
    if "/" in m:
        m = m.rsplit("/", 1)[-1].strip()
    if "carbon" in m and not m.startswith("gemini-4-carbon"):
        return "gemini-4-carbon"
    if "argon" in m and not m.startswith("gemini-4-argon"):
        return "gemini-4-argon"
    if "neon" in m and not m.startswith("gemini-4-neon"):
        return "gemini-4-neon"
    if "hydrogen" in m and not m.startswith("gemini-4-hydrogen"):
        return "gemini-4-hydrogen"
    if "helium" in m and not m.startswith("gemini-4-helium"):
        return "gemini-4-helium"
    return m


def _row_turn_delta(row: dict[str, Any]) -> int:
    td = int(row.get("turn_delta") or 0) if isinstance(row.get("turn_delta"), (int, float)) and not isinstance(row.get("turn_delta"), bool) else 0
    if td >= 1:
        return td
    rpc_m = str(row.get("rpc_method") or "")
    m_x = _HEARTBEAT_X_RE.search(rpc_m)
    if m_x:
        try:
            return max(1, int(m_x.group(1)))
        except ValueError:
            return 1
    return 1


def _row_context_window_tokens(row: dict[str, Any]) -> int:
    cw_raw = row.get("context_window_tokens")
    if isinstance(cw_raw, (int, float)) and not isinstance(cw_raw, bool) and math.isfinite(float(cw_raw)) and cw_raw > 0:
        cw = int(cw_raw)
        return min(cw, 1_048_576) if not row.get("exact") else cw
    pt_raw = row.get("prompt_tokens")
    pt = int(pt_raw) if isinstance(pt_raw, (int, float)) and not isinstance(pt_raw, bool) and math.isfinite(float(pt_raw)) and pt_raw > 0 else 0
    td = _row_turn_delta(row)
    single = pt // max(1, td)
    return min(single, 1_048_576) if not row.get("exact") else single


def _lookup_pricing(model: str) -> tuple[float, float, float, float, float, float] | None:
    norm = _normalize_model_id(model)
    if not norm:
        return None
    if norm in MODEL_PRICING_PER_M:
        return MODEL_PRICING_PER_M[norm]
    # Prefix match (e.g. "gemini-4-carbon-001" -> "gemini-4-carbon")
    for key in sorted(MODEL_PRICING_PER_M.keys(), key=len, reverse=True):
        if norm.startswith(key):
            return MODEL_PRICING_PER_M[key]
    return None


def estimate_tokens_from_bytes(byte_count: int, image_count: int = 0) -> int:
    """Fast deterministic token estimator for mixed code/English/CJK UTF-8 text (~3.5 bytes/token + 258/image)."""
    b = max(0, int(byte_count or 0))
    imgs = max(0, int(image_count or 0))
    text_toks = int(math.ceil(b / 3.5)) if b > 0 else 0
    return text_toks + imgs * 258


def estimate_cost_usd(
    model: str,
    uncached_input_tokens: int,
    cached_input_tokens: int,
    output_tokens: int,
    prompt_tokens: int | None = None,
) -> float | None:
    """Estimate USD cost for one turn using official per-1M pricing (output includes thinking tokens)."""
    rates = _lookup_pricing(model)
    if rates is None:
        return None
    in_r, cached_r, out_r, long_in, long_cached, long_out = rates
    u_in = max(0, int(uncached_input_tokens or 0))
    c_in = max(0, int(cached_input_tokens or 0))
    out = max(0, int(output_tokens or 0))
    tot_prompt = int(prompt_tokens) if prompt_tokens is not None else (u_in + c_in)
    if tot_prompt > LONG_CONTEXT_THRESHOLD and long_in > 0.0:
        in_r = long_in
        cached_r = long_cached if long_cached > 0.0 else cached_r
        out_r = long_out if long_out > 0.0 else out_r
    usd = (u_in * in_r + c_in * cached_r + out * out_r) / 1_000_000.0
    return round(usd, 6)


def compute_cost_tier(prompt_tokens: int) -> str:
    pt = max(0, int(prompt_tokens or 0))
    rot_k = HARD_ROTATE_TOKENS // 1000
    soft_k = LONG_CONTEXT_THRESHOLD // 1000
    if pt >= HARD_ROTATE_TOKENS:
        return f"rotate_now(>={rot_k}K)"
    if pt >= LONG_CONTEXT_THRESHOLD:
        return f"long_context_2x({soft_k}K-{rot_k}K)"
    return f"optimal(<{soft_k}K)"


def _append_row(row: dict[str, Any], ledger_path: Path | None = None) -> None:
    target = ledger_path or get_ledger_path()
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n"
        try:
            import mode_state as _ms  # local optional advisory cross-process lock
            lock_cm = _ms.advisory_file_lock(target.with_suffix(".lock"), timeout_sec=1.5)
        except Exception:
            lock_cm = None
        if lock_cm is not None:
            with lock_cm:
                if target.exists() and target.stat().st_size > TOKEN_LEDGER_MAX_BYTES:
                    bak = target.with_suffix(".jsonl.1")
                    if bak.exists():
                        bak.unlink()
                    target.rename(bak)
                with target.open("a", encoding="utf-8", newline="\n") as fh:
                    fh.write(line)
        else:
            if target.exists() and target.stat().st_size > TOKEN_LEDGER_MAX_BYTES:
                bak = target.with_suffix(".jsonl.1")
                if bak.exists():
                    bak.unlink()
                target.rename(bak)
            with target.open("a", encoding="utf-8", newline="\n") as fh:
                fh.write(line)
    except Exception:
        pass


def _to_nonneg_int(val: Any) -> int:
    if isinstance(val, bool) or val is None:
        return 0
    try:
        if isinstance(val, float) and not math.isfinite(val):
            return 0
        v = int(val)
        return v if v > 0 else 0
    except Exception:
        return 0


def record_model_turn(
    *,
    tab_id: int = 0,
    site: str = "",
    applet_id: str = "",
    rpc_method: str = "",
    model: str = "",
    usage: dict[str, Any] | None = None,
    phase: str = "completed",
    request_bytes: int = 0,
    response_bytes: int = 0,
    thought_chars: int = 0,
    reply_chars: int = 0,
    duration_ms: int = 0,
    stream_id: int = 0,
    ledger_path: Path | None = None,
) -> dict[str, Any] | None:
    """Record one model generation turn (AI Studio Build / Gemini Web) with dedup against delayed usage_update."""
    u = usage if isinstance(usage, dict) else {}
    u_model = str(u.get("model") or model or "").strip()
    u_applet = str(u.get("appletId") or applet_id or "").strip()
    u_rpc = str(u.get("rpc") or rpc_method or "").strip()

    prompt_toks = _to_nonneg_int(u.get("promptTokens"))
    uncached_in = _to_nonneg_int(u.get("uncachedInputTokens"))
    cached_in = _to_nonneg_int(u.get("cachedInputTokens"))
    output_toks = _to_nonneg_int(u.get("outputTokens"))
    exact_thoughts = _to_nonneg_int(u.get("thoughtsTokens"))
    tool_use_toks = _to_nonneg_int(u.get("toolUsePromptTokens"))
    t_chars = max(_to_nonneg_int(thought_chars), _to_nonneg_int(u.get("thoughtChars")))
    r_chars = max(_to_nonneg_int(reply_chars), _to_nonneg_int(u.get("replyChars")))
    dur_ms = max(_to_nonneg_int(duration_ms), _to_nonneg_int(u.get("durationMs")))

    if prompt_toks == 0 and (uncached_in > 0 or cached_in > 0):
        prompt_toks = uncached_in + cached_in
    elif prompt_toks > 0 and uncached_in == 0 and cached_in == 0:
        uncached_in = prompt_toks

    has_exact = prompt_toks > 0 or output_toks > 0
    if has_exact:
        exact = True
        usage_source = str(u.get("source") or ("aistudio_history_rpc" if phase == "usage_update" else "aistudio_stream_rpc"))
    else:
        # Gemini Web or stream without server token tuple: estimate from wire bytes/chars (never fake exact!)
        if phase == "usage_update":
            return None
        est_in = estimate_tokens_from_bytes(request_bytes)
        raw_resp_b = _to_nonneg_int(response_bytes)
        if (t_chars + r_chars) > 0:
            est_out = estimate_tokens_from_bytes(t_chars + r_chars)
            usage_source = "estimated_stream"
        elif u_rpc == "StreamRunAgentTask" and raw_resp_b > 65536:
            # Multi-MB StreamRunAgentTask wire bytes hold workspace/app snapshots, not LLM reply tokens (v1.4.10).
            est_out = 0
            usage_source = "estimated_stream_envelope_omitted"
        else:
            est_out = estimate_tokens_from_bytes(raw_resp_b)
            usage_source = "estimated_stream"
        if est_in == 0 and est_out == 0:
            return None
        exact = False
        prompt_toks = est_in
        uncached_in = est_in
        cached_in = 0
        output_toks = est_out

    cache_hit_rate = round(cached_in / prompt_toks, 4) if prompt_toks > 0 else 0.0
    est_usd = estimate_cost_usd(u_model, uncached_in, cached_in, output_toks, prompt_tokens=prompt_toks)
    rates = _lookup_pricing(u_model)
    pricing_tier = (
        "long_context"
        if (rates is not None and prompt_toks > LONG_CONTEXT_THRESHOLD and rates[3] > 0.0)
        else ("flat_tier" if rates is not None else "unknown")
    )
    usage_sig = (u_model, prompt_toks, uncached_in, cached_in, output_toks, exact_thoughts)

    now_mono = time.monotonic()
    with _LEDGER_LOCK:
        prev = _LAST_TURN_BY_TAB.get(tab_id)
        last_exact_sig = prev.get("last_exact_sig") if isinstance(prev, dict) else None
        if prev is not None:
            age = now_mono - float(prev.get("mono", 0.0))
            # R2-H2: Suppress lagging/duplicate usage_update that matches the last exact server tuple
            # already recorded for this tab — even when >15s elapsed after a new estimated turn!
            if phase == "usage_update" and exact and last_exact_sig is not None and usage_sig == last_exact_sig:
                return None
            # Also suppress identical exact completed/usage_update back-to-back within 15s
            if exact and prev.get("exact") and prev.get("usage_sig") == usage_sig and age < 15.0:
                return None
            # If completed emitted an estimate and usage_update arrives within 30s with a NEW exact server tuple,
            # backfill duration & thought/reply chars BEFORE splitting thoughts vs reply (R2-H1 fix)!
            replaces_est = bool(phase == "usage_update" and exact and not prev.get("exact") and age < 30.0)
            replaces_seq = str(prev.get("turn_uid") or "") if replaces_est else ""
            if replaces_est and dur_ms == 0:
                dur_ms = _to_nonneg_int(prev.get("duration_ms"))
            if replaces_est and t_chars == 0:
                t_chars = _to_nonneg_int(prev.get("thought_chars"))
            if replaces_est and r_chars == 0:
                r_chars = _to_nonneg_int(prev.get("reply_chars"))
            if replaces_est and stream_id == 0:
                stream_id = _to_nonneg_int(prev.get("stream_id"))
        else:
            replaces_est = False
            replaces_seq = ""

        # Split thoughts vs visible reply tokens AFTER backfilling thought_chars/reply_chars from prev (R2-H1):
        # 1) Exact API thoughtsTokenCount when present
        # 2) Proportional split of billed output_tokens when both thought_chars > 0 and reply_chars >= 0 (with real char ratio)
        # 3) Otherwise mark as bundled_in_output (never fabricate fake numbers!)
        if exact_thoughts > 0:
            thoughts_toks = exact_thoughts
            thoughts_source = "exact_api"
            reply_toks = max(0, output_toks - thoughts_toks) if output_toks >= thoughts_toks else output_toks
            if output_toks < thoughts_toks:
                output_toks = thoughts_toks + reply_toks
        elif output_toks > 0 and t_chars > 0 and r_chars > 0:
            denom = t_chars + r_chars
            thoughts_toks = int(round(output_toks * (t_chars / denom)))
            reply_toks = max(0, output_toks - thoughts_toks)
            thoughts_source = "char_ratio_split"
        else:
            thoughts_toks = 0
            reply_toks = output_toks
            thoughts_source = "bundled_in_output"

        turn_uid = f"t{tab_id}_{int(time.time() * 1000)}_{stream_id}_{_next_uid_seq()}"
        row: dict[str, Any] = {
            "ts": _utc_now_iso(),
            "kind": "model_turn",
            "turn_uid": turn_uid,
            "tab_id": int(tab_id or 0),
            "site": str(site or ""),
            "applet_id": u_applet,
            "rpc_method": u_rpc,
            "phase": str(phase or "completed"),
            "model": u_model,
            "exact": exact,
            "usage_source": usage_source,
            "prompt_tokens": prompt_toks,
            "uncached_input_tokens": uncached_in,
            "cached_input_tokens": cached_in,
            "cache_hit_rate": cache_hit_rate,
            "output_tokens": output_toks,
            "thoughts_tokens": thoughts_toks,
            "thoughts_source": thoughts_source,
            "reply_tokens": reply_toks,
            "tool_use_prompt_tokens": tool_use_toks,
            "total_tokens": prompt_toks + output_toks,
            "thought_chars": t_chars,
            "reply_chars": r_chars,
            "request_bytes": _to_nonneg_int(request_bytes),
            "response_bytes": _to_nonneg_int(response_bytes),
            "duration_ms": dur_ms,
            "cost_tier": compute_cost_tier(prompt_toks),
            "pricing_tier": pricing_tier,
            "estimated_usd": est_usd,
        }
        if replaces_seq:
            row["replaces_turn_uid"] = replaces_seq

        _LAST_TURN_BY_TAB[tab_id] = {
            "mono": now_mono,
            "exact": exact,
            "usage_sig": usage_sig,
            "last_exact_sig": usage_sig if exact else last_exact_sig,
            "turn_uid": turn_uid,
            "duration_ms": dur_ms,
            "thought_chars": t_chars,
            "reply_chars": r_chars,
        }
        _append_row(row, ledger_path=ledger_path)
    return row


def record_gemini_turn_delta(
    *,
    tab_id: int,
    turn_delta: int,
    model: str = "",
    context_tokens: int = 0,
    context_text_chars: int = 0,
    last_reply_chars: int = 0,
    usage_source: str = "gemini_heartbeat_delta",
    rpc_method: str = "",
    ledger_path: Path | None = None,
) -> dict[str, Any] | None:
    """Record estimated Gemini Web turn consumption from StreamGenerate net_events or inspect/heartbeat deltas (DBG-10)."""
    delta = _to_nonneg_int(turn_delta)
    if delta <= 0:
        return None
    norm_m = _normalize_model_id(model) or str(model or "").strip() or "unknown"
    pt_one = _to_nonneg_int(context_tokens)
    if pt_one == 0 and _to_nonneg_int(context_text_chars) > 0:
        pt_one = estimate_tokens_from_bytes(_to_nonneg_int(context_text_chars))
    pt_one = min(pt_one, 1_048_576)
    pt_total = pt_one * delta
    out_est = estimate_tokens_from_bytes(_to_nonneg_int(last_reply_chars)) if _to_nonneg_int(last_reply_chars) > 0 else 0
    api_equiv_usd = estimate_cost_usd(norm_m, pt_total, 0, out_est, prompt_tokens=pt_one if pt_one > 0 else pt_total)
    eff_rpc = str(rpc_method or "").strip() or f"gemini_heartbeat_x{delta}"
    eff_src = str(usage_source or "").strip() or "gemini_heartbeat_delta"
    with _LEDGER_LOCK:
        row: dict[str, Any] = {
            "ts": _utc_now_iso(),
            "kind": "model_turn",
            "turn_uid": f"gem_{int(tab_id or 0)}_{int(time.time() * 1000)}_{_next_uid_seq()}",
            "tab_id": int(tab_id or 0),
            "site": "Gemini",
            "applet_id": "",
            "rpc_method": eff_rpc,
            "phase": "completed",
            "model": norm_m,
            "exact": False,
            "usage_source": eff_src,
            "turn_delta": delta,
            "context_window_tokens": pt_one,
            "prompt_tokens": pt_total,
            "uncached_input_tokens": pt_total,
            "cached_input_tokens": 0,
            "cache_hit_rate": 0.0,
            "output_tokens": out_est,
            "thoughts_tokens": 0,
            "thoughts_source": "bundled_in_output",
            "reply_tokens": out_est,
            "tool_use_prompt_tokens": 0,
            "total_tokens": pt_total + out_est,
            "thought_chars": 0,
            "reply_chars": _to_nonneg_int(last_reply_chars),
            "request_bytes": 0,
            "response_bytes": 0,
            "duration_ms": 0,
            "cost_tier": compute_cost_tier(pt_one),
            "estimated_usd": 0.0,
            "api_equiv_uncached_usd": api_equiv_usd,
        }
        _append_row(row, ledger_path=ledger_path)
    return row


def record_api_turn(
    *,
    model: str,
    prompt_tokens: int,
    completion_tokens: int,
    cached_input_tokens: int = 0,
    thoughts_tokens: int = 0,
    duration_ms: int = 0,
    channel_id: str = "openai_compat",
    ledger_path: Path | None = None,
) -> dict[str, Any]:
    """Record one direct OpenAI-compatible API turn into the unified token ledger."""
    pt = _to_nonneg_int(prompt_tokens)
    c_in = min(pt, _to_nonneg_int(cached_input_tokens))
    u_in = max(0, pt - c_in)
    out = _to_nonneg_int(completion_tokens)
    th = _to_nonneg_int(thoughts_tokens)
    reply_toks = max(0, out - th) if out >= th else out
    if out < th:
        out = th + reply_toks
    with _LEDGER_LOCK:
        row: dict[str, Any] = {
            "ts": _utc_now_iso(),
            "kind": "model_turn",
            "turn_uid": f"api_{int(time.time() * 1000)}_{_next_uid_seq()}",
            "tab_id": 0,
            "site": channel_id,
            "applet_id": "",
            "rpc_method": "chat.completions",
            "phase": "completed",
            "model": str(model or ""),
            "exact": True,
            "usage_source": "openai_compat_api",
            "prompt_tokens": pt,
            "uncached_input_tokens": u_in,
            "cached_input_tokens": c_in,
            "cache_hit_rate": round(c_in / pt, 4) if pt > 0 else 0.0,
            "output_tokens": out,
            "thoughts_tokens": th,
            "thoughts_source": "exact_api" if th > 0 else "bundled_in_output",
            "reply_tokens": reply_toks,
            "tool_use_prompt_tokens": 0,
            "total_tokens": pt + out,
            "thought_chars": 0,
            "reply_chars": 0,
            "request_bytes": 0,
            "response_bytes": 0,
            "duration_ms": _to_nonneg_int(duration_ms),
            "cost_tier": compute_cost_tier(pt),
            "estimated_usd": estimate_cost_usd(model, u_in, c_in, out, prompt_tokens=pt),
        }
        _append_row(row, ledger_path=ledger_path)
    return row


def record_tool_call(
    *,
    tool: str,
    status: str,
    duration_ms: int,
    arg_bytes: int,
    resp_text_bytes: int,
    resp_image_count: int = 0,
    dedup_hit: bool = False,
    dedup_saved_bytes: int = 0,
    target_paths: list[str] | None = None,
    ledger_path: Path | None = None,
) -> dict[str, Any]:
    """Record one MCP tool call's estimated output (args) & input (response) token footprint."""
    arg_toks = estimate_tokens_from_bytes(arg_bytes)
    resp_toks = estimate_tokens_from_bytes(resp_text_bytes, image_count=resp_image_count)
    saved_toks = estimate_tokens_from_bytes(dedup_saved_bytes) if dedup_hit else 0
    row: dict[str, Any] = {
        "ts": _utc_now_iso(),
        "kind": "tool_call",
        "tool": str(tool or ""),
        "status": str(status or "ok"),
        "duration_ms": _to_nonneg_int(duration_ms),
        "arg_bytes": _to_nonneg_int(arg_bytes),
        "arg_tokens_est": arg_toks,
        "resp_text_bytes": _to_nonneg_int(resp_text_bytes),
        "resp_image_count": _to_nonneg_int(resp_image_count),
        "resp_tokens_est": resp_toks,
        "dedup_hit": bool(dedup_hit),
        "dedup_saved_bytes": _to_nonneg_int(dedup_saved_bytes) if dedup_hit else 0,
        "dedup_saved_tokens_est": saved_toks,
    }
    if target_paths:
        row["target_paths"] = list(target_paths[:8])
    with _LEDGER_LOCK:
        _append_row(row, ledger_path=ledger_path)
    return row


def reset_in_memory_state() -> None:
    with _LEDGER_LOCK:
        _LAST_TURN_BY_TAB.clear()


def summarize_ledger(
    *,
    ledger_path: Path | None = None,
    since_ts: str = "",
    since_min: float | None = None,
    tab_id: int | None = None,
    recent: int = 15,
) -> dict[str, Any]:
    """Aggregate token-ledger.jsonl with per-model, per-tab, per-tool, and recent-turn views."""
    target = ledger_path or get_ledger_path()
    cutoff = str(since_ts or "").strip()
    cutoff_dt = _parse_iso_utc(cutoff) if cutoff else None
    if not cutoff and since_min is not None and not isinstance(since_min, bool):
        try:
            sm = float(since_min)
        except Exception:
            sm = 0.0
        if math.isfinite(sm) and sm > 0:
            sm = min(sm, float(MAX_SINCE_MIN))
            cutoff_dt = datetime.now(timezone.utc) - timedelta(minutes=sm)
            cutoff = cutoff_dt.strftime("%Y-%m-%dT%H:%M:%SZ")

    raw_turns: list[dict[str, Any]] = []
    tools: list[dict[str, Any]] = []
    replaced_uids: set[str] = set()

    if target.is_file():
        try:
            for line in target.read_text(encoding="utf-8", errors="ignore").splitlines():
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                except Exception:
                    continue
                if not isinstance(row, dict):
                    continue
                if cutoff_dt is not None:
                    row_dt = _parse_iso_utc(str(row.get("ts") or ""))
                    if row_dt is not None:
                        if row_dt < cutoff_dt:
                            continue
                    elif cutoff and str(row.get("ts") or "") < cutoff:
                        continue
                elif cutoff and str(row.get("ts") or "") < cutoff:
                    continue
                kind = row.get("kind")
                if kind == "model_turn":
                    if tab_id is not None and int(row.get("tab_id") or 0) != int(tab_id):
                        continue
                    rep = str(row.get("replaces_turn_uid") or "").strip()
                    if rep:
                        replaced_uids.add(rep)
                    raw_turns.append(row)
                elif kind == "tool_call":
                    tools.append(row)
        except Exception:
            pass

    turns = [t for t in raw_turns if str(t.get("turn_uid") or "") not in replaced_uids]

    def _agg_turn_group(group: list[dict[str, Any]]) -> dict[str, Any]:
        g_uncached = sum(_to_nonneg_int(x.get("uncached_input_tokens")) for x in group)
        g_cached = sum(_to_nonneg_int(x.get("cached_input_tokens")) for x in group)
        g_prompt = sum(_to_nonneg_int(x.get("prompt_tokens")) for x in group)
        g_out = sum(_to_nonneg_int(x.get("output_tokens")) for x in group)
        g_th = sum(_to_nonneg_int(x.get("thoughts_tokens")) for x in group)
        g_rep = sum(_to_nonneg_int(x.get("reply_tokens")) for x in group)
        g_max_ctx = max((_row_context_window_tokens(x) for x in group), default=0)
        g_usd = round(
            sum(float(x["estimated_usd"]) for x in group if isinstance(x.get("estimated_usd"), (int, float))),
            6,
        )
        g_api_equiv = round(
            sum(
                float(x["api_equiv_uncached_usd"])
                for x in group
                if isinstance(x.get("api_equiv_uncached_usd"), (int, float))
            ),
            6,
        )
        return {
            "turns": len(group),
            "effective_turn_deltas": sum(_row_turn_delta(x) for x in group),
            "uncached_input_tokens": g_uncached,
            "cached_input_tokens": g_cached,
            "total_prompt_tokens": g_prompt,
            "cache_hit_rate": round(g_cached / g_prompt, 4) if g_prompt > 0 else 0.0,
            "output_tokens": g_out,
            "thoughts_tokens": g_th,
            "reply_tokens": g_rep,
            "total_tokens": g_prompt + g_out,
            "max_ctx": g_max_ctx,
            "estimated_usd": g_usd,
            "api_equiv_uncached_usd": g_api_equiv,
        }

    exact_rows = [t for t in turns if bool(t.get("exact"))]
    est_rows = [t for t in turns if not bool(t.get("exact"))]
    exact_summary = _agg_turn_group(exact_rows)
    estimated_summary = _agg_turn_group(est_rows)

    tot_uncached = sum(_to_nonneg_int(t.get("uncached_input_tokens")) for t in turns)
    tot_cached = sum(_to_nonneg_int(t.get("cached_input_tokens")) for t in turns)
    tot_prompt = sum(_to_nonneg_int(t.get("prompt_tokens")) for t in turns)
    tot_output = sum(_to_nonneg_int(t.get("output_tokens")) for t in turns)
    tot_thoughts = sum(_to_nonneg_int(t.get("thoughts_tokens")) for t in turns)
    tot_reply = sum(_to_nonneg_int(t.get("reply_tokens")) for t in turns)
    tot_max_ctx = max((_row_context_window_tokens(t) for t in turns), default=0)
    exact_turns = len(exact_rows)
    usd_vals = [float(t["estimated_usd"]) for t in turns if isinstance(t.get("estimated_usd"), (int, float))]
    tot_usd = round(sum(usd_vals), 6)
    api_equiv_vals = [
        float(t["api_equiv_uncached_usd"])
        for t in turns
        if isinstance(t.get("api_equiv_uncached_usd"), (int, float))
    ]
    tot_api_equiv_usd = round(sum(api_equiv_vals), 6)

    combined_volume = {
        "model_turns": len(turns),
        "exact_turns": exact_turns,
        "estimated_turns": len(est_rows),
        "total_prompt_tokens": tot_prompt,
        "uncached_input_tokens": tot_uncached,
        "cached_input_tokens": tot_cached,
        "output_tokens": tot_output,
        "total_tokens": tot_prompt + tot_output,
        "max_ctx": tot_max_ctx,
        "exact_estimated_usd": exact_summary["estimated_usd"],
        "api_equiv_uncached_usd": tot_api_equiv_usd,
    }

    tot_tool_arg = sum(_to_nonneg_int(x.get("arg_tokens_est")) for x in tools)
    tot_tool_resp = sum(_to_nonneg_int(x.get("resp_tokens_est")) for x in tools)
    tot_dedup_hits = sum(1 for x in tools if x.get("dedup_hit"))
    tot_dedup_saved = sum(_to_nonneg_int(x.get("dedup_saved_tokens_est")) for x in tools)
    tot_tool_errs = sum(1 for x in tools if x.get("status") != "ok")

    by_model: dict[str, dict[str, Any]] = {}
    by_tab: dict[str, dict[str, Any]] = {}
    for t in turns:
        raw_model = str(t.get("model") or "").strip()
        mk = _normalize_model_id(raw_model) or "unknown"
        single_ctx = _row_context_window_tokens(t)
        m_acc = by_model.setdefault(
            mk,
            {
                "turns": 0,
                "exact_turns": 0,
                "estimated_turns": 0,
                "max_ctx": 0,
                "uncached_input": 0,
                "cached_input": 0,
                "output": 0,
                "thoughts": 0,
                "reply": 0,
                "estimated_usd": 0.0,
                "api_equiv_uncached_usd": 0.0,
            },
        )
        m_acc["turns"] += 1
        if t.get("exact"):
            m_acc["exact_turns"] += 1
        else:
            m_acc["estimated_turns"] += 1
        m_acc["max_ctx"] = max(m_acc["max_ctx"], single_ctx)
        m_acc["uncached_input"] += _to_nonneg_int(t.get("uncached_input_tokens"))
        m_acc["cached_input"] += _to_nonneg_int(t.get("cached_input_tokens"))
        m_acc["output"] += _to_nonneg_int(t.get("output_tokens"))
        m_acc["thoughts"] += _to_nonneg_int(t.get("thoughts_tokens"))
        m_acc["reply"] += _to_nonneg_int(t.get("reply_tokens"))
        if isinstance(t.get("estimated_usd"), (int, float)):
            m_acc["estimated_usd"] = round(m_acc["estimated_usd"] + float(t["estimated_usd"]), 6)
        if isinstance(t.get("api_equiv_uncached_usd"), (int, float)):
            m_acc["api_equiv_uncached_usd"] = round(
                m_acc["api_equiv_uncached_usd"] + float(t["api_equiv_uncached_usd"]), 6
            )

        tk = str(t.get("tab_id") or 0)
        t_acc = by_tab.setdefault(
            tk,
            {
                "site": str(t.get("site") or ""),
                "model": mk,
                "normalized_model": mk,
                "turns": 0,
                "max_ctx": 0,
                "latest_context_window_tokens": 0,
                "latest_prompt_tokens": 0,
                "uncached_input": 0,
                "cached_input": 0,
                "output": 0,
                "thoughts": 0,
                "reply": 0,
                "estimated_usd": 0.0,
                "api_equiv_uncached_usd": 0.0,
            },
        )
        t_acc["turns"] += 1
        if raw_model:
            t_acc["model"] = raw_model
            t_acc["normalized_model"] = mk
        t_acc["max_ctx"] = max(t_acc["max_ctx"], single_ctx)
        t_acc["latest_context_window_tokens"] = single_ctx
        t_acc["latest_prompt_tokens"] = _to_nonneg_int(t.get("prompt_tokens"))
        t_acc["uncached_input"] += _to_nonneg_int(t.get("uncached_input_tokens"))
        t_acc["cached_input"] += _to_nonneg_int(t.get("cached_input_tokens"))
        t_acc["output"] += _to_nonneg_int(t.get("output_tokens"))
        t_acc["thoughts"] += _to_nonneg_int(t.get("thoughts_tokens"))
        t_acc["reply"] += _to_nonneg_int(t.get("reply_tokens"))
        if isinstance(t.get("estimated_usd"), (int, float)):
            t_acc["estimated_usd"] = round(t_acc["estimated_usd"] + float(t["estimated_usd"]), 6)
        if isinstance(t.get("api_equiv_uncached_usd"), (int, float)):
            t_acc["api_equiv_uncached_usd"] = round(
                t_acc["api_equiv_uncached_usd"] + float(t["api_equiv_uncached_usd"]), 6
            )

    by_tool: dict[str, dict[str, Any]] = {}
    for x in tools:
        tn = str(x.get("tool") or "unknown")
        acc = by_tool.setdefault(
            tn,
            {"calls": 0, "errors": 0, "arg_tokens_est": 0, "resp_tokens_est": 0, "dedup_hits": 0, "dedup_saved_tokens_est": 0},
        )
        acc["calls"] += 1
        if x.get("status") != "ok":
            acc["errors"] += 1
        acc["arg_tokens_est"] += _to_nonneg_int(x.get("arg_tokens_est"))
        acc["resp_tokens_est"] += _to_nonneg_int(x.get("resp_tokens_est"))
        if x.get("dedup_hit"):
            acc["dedup_hits"] += 1
            acc["dedup_saved_tokens_est"] += _to_nonneg_int(x.get("dedup_saved_tokens_est"))

    recent_n = max(0, min(int(recent or 0), 100))
    recent_turns = [
        {
            "ts": t.get("ts"),
            "tab_id": t.get("tab_id"),
            "model": t.get("model"),
            "exact": t.get("exact"),
            "context_window": _row_context_window_tokens(t),
            "turn_delta": _row_turn_delta(t),
            "prompt": t.get("prompt_tokens"),
            "uncached_in": t.get("uncached_input_tokens"),
            "cached_in": t.get("cached_input_tokens"),
            "cache_hit": t.get("cache_hit_rate"),
            "output": t.get("output_tokens"),
            "thoughts": t.get("thoughts_tokens"),
            "thoughts_source": t.get("thoughts_source"),
            "reply": t.get("reply_tokens"),
            "duration_ms": t.get("duration_ms"),
            "cost_tier": t.get("cost_tier"),
            "usd": t.get("estimated_usd"),
            "api_equiv_usd": t.get("api_equiv_uncached_usd"),
        }
        for t in turns[-recent_n:]
    ] if recent_n else []

    return {
        "ok": True,
        "ledgerPath": str(target),
        "since": cutoff or None,
        "exact_summary": exact_summary,
        "estimated_summary": estimated_summary,
        "combined_volume": combined_volume,
        "totals": {
            "model_turns": len(turns),
            "exact_turns": exact_turns,
            "estimated_turns": len(turns) - exact_turns,
            "max_ctx": tot_max_ctx,
            "uncached_input_tokens": tot_uncached,
            "cached_input_tokens": tot_cached,
            "total_prompt_tokens": tot_prompt,
            "cache_hit_rate": round(tot_cached / tot_prompt, 4) if tot_prompt > 0 else 0.0,
            "output_tokens": tot_output,
            "thoughts_tokens": tot_thoughts,
            "reply_tokens": tot_reply,
            "estimated_usd": tot_usd,
            "api_equiv_uncached_usd": tot_api_equiv_usd,
            "tool_calls": len(tools),
            "tool_errors": tot_tool_errs,
            "tool_arg_tokens_est": tot_tool_arg,
            "tool_resp_tokens_est": tot_tool_resp,
            "dedup_hits": tot_dedup_hits,
            "dedup_saved_tokens_est": tot_dedup_saved,
        },
        "byModel": by_model,
        "byTab": by_tab,
        "byTool": dict(sorted(by_tool.items(), key=lambda kv: -(kv[1]["arg_tokens_est"] + kv[1]["resp_tokens_est"]))),
        "recentTurns": recent_turns,
    }


def summarize_recent_gemini_5h(
    *,
    ledger_path: Path | None = None,
    window_sec: float = 18000.0,
    now_utc: datetime | None = None,
    managed_tab_ids: set[int] | None = None,
) -> dict[str, Any]:
    """Summarize Gemini Web 5-hour rolling window input tokens and turn deltas for pessimistic quota circuit breaking."""
    target = ledger_path or get_ledger_path()
    ref_now = now_utc.astimezone(timezone.utc) if now_utc is not None else datetime.now(timezone.utc)
    cutoff_dt = ref_now - timedelta(seconds=max(60.0, float(window_sec)))

    raw_rows: list[dict[str, Any]] = []
    replaced_uids: set[str] = set()
    if target.is_file():
        try:
            for line in target.read_text(encoding="utf-8", errors="ignore").splitlines():
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                except Exception:
                    continue
                if not isinstance(row, dict) or row.get("kind") != "model_turn":
                    continue
                site = str(row.get("site") or "").strip().lower()
                if site != "gemini":
                    continue
                row_dt = _parse_iso_utc(str(row.get("ts") or ""))
                if row_dt is None or row_dt < cutoff_dt:
                    continue
                if managed_tab_ids is not None:
                    tid = _to_nonneg_int(row.get("tab_id"))
                    if tid not in managed_tab_ids:
                        continue
                rep = str(row.get("replaces_turn_uid") or "").strip()
                if rep:
                    replaced_uids.add(rep)
                raw_rows.append(row)
        except Exception:
            pass

    active_rows = [r for r in raw_rows if str(r.get("turn_uid") or "") not in replaced_uids]
    sum_input = sum(_to_nonneg_int(r.get("prompt_tokens")) for r in active_rows)
    sum_turns = sum(_row_turn_delta(r) for r in active_rows)
    max_ctx = max((_row_context_window_tokens(r) for r in active_rows), default=0)
    return {
        "gemini_sum_input_tokens": sum_input,
        "gemini_managed_turns": sum_turns,
        "row_count": len(active_rows),
        "max_ctx": max_ctx,
        "window_sec": float(window_sec),
    }
