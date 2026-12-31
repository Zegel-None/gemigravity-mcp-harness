# -*- coding: utf-8 -*-
"""Protocol-grade 429 & quota cooldown classifier.

Ported and refined from AIStudio2API's `internal/aistudio/quota.go`:
  - Classifies daily quota (resetting at America/Los_Angeles 00:00), minute quota,
    plan usage limits (`resets in X hours, Y minutes`), zero-limit (`limit: 0`),
    explicit `Retry-After` / `retryDelay`, and escalating short-limit backoff.
  - Supports request-size-aware rejection (`rejectedSizeBytes`) so a 200K request
    rejected by plan/daily limits does not unnecessarily block tiny probes/turns.
  - Pure Python standard library with safe Windows fallback when `tzdata` is absent.
"""

from __future__ import annotations

import datetime
import os
import re
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

_MCP_DIR = Path(__file__).resolve().parents[1]
if str(_MCP_DIR) not in sys.path:
    sys.path.insert(0, str(_MCP_DIR))
import harness_policy  # noqa: E402

try:
    from .base import _opt_int
except ImportError:  # pragma: no cover
    def _opt_int(val: Any) -> int | None:
        if val is None or isinstance(val, bool):
            return None
        try:
            return int(val)
        except (TypeError, ValueError):
            return None

try:
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore[assignment]
    ZoneInfoNotFoundError = Exception  # type: ignore[assignment,misc]

PLAN_LIMIT_BACKOFF_SEC = (60, 300, 900, 1800, 3600)
REJECTED_SIZE_BACKOFF_SEC = (300, 900, 1800, 3600)

_POLICY = harness_policy.load_harness_policy()
_QP = _POLICY["quotaProfiles"]
_ROT = _POLICY["sessionRotation"]

GEMINI_USAGE_MAX_AGE_SEC = int(
    (os.environ.get("HARNESS_GEMINI_USAGE_MAX_AGE_SEC") or str(_QP["geminiQuotaCacheTtlSec"])).strip()
    or str(_QP["geminiQuotaCacheTtlSec"])
)
GEMINI_PESSIMISTIC_5H_INPUT_BUDGET = int(
    (os.environ.get("HARNESS_GEMINI_5H_INPUT_BUDGET") or str(_QP["geminiPessimistic5hInputBudget"])).strip()
    or str(_QP["geminiPessimistic5hInputBudget"])
)
GEMINI_PESSIMISTIC_5H_TURN_BUDGET = int(
    (os.environ.get("HARNESS_GEMINI_5H_TURN_BUDGET") or str(_QP["geminiPessimistic5hTurnBudget"])).strip()
    or str(_QP["geminiPessimistic5hTurnBudget"])
)
MANAGED_SESSION_MAX_CTX_TOKENS = int(
    (os.environ.get("HARNESS_MANAGED_MAX_CTX_TOKENS") or str(_ROT["contextTokens"]["preDispatch"])).strip()
    or str(_ROT["contextTokens"]["preDispatch"])
)
MANAGED_SESSION_MAX_TURNS = int(
    (os.environ.get("HARNESS_MANAGED_MAX_TURNS") or str(_ROT["turns"]["managedMax"])).strip()
    or str(_ROT["turns"]["managedMax"])
)
PROTECTED_APP_IDS: tuple[str, ...] = harness_policy.get_protected_app_ids()
POOL_C_MIN_REMAINING_PCT = float(_QP["poolCMinRemainingPct"])
BATCH_85_15_PROFILE = harness_policy.get_quota_profile("BATCH_85_15")
SOLO_HUMAN_RESERVE_PROFILE = harness_policy.get_quota_profile("SOLO_HUMAN_RESERVE")
normalize_quota_pct_pair = harness_policy.normalize_quota_pct_pair

_QUOTA_LIMIT_RE = re.compile(r"limit:\s*(\d+)", re.I)
_USAGE_LIMIT_RESET_RE = re.compile(
    r"resets?\s+in\s+(?:(\d+)\s*hours?)?(?:\s*,?\s*(?:and\s+)?)?(?:(\d+)\s*minutes?)?",
    re.I,
)
_RETRY_DELAY_RE = re.compile(r"retry(?:_delay|delay|[\s-]*after)[\s:=]+\"?(\d+(?:\.\d+)?)\s*s?\"?", re.I)

_DAILY_EVIDENCE_TOKENS = (
    "/day/",
    "perday",
    "per_day",
    "per day",
    "daily limit",
    "daily quota",
    "reached your daily",
    "try again tomorrow",
    "每日限额",
    "每日配额",
)

_MINUTE_EVIDENCE_TOKENS = (
    "/min/",
    "perminute",
    "per_min",
    "per minute",
    "rpm",
    "tpm",
    "每分钟",
)


def _utc_iso(dt: datetime.datetime) -> str:
    return dt.astimezone(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _parse_iso(raw: str | None) -> datetime.datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    s = raw.strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.astimezone(datetime.timezone.utc)
    except ValueError:
        return None


def _us_pacific_offset(utc_dt: datetime.datetime) -> datetime.timezone:
    """Compute US Pacific (PST UTC-8 / PDT UTC-7) offset without external tzdata.

    DST starts 2nd Sunday of March at 02:00 PST (10:00 UTC) and ends 1st Sunday of
    November at 02:00 PDT (09:00 UTC).
    """
    year = utc_dt.year
    # 2nd Sunday in March
    mar1 = datetime.datetime(year, 3, 1, tzinfo=datetime.timezone.utc)
    first_sun_mar = 1 + ((6 - mar1.weekday()) % 7)
    dst_start = datetime.datetime(year, 3, first_sun_mar + 7, 10, 0, tzinfo=datetime.timezone.utc)
    # 1st Sunday in November
    nov1 = datetime.datetime(year, 11, 1, tzinfo=datetime.timezone.utc)
    first_sun_nov = 1 + ((6 - nov1.weekday()) % 7)
    dst_end = datetime.datetime(year, 11, first_sun_nov, 9, 0, tzinfo=datetime.timezone.utc)
    if dst_start <= utc_dt < dst_end:
        return datetime.timezone(datetime.timedelta(hours=-7), name="PDT")
    return datetime.timezone(datetime.timedelta(hours=-8), name="PST")


def next_pacific_midnight_utc(now_utc: datetime.datetime | None = None) -> datetime.datetime:
    """Return the UTC timestamp of the next 00:00 America/Los_Angeles quota reset."""
    cur = (now_utc or datetime.datetime.now(datetime.timezone.utc)).astimezone(datetime.timezone.utc)
    if ZoneInfo is not None:
        try:
            la = ZoneInfo("America/Los_Angeles")
            local = cur.astimezone(la)
            next_day = local.date() + datetime.timedelta(days=1)
            next_midnight = datetime.datetime(next_day.year, next_day.month, next_day.day, 0, 0, 0, tzinfo=la)
            return next_midnight.astimezone(datetime.timezone.utc)
        except ZoneInfoNotFoundError:
            pass
    tz = _us_pacific_offset(cur)
    local = cur.astimezone(tz)
    next_day = local.date() + datetime.timedelta(days=1)
    # Re-evaluate DST offset at the target midnight date
    approx_utc = datetime.datetime(next_day.year, next_day.month, next_day.day, 8, 0, 0, tzinfo=datetime.timezone.utc)
    target_tz = _us_pacific_offset(approx_utc)
    next_midnight = datetime.datetime(next_day.year, next_day.month, next_day.day, 0, 0, 0, tzinfo=target_tz)
    return next_midnight.astimezone(datetime.timezone.utc)


def _has_daily_evidence(text: str) -> bool:
    low = text.lower()
    return any(tok in low for tok in _DAILY_EVIDENCE_TOKENS)


def _has_minute_evidence(text: str) -> bool:
    low = text.lower()
    return any(tok in low for tok in _MINUTE_EVIDENCE_TOKENS)


def _is_zero_quota_limit(message: str) -> bool:
    matches = _QUOTA_LIMIT_RE.findall(message or "")
    return bool(matches) and all(m == "0" for m in matches)


def _parse_usage_limit_reset(message: str) -> float | None:
    m = _USAGE_LIMIT_RESET_RE.search(message or "")
    if not m:
        return None
    hours = int(m.group(1) or 0)
    minutes = int(m.group(2) or 0)
    if hours == 0 and minutes == 0:
        return None
    return float(hours * 3600 + minutes * 60)


def _parse_retry_delay(message: str) -> float | None:
    m = _RETRY_DELAY_RE.search(message or "")
    if not m:
        return None
    try:
        val = float(m.group(1))
        return val if val > 0 else None
    except ValueError:
        return None


@dataclass
class CooldownState:
    """Serializable slot or account cooldown state."""

    until: str
    kind: str
    reason: str = ""
    level: int = 0
    global_scope: bool = False
    rejected_size_bytes: int = 0
    rejected_until: str = ""
    rejected_level: int = 0

    def is_request_quota_kind(self) -> bool:
        return self.kind in ("plan", "daily")

    def active(self, now_utc: datetime.datetime | None = None) -> bool:
        cur = (now_utc or datetime.datetime.now(datetime.timezone.utc)).astimezone(datetime.timezone.utc)
        until_dt = _parse_iso(self.until)
        return until_dt is not None and cur < until_dt

    def rejects_request(self, request_size_bytes: int, now_utc: datetime.datetime | None = None) -> bool:
        """Return True if this cooldown blocks a request of `request_size_bytes`.

        For `plan`/`daily` limits with an active `rejected_size_bytes` window (`rejected_until`),
        requests strictly smaller than `rejected_size_bytes` are allowed to probe through
        (matching AIStudio2API's `RequestQuotaCooldown` fallback semantics), while unknown size (`<= 0`)
        or expired size-rejection windows fail safe to blocking until `until`.
        """
        cur = (now_utc or datetime.datetime.now(datetime.timezone.utc)).astimezone(datetime.timezone.utc)
        if not self.active(cur):
            return False
        if self.is_request_quota_kind() and self.rejected_size_bytes > 0 and request_size_bytes > 0:
            rej_until = _parse_iso(self.rejected_until)
            if rej_until is None or cur < rej_until:
                return request_size_bytes >= self.rejected_size_bytes
        return True

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "until": self.until,
            "kind": self.kind,
            "reason": self.reason,
            "level": self.level,
            "globalScope": self.global_scope,
        }
        if self.rejected_size_bytes > 0:
            out["rejectedSizeBytes"] = self.rejected_size_bytes
        if self.rejected_until:
            out["rejectedUntil"] = self.rejected_until
        if self.rejected_level > 0:
            out["rejectedLevel"] = self.rejected_level
        return out

    @classmethod
    def from_dict(cls, raw: Any) -> "CooldownState | None":
        if not isinstance(raw, dict):
            return None
        until = str(raw.get("until") or "").strip()
        kind = str(raw.get("kind") or "").strip().lower()
        if not until or not kind:
            return None
        return cls(
            until=until,
            kind=kind,
            reason=str(raw.get("reason") or "").strip(),
            level=max(0, _opt_int(raw.get("level")) or 0),
            global_scope=bool(raw.get("globalScope", raw.get("global_scope", False))),
            rejected_size_bytes=max(0, _opt_int(raw.get("rejectedSizeBytes", raw.get("rejected_size_bytes", 0))) or 0),
            rejected_until=str(raw.get("rejectedUntil", raw.get("rejected_until", "")) or "").strip(),
            rejected_level=max(0, _opt_int(raw.get("rejectedLevel", raw.get("rejected_level", 0))) or 0),
        )


_NEW_APP_LIMIT_PATTERNS = (
    "daily limit of 10 new apps",
    "limit of 10 new apps",
    "continue editing existing apps",
    "app creation limit",
    "maximum number of apps",
    "too many new apps",
    "新建应用已达上限",
    "每日新建应用上限",
)

_LOGIN_REQUIRED_URL_MARKERS = (
    "accounts.google.com",
    "/servicelogin",
    "/v3/signin",
    "/signin/v2",
    "/accountchooser",
)


def is_aistudio_new_app_limit_text(text: str, rpc_method: str = "") -> bool:
    """Return True when the error is AI Studio's daily new-app creation cap (NOT chat RPD exhaustion)."""
    low = str(text or "").lower()
    rpc = str(rpc_method or "").strip().lower()
    if any(p in low for p in _NEW_APP_LIMIT_PATTERNS):
        return True
    if rpc == "createapplet" and any(k in low for k in ("limit", "quota", "429", "resource_exhausted", "上限")):
        return True
    return False


def is_login_required_snapshot(inspect_data: dict[str, Any]) -> bool:
    """Return True when the tab redirected to Google sign-in / session-expired auth page."""
    if not isinstance(inspect_data, dict):
        return False
    if inspect_data.get("loginRequired") is True or str(inspect_data.get("state") or "") == "login_required":
        return True
    url = str(inspect_data.get("url") or "").lower()
    if any(m in url for m in _LOGIN_REQUIRED_URL_MARKERS):
        return True
    title = str(inspect_data.get("title") or "").lower()
    if "sign in - google accounts" in title or "登录 - google 账号" in title:
        return True
    return False


def classify_worker_fault(
    inspect_data: dict[str, Any],
    *,
    renderer_ram_mb: float | None = None,
    warn_ram_mb: float = 1536.0,
    kill_ram_mb: float = 2048.0,
    rotate_turns: int = 60,
    rotate_tokens: int = 150_000,
) -> tuple[str | None, str]:
    """Deterministically separate the 4 orthogonal worker fault classes.

    Returns one of: 'LOGIN_REQUIRED', 'NEW_APP_LIMIT', 'CHAT_QUOTA_EXHAUSTED', 'OOM_OR_STALL', or None.
    """
    if not isinstance(inspect_data, dict):
        return None, ""
    if is_login_required_snapshot(inspect_data):
        return "LOGIN_REQUIRED", f"Auth redirect detected ({inspect_data.get('url') or 'accounts.google.com'})"

    net = _raw_net_349 if isinstance((_raw_net_349 := inspect_data.get("network")), dict) else {}
    rpc_method = str(net.get("rpcMethod") or "")
    qmsg = " ".join(
        str(x or "")
        for x in (
            inspect_data.get("quotaMessage"),
            net.get("quotaDetail"),
            net.get("errorMessage"),
            inspect_data.get("lastReplyTail"),
        )
    ).strip()

    if is_aistudio_new_app_limit_text(qmsg, rpc_method):
        return "NEW_APP_LIMIT", "AI Studio daily 10-app creation limit hit (existing apps + New chat still usable)"

    if (
        inspect_data.get("quotaExhausted")
        or str(inspect_data.get("state") or "") == "quota_exhausted"
        or inspect_data.get("modelDowngraded")
        or net.get("httpStatus") == 429
        or bool(net.get("quotaKind"))
    ):
        return "CHAT_QUOTA_EXHAUSTED", qmsg[:220] or "Quota/rate limit or silent model downgrade detected"

    ram = renderer_ram_mb if renderer_ram_mb is not None else inspect_data.get("rendererRamMb")
    if isinstance(ram, (int, float)) and float(ram) >= kill_ram_mb:
        return "OOM_OR_STALL", f"Renderer RAM {float(ram):.0f} MB >= {kill_ram_mb:.0f} MB hard kill limit"
    if isinstance(ram, (int, float)) and float(ram) >= warn_ram_mb:
        return "OOM_OR_STALL", f"Renderer RAM {float(ram):.0f} MB >= {warn_ram_mb:.0f} MB rotate threshold"

    turns = int(inspect_data.get("turnCount") or 0)
    ctx_tok = int(inspect_data.get("contextTokens") or 0)
    if turns >= rotate_turns or ctx_tok >= rotate_tokens or str(inspect_data.get("oomRisk") or "") == "high":
        return "OOM_OR_STALL", f"Context/turn threshold reached (turns={turns}, tokens={ctx_tok})"
    return None, ""


def evaluate_build_quota_triple_check(
    *,
    has_http_429: bool,
    backend_quota_exhausted: bool,
    send_button_grey: bool,
    http_status: int | None = None,
    quota_kind: str = "",
    backend_reason: str = "",
) -> dict[str, Any]:
    """Require ALL 3 signals (HTTP 429 + backend quota record + grey Send button) to confirm Build exhaustion.

    When either condition 1 (HTTP 429 / quota signal) or condition 2 (backend quota record) is absent,
    a grey/aria-disabled Send button is treated as a frontend false lock (ISS-020) and must still be
    mechanically force-clicked.
    """
    c1_http429 = bool(has_http_429)
    c2_backend = bool(backend_quota_exhausted)
    c3_grey = bool(send_button_grey)
    confirmed = bool(c1_http429 and c2_backend and c3_grey)
    return {
        "http429": c1_http429,
        "backendQuotaExhausted": c2_backend,
        "sendButtonGrey": c3_grey,
        "confirmedExhausted": confirmed,
        "shouldForceClick": bool(c3_grey and not confirmed),
        "httpStatus": http_status,
        "quotaKind": str(quota_kind or ""),
        "backendReason": str(backend_reason or ""),
    }


def classify_quota_cooldown(
    *,
    http_status: int | None = None,
    message: str = "",
    quota_kind_hint: str = "",
    retry_after_sec: float | None = None,
    metadata: dict[str, Any] | None = None,
    request_size_bytes: int = 0,
    previous: CooldownState | None = None,
    now_utc: datetime.datetime | None = None,
) -> CooldownState | None:
    """Classify an upstream 429/403/503 or quota message into a structured CooldownState."""
    cur = (now_utc or datetime.datetime.now(datetime.timezone.utc)).astimezone(datetime.timezone.utc)
    meta = metadata if isinstance(metadata, dict) else {}
    msg = str(message or "").strip()
    low_msg = msg.lower()
    hint = str(quota_kind_hint or "").strip().lower()

    # Daily 10 new-app creation cap is NOT chat quota exhaustion; never put chat pool on cooldown.
    if is_aistudio_new_app_limit_text(msg, str(meta.get("rpc_method") or hint)):
        return None

    is_quota = (
        http_status == 429
        or hint in ("daily", "minute", "plan", "short", "zero_limit")
        or _has_daily_evidence(low_msg)
        or _has_minute_evidence(low_msg)
        or "reached your usage limit" in low_msg
        or "quota exceeded" in low_msg
        or "rate limit" in low_msg
        or "额度已用完" in msg
        or "配额已用完" in msg
    )
    if not is_quota:
        if http_status == 403:
            prev_level = previous.level if (previous and previous.kind == "permission_denied") else 0
            level = min(prev_level + 1, len(PLAN_LIMIT_BACKOFF_SEC))
            until = cur + datetime.timedelta(seconds=PLAN_LIMIT_BACKOFF_SEC[level - 1])
            return CooldownState(
                until=_utc_iso(until),
                kind="permission_denied",
                reason=f"HTTP 403 permission denied: {msg[:180]}",
                level=level,
                global_scope=False,
            )
        if http_status == 503:
            delay = retry_after_sec if (retry_after_sec and retry_after_sec > 0) else 30.0
            return CooldownState(
                until=_utc_iso(cur + datetime.timedelta(seconds=delay)),
                kind="transient_503",
                reason=f"HTTP 503 transient overload: {msg[:180]}",
                level=1,
                global_scope=False,
            )
        return None

    meta_text = " ".join(
        str(meta.get(k) or "") for k in ("quota_metric", "quota_limit", "quota_unit")
    ).lower()
    global_scope = (
        ("_global" in meta_text or "perprojectperuser" in meta_text)
        and "per_model" not in meta_text
        and "permodel" not in meta_text
        and "{model}" not in meta_text
    )

    kind = "short"
    until_dt = cur + datetime.timedelta(seconds=60)
    escalate = False

    evidences = [
        str(meta.get("quota_unit") or ""),
        str(meta.get("quota_limit") or ""),
        str(meta.get("quota_metric") or ""),
        msg,
    ]
    for ev in evidences:
        if _has_daily_evidence(ev):
            kind = "daily"
            until_dt = next_pacific_midnight_utc(cur)
            break
        if _has_minute_evidence(ev):
            kind = "minute"
            win_start = str(meta.get("window_start_time") or "").strip()
            if win_start.isdigit():
                try:
                    ws_dt = datetime.datetime.fromtimestamp(int(win_start), tz=datetime.timezone.utc) + datetime.timedelta(seconds=60)
                    if cur < ws_dt <= cur + datetime.timedelta(seconds=60):
                        until_dt = ws_dt
                    else:
                        until_dt = cur + datetime.timedelta(seconds=60)
                except (OverflowError, OSError, ValueError):
                    until_dt = cur + datetime.timedelta(seconds=60)
            else:
                until_dt = cur + datetime.timedelta(seconds=60)
            break

    if _is_zero_quota_limit(msg) or hint == "zero_limit":
        kind = "zero_limit"
    elif kind == "short" and hint in ("daily", "minute", "plan"):
        kind = hint
        if kind == "daily":
            until_dt = next_pacific_midnight_utc(cur)

    eff_retry = retry_after_sec if (retry_after_sec is not None and retry_after_sec > 0) else _parse_retry_delay(msg)
    plan_reset = _parse_usage_limit_reset(msg)

    if eff_retry is not None and eff_retry > 0:
        retry_until = cur + datetime.timedelta(seconds=eff_retry)
        # Never shorten a genuine Pacific-midnight daily reset via a short proxy Retry-After header
        until_dt = max(until_dt, retry_until) if kind == "daily" else retry_until
    elif plan_reset is not None and plan_reset > 0:
        kind = "plan"
        until_dt = cur + datetime.timedelta(seconds=plan_reset)
    elif kind == "short" or (kind == "plan" and plan_reset is None):
        escalate = True
        if "reached your usage limit" in low_msg or bool(meta.get("per_user_quota")):
            kind = "plan"

    level = 0
    if escalate:
        if previous and previous.kind == kind and previous.level > 0:
            if previous.active(cur):
                until_prev = _parse_iso(previous.until)
                if until_prev is not None:
                    until_dt = until_prev
                    level = previous.level
                else:
                    level = min(previous.level + 1, len(PLAN_LIMIT_BACKOFF_SEC))
                    until_dt = cur + datetime.timedelta(seconds=PLAN_LIMIT_BACKOFF_SEC[level - 1])
            else:
                level = min(previous.level + 1, len(PLAN_LIMIT_BACKOFF_SEC))
                until_dt = cur + datetime.timedelta(seconds=PLAN_LIMIT_BACKOFF_SEC[level - 1])
        else:
            level = 1
            until_dt = cur + datetime.timedelta(seconds=PLAN_LIMIT_BACKOFF_SEC[0])

    cd = CooldownState(
        until=_utc_iso(until_dt),
        kind=kind,
        reason=f"{kind}: {msg[:200]}" if msg else f"{kind}: HTTP {http_status or 429}",
        level=level,
        global_scope=global_scope,
    )
    if cd.is_request_quota_kind() and request_size_bytes > 0:
        cd = apply_rejected_size(cd, previous=previous, request_size_bytes=request_size_bytes, now_utc=cur)
    return cd


def apply_rejected_size(
    cooldown: CooldownState,
    *,
    previous: CooldownState | None,
    request_size_bytes: int,
    now_utc: datetime.datetime | None = None,
) -> CooldownState:
    """Attach byte-size-aware rejection threshold (ported from `CooldownState.withRejection`)."""
    cur = (now_utc or datetime.datetime.now(datetime.timezone.utc)).astimezone(datetime.timezone.utc)
    prev_size = previous.rejected_size_bytes if previous else 0
    prev_until_raw = previous.rejected_until if previous else ""
    prev_until = _parse_iso(prev_until_raw)
    prev_level = previous.rejected_level if previous else 0

    if request_size_bytes <= 0:
        cooldown.rejected_size_bytes = prev_size
        cooldown.rejected_until = prev_until_raw
        cooldown.rejected_level = prev_level
        return cooldown

    if prev_until is not None and cur < prev_until and prev_size > 0:
        cooldown.rejected_size_bytes = min(request_size_bytes, prev_size)
        cooldown.rejected_until = prev_until_raw
        cooldown.rejected_level = max(1, prev_level)
    else:
        next_level = min(prev_level + 1, len(REJECTED_SIZE_BACKOFF_SEC))
        cooldown.rejected_level = next_level
        cooldown.rejected_size_bytes = request_size_bytes
        cooldown.rejected_until = _utc_iso(cur + datetime.timedelta(seconds=REJECTED_SIZE_BACKOFF_SEC[next_level - 1]))
    return cooldown


# --- E-01 / E-02 / E-06: Pacific 00:10 PT (16:10 CST) Reset Countdown, No-Preview URL & 85/15 Router ---

AISTUDIO_RESET_MINUTE_PT = int(_QP["aiStudioResetMinutePt"])
PRE_RESET_DRAIN_WINDOW_MINUTES = int(_QP["aiStudioPreResetDrainMinutes"])
LOCKED_ROUTER_POOLS = frozenset({"antigravity", "pool1-agy", "pool3-credits", "credits"})
_AISTUDIO_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)

BATCH_85_15_MATRIX: dict[str, tuple[str, ...]] = {
    "new-module": ("aistudio_build", "gemini_web", "cli_pi"),
    "code": ("aistudio_build", "gemini_web", "cli_pi"),
    "local-debug": ("aistudio_build", "gemini_web", "cli_pi"),
    "heavy-cli": ("aistudio_build", "cli_pi", "gemini_web"),
    "test-fix": ("aistudio_build", "gemini_web", "cli_pi"),
    "docs-adr": ("aistudio_build", "gemini_web", "cli_pi"),
    "repo-map": ("aistudio_build", "gemini_web", "cli_pi"),
    "architect-spec": ("gemini_web", "aistudio_build"),
    "judge-review": ("gemini_web", "aistudio_build", "cli_pi"),
}

INTERACTIVE_70_30_FAST_TASKS = frozenset({"quick-triage", "interactive-debug", "local-debug"})
HEAVY_SOLO_DEFER_TASKS = frozenset({"new-module", "heavy-cli", "repo-map"})


def next_aistudio_reset_0010_pt_utc(now_utc: datetime.datetime | None = None) -> datetime.datetime:
    """Return the next 00:10 America/Los_Angeles (16:10 CST in PST / 15:10 CST in PDT) daily Build reset in UTC."""
    cur = (now_utc or datetime.datetime.now(datetime.timezone.utc)).astimezone(datetime.timezone.utc)
    la_tz: datetime.tzinfo | None = None
    if ZoneInfo is not None:
        try:
            la_tz = ZoneInfo("America/Los_Angeles")
        except ZoneInfoNotFoundError:
            la_tz = None
    if la_tz is None:
        la_tz = _us_pacific_offset(cur)
    local = cur.astimezone(la_tz)
    same_day_reset = datetime.datetime(
        local.year, local.month, local.day, 0, AISTUDIO_RESET_MINUTE_PT, 0, tzinfo=la_tz
    )
    if local < same_day_reset:
        return same_day_reset.astimezone(datetime.timezone.utc)
    next_day = local.date() + datetime.timedelta(days=1)
    if ZoneInfo is None or not isinstance(la_tz, ZoneInfo):
        approx_utc = datetime.datetime(next_day.year, next_day.month, next_day.day, 8, 10, 0, tzinfo=datetime.timezone.utc)
        la_tz = _us_pacific_offset(approx_utc)
    next_reset = datetime.datetime(
        next_day.year, next_day.month, next_day.day, 0, AISTUDIO_RESET_MINUTE_PT, 0, tzinfo=la_tz
    )
    return next_reset.astimezone(datetime.timezone.utc)


def get_aistudio_reset_countdown_minutes(now_utc: datetime.datetime | None = None) -> float:
    """Minutes remaining until the next 00:10 PT (16:10 CST) AI Studio Build daily reset."""
    cur = (now_utc or datetime.datetime.now(datetime.timezone.utc)).astimezone(datetime.timezone.utc)
    nxt = next_aistudio_reset_0010_pt_utc(cur)
    return max(0.0, round((nxt - cur).total_seconds() / 60.0, 2))


def is_pre_reset_drain_window(
    now_utc: datetime.datetime | None = None,
    *,
    window_minutes: float = PRE_RESET_DRAIN_WINDOW_MINUTES,
) -> bool:
    """Return True when <=240m remain before 00:10 PT Build reset so unused daily quota can be drained."""
    rem = get_aistudio_reset_countdown_minutes(now_utc)
    return 0.0 < rem <= float(window_minutes)


def is_exhausted_in_current_aistudio_cycle(
    exhausted_iso: str | None,
    now_utc: datetime.datetime | None = None,
) -> bool:
    """Return True if `exhausted_iso` occurred inside the current 00:10 PT -> 00:10 PT AI Studio cycle."""
    dt = _parse_iso(exhausted_iso)
    if dt is None:
        return False
    cur = (now_utc or datetime.datetime.now(datetime.timezone.utc)).astimezone(datetime.timezone.utc)
    if dt > cur:
        return True
    reset_after_exhaustion = next_aistudio_reset_0010_pt_utc(dt)
    return cur < reset_after_exhaustion

_FUNC_RESULT_CLOSED_RE = re.compile(r"<function_result\b[\s\S]*?</function_result>", re.I)
_FUNC_RESULT_OPEN_TAIL_RE = re.compile(r"<function_result\b[\s\S]*$", re.I)


def strip_function_result_blocks(text: str | None) -> str:
    """Strip MCP SuperAssistant `<function_result>...</function_result>` blocks from DOM text (Issue #6)."""
    raw = str(text or "")
    if "<function_result" not in raw.lower():
        return raw
    cleaned = _FUNC_RESULT_CLOSED_RE.sub("", raw)
    cleaned = _FUNC_RESULT_OPEN_TAIL_RE.sub("", cleaned)
    return cleaned


def normalize_aistudio_build_url(url_or_uuid: str) -> str:
    """Normalize AI Studio Build applet URLs to disable resource-heavy Preview iframe (E-02).

    Target canonical form:
      https://aistudio.google.com/apps/<uuid>?showAssistant=true&showCode=true
    """
    raw = str(url_or_uuid or "").strip()
    if not raw:
        return "https://aistudio.google.com/apps"
    if _AISTUDIO_UUID_RE.match(raw):
        return f"https://aistudio.google.com/apps/{raw}?showAssistant=true&showCode=true"

    parts = urlsplit(raw)
    host = (parts.netloc or "").lower()
    if host != "aistudio.google.com":
        return raw

    path = re.sub(r"^/app/apps/", "/apps/", parts.path or "/")
    m = re.match(r"^/apps/([^/?#]+)", path)
    if not m or m.group(1).lower() in ("", "bundled"):
        return urlunsplit((parts.scheme or "https", parts.netloc, path, parts.query, parts.fragment))

    app_id = m.group(1)
    kept_pairs = [
        (k, v)
        for (k, v) in parse_qsl(parts.query, keep_blank_values=True)
        if k.lower() not in ("showpreview", "showassistant", "showcode")
    ]
    kept_pairs.append(("showAssistant", "true"))
    kept_pairs.append(("showCode", "true"))
    norm_query = urlencode(kept_pairs)
    return urlunsplit((parts.scheme or "https", parts.netloc, f"/apps/{app_id}", norm_query, parts.fragment))


@dataclass(frozen=True)
class Route8515Decision:
    action: str  # "dispatch" | "defer_until_build_reset" | "pause_quota" | "emergency_stop_downgrade" | "no_healthy_pool"
    pool: str | None
    mode: str  # "batch" | "interactive"
    solo_ultra_mode: bool
    pre_reset_drain_sprint: bool
    minutes_to_build_reset: float
    target_weight_split: str
    reason: str


def select_85_15_route(
    task_type: str,
    *,
    build_available: bool,
    build_exhausted_today: bool = False,
    build_exhausted_at: str | None = None,
    gemini_available: bool = False,
    gemini_5h_pct: float = 0.0,
    gemini_weekly_pct: float = 0.0,
    cli_pi_available: bool = False,
    cli_monthly_remaining_pct: float = 0.0,
    mode: Literal["batch", "interactive"] | str = "batch",
    exclude_pools: set[str] | frozenset[str] | None = None,
    hydrogen_downgrade_streak: int = 0,
    now_utc: datetime.datetime | None = None,
) -> Route8515Decision:
    """Two-tier Build-First 85/15 (batch) & 70/30 (interactive) Dynamic Quota Router (E-01/E-06)."""
    eff_mode = "interactive" if str(mode or "").strip().lower() == "interactive" else "batch"
    excluded = set(exclude_pools or set()) | set(LOCKED_ROUTER_POOLS)
    mins_to_reset = get_aistudio_reset_countdown_minutes(now_utc)
    drain_sprint = is_pre_reset_drain_window(now_utc)

    eff_build_exhausted = bool(build_exhausted_today)
    if build_exhausted_at is not None:
        eff_build_exhausted = is_exhausted_in_current_aistudio_cycle(build_exhausted_at, now_utc)

    build_ok = bool(build_available) and (not eff_build_exhausted) and ("aistudio_build" not in excluded)
    cli_ok = bool(cli_pi_available) and float(cli_monthly_remaining_pct) > POOL_C_MIN_REMAINING_PCT and ("cli_pi" not in excluded)
    gemini_downgraded = int(hydrogen_downgrade_streak) >= 2
    solo = (not build_ok) and (not cli_ok) and bool(gemini_available) and ("gemini_web" not in excluded)
    solo_hard_5h = float(SOLO_HUMAN_RESERVE_PROFILE["hardBrakeUsed5hPct"])
    solo_heavy_defer_5h = float(SOLO_HUMAN_RESERVE_PROFILE["heavyDeferUsed5hPct"])
    batch_soft_5h = float(BATCH_85_15_PROFILE["softBrakeUsed5hPct"])
    weekly_hard = float(BATCH_85_15_PROFILE["maxUsedWeeklyPct"])

    if gemini_downgraded and (not build_ok) and (not cli_ok):
        return Route8515Decision(
            action="emergency_stop_downgrade",
            pool=None,
            mode=eff_mode,
            solo_ultra_mode=solo,
            pre_reset_drain_sprint=drain_sprint,
            minutes_to_build_reset=mins_to_reset,
            target_weight_split="0/0_emergency_stop",
            reason=f"Gemini Web confirmed Hydrogen/weak downgrade ({hydrogen_downgrade_streak} frames >= 2) and Build/CLI unavailable.",
        )

    if solo:
        if float(gemini_5h_pct) >= solo_hard_5h or float(gemini_weekly_pct) >= weekly_hard:
            return Route8515Decision(
                action="pause_quota",
                pool=None,
                mode=eff_mode,
                solo_ultra_mode=True,
                pre_reset_drain_sprint=drain_sprint,
                minutes_to_build_reset=mins_to_reset,
                target_weight_split="0/100_solo_ultra",
                reason=f"SOLO_ULTRA_MODE hard brake: 5h={gemini_5h_pct:.0f}% (>={solo_hard_5h:.0f}%) or weekly={gemini_weekly_pct:.0f}% (>={weekly_hard:.0f}%).",
            )
        if task_type in HEAVY_SOLO_DEFER_TASKS and float(gemini_5h_pct) >= solo_heavy_defer_5h:
            return Route8515Decision(
                action="defer_until_build_reset",
                pool=None,
                mode=eff_mode,
                solo_ultra_mode=True,
                pre_reset_drain_sprint=drain_sprint,
                minutes_to_build_reset=mins_to_reset,
                target_weight_split="0/100_solo_ultra",
                reason=f"SOLO_ULTRA_MODE defers heavy {task_type} at 5h={gemini_5h_pct:.0f}% (>={solo_heavy_defer_5h:.0f}%); {mins_to_reset:.0f}m until 00:10 PT Build reset.",
            )

    gemini_cap = solo_hard_5h if solo else batch_soft_5h
    gemini_ok = (
        (not gemini_downgraded)
        and bool(gemini_available)
        and ("gemini_web" not in excluded)
        and float(gemini_5h_pct) < gemini_cap
        and float(gemini_weekly_pct) < weekly_hard
    )

    def _healthy(p: str) -> bool:
        if p == "aistudio_build":
            return build_ok
        if p == "gemini_web":
            return gemini_ok
        if p == "cli_pi":
            return cli_ok
        return False

    if drain_sprint and build_ok:
        order: tuple[str, ...] = ("aistudio_build", "gemini_web", "cli_pi")
        split_label = "95/5_drain_sprint"
    elif eff_mode == "interactive":
        split_label = "70/30_interactive"
        if (
            task_type in INTERACTIVE_70_30_FAST_TASKS
            or task_type in ("architect-spec", "judge-review")
        ) and float(gemini_5h_pct) < 60.0:
            order = ("gemini_web", "aistudio_build", "cli_pi")
        else:
            order = ("aistudio_build", "gemini_web", "cli_pi")
    else:
        split_label = "0/100_solo_ultra" if solo else "85/15"
        order = BATCH_85_15_MATRIX.get(task_type, BATCH_85_15_MATRIX["local-debug"])

    for pool in order:
        if _healthy(pool):
            return Route8515Decision(
                action="dispatch",
                pool=pool,
                mode=eff_mode,
                solo_ultra_mode=solo,
                pre_reset_drain_sprint=drain_sprint,
                minutes_to_build_reset=mins_to_reset,
                target_weight_split=split_label,
                reason=(
                    f"Selected {pool} for {task_type} (mode={eff_mode}, split={split_label}, "
                    f"drain_sprint={drain_sprint}, reset_in={mins_to_reset:.0f}m)."
                ),
            )

    return Route8515Decision(
        action="no_healthy_pool",
        pool=None,
        mode=eff_mode,
        solo_ultra_mode=solo,
        pre_reset_drain_sprint=drain_sprint,
        minutes_to_build_reset=mins_to_reset,
        target_weight_split=split_label,
        reason=f"No healthy non-locked pool for {task_type} (mode={eff_mode}, excluded={sorted(exclude_pools or set())}).",
    )


def _env_or_const_int(env_name: str, default_val: int) -> int:
    raw = (os.environ.get(env_name) or "").strip()
    if not raw:
        return int(default_val)
    try:
        return max(1, int(raw))
    except ValueError:
        return int(default_val)


def _coerce_epoch_sec(val: Any) -> float | None:
    if val is None or isinstance(val, bool) or val == "":
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        return (f / 1000.0) if f > 1e12 else f
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return None
        try:
            f = float(s)
            return (f / 1000.0) if f > 1e12 else f
        except ValueError:
            dt = _parse_iso(s)
            return dt.timestamp() if dt is not None else None
    return None


@dataclass(frozen=True)
class GeminiQuotaEffectiveState:
    raw_five_hour_pct: float
    pessimistic_pct: float
    effective_five_hour_pct: float
    is_stale: bool
    age_sec: float
    throttle_gemini_pool: bool
    require_usage_refresh: bool
    reason: str


def evaluate_effective_gemini_quota(
    raw_quota_state: dict[str, Any] | None,
    recent_5h_ledger_stats: dict[str, Any] | None,
    now_ts: float | None = None,
) -> GeminiQuotaEffectiveState:
    """Combine /usage snapshot with 5h local ledger consumption to prevent blind pool drain."""
    q_obj = raw_quota_state if isinstance(raw_quota_state, dict) else {}
    l_obj = recent_5h_ledger_stats if isinstance(recent_5h_ledger_stats, dict) else {}
    cur_now = float(now_ts) if now_ts is not None else time.time()

    max_age_sec = _env_or_const_int("HARNESS_GEMINI_USAGE_MAX_AGE_SEC", GEMINI_USAGE_MAX_AGE_SEC)
    input_budget = _env_or_const_int("HARNESS_GEMINI_5H_INPUT_BUDGET", GEMINI_PESSIMISTIC_5H_INPUT_BUDGET)
    turn_budget = _env_or_const_int("HARNESS_GEMINI_5H_TURN_BUDGET", GEMINI_PESSIMISTIC_5H_TURN_BUDGET)

    raw_pct_val = q_obj.get("fiveHourPct")
    if raw_pct_val is None:
        raw_pct_val = q_obj.get("five_hour_pct", q_obj.get("raw_five_hour_pct", 0.0))
    try:
        raw_pct = max(0.0, min(100.0, float(raw_pct_val or 0.0)))
    except (TypeError, ValueError):
        raw_pct = 0.0

    captured_raw = q_obj.get("capturedAt")
    if captured_raw is None:
        captured_raw = q_obj.get("captured_at", q_obj.get("updatedAt"))
    captured_ts = _coerce_epoch_sec(captured_raw)
    if captured_ts is None:
        is_stale = True
        age_sec = 999999.0
    else:
        age_sec = round(max(0.0, cur_now - captured_ts), 1)
        is_stale = age_sec > float(max_age_sec)

    sum_in_raw = l_obj.get("gemini_sum_input_tokens")
    if sum_in_raw is None:
        sum_in_raw = l_obj.get("sum_input_tokens", l_obj.get("prompt_tokens", 0))
    turns_raw = l_obj.get("gemini_managed_turns")
    if turns_raw is None:
        turns_raw = l_obj.get("managed_turns", l_obj.get("turns", 0))
    try:
        gemini_sum_input_tokens = max(0, int(sum_in_raw or 0))
    except (TypeError, ValueError):
        gemini_sum_input_tokens = 0
    try:
        gemini_managed_turns = max(0, int(turns_raw or 0))
    except (TypeError, ValueError):
        gemini_managed_turns = 0

    pessimistic_pct = round(
        min(
            100.0,
            max(
                gemini_sum_input_tokens / float(max(1, input_budget)),
                gemini_managed_turns / float(max(1, turn_budget)),
            )
            * 100.0,
        ),
        2,
    )
    effective_pct = round(max(raw_pct, pessimistic_pct), 2)
    throttle = bool(effective_pct >= 85.0 or (is_stale and gemini_managed_turns >= turn_budget))
    require_refresh = bool(is_stale)

    reasons: list[str] = []
    if throttle:
        reasons.append("gemini_5h_pessimistic_circuit_open")
    if is_stale:
        reasons.append(f"usage_stale(age={age_sec:.0f}s>{max_age_sec}s)")
    else:
        reasons.append(f"usage_fresh(age={age_sec:.0f}s)")
    reasons.append(
        f"raw={raw_pct:.1f}%,pessimistic={pessimistic_pct:.1f}%(in={gemini_sum_input_tokens},turns={gemini_managed_turns}),eff={effective_pct:.1f}%"
    )
    return GeminiQuotaEffectiveState(
        raw_five_hour_pct=raw_pct,
        pessimistic_pct=pessimistic_pct,
        effective_five_hour_pct=effective_pct,
        is_stale=is_stale,
        age_sec=age_sec,
        throttle_gemini_pool=throttle,
        require_usage_refresh=require_refresh,
        reason="; ".join(reasons),
    )


def check_session_rotation_policy(
    *,
    agent_managed: bool,
    tab_id: int,
    app_id: str = "",
    current_ctx_tokens: int = 0,
    turn_count: int = 0,
) -> dict[str, Any]:
    """Enforce 80K/30-turn auto-handoff rotation strictly on agentManaged background tabs.

    Human manual chat tabs (agent_managed=False) and protected Build apps (c076e051 / 96f9ea4b)
    NEVER trigger automatic session rotation.
    """
    _ = tab_id
    if (os.environ.get("HARNESS_DISABLE_AUTO_ROTATION") or "").strip() == "1":
        return {"action": "none", "advisory": False, "reason": "disabled_by_env"}

    max_ctx = _env_or_const_int("HARNESS_MANAGED_MAX_CTX_TOKENS", MANAGED_SESSION_MAX_CTX_TOKENS)
    max_turns = _env_or_const_int("HARNESS_MANAGED_MAX_TURNS", MANAGED_SESSION_MAX_TURNS)
    ctx_val = max(0, int(current_ctx_tokens or 0))
    turns_val = max(0, int(turn_count or 0))
    over_budget = (ctx_val >= max_ctx) or (turns_val >= max_turns)

    app_low = str(app_id or "").lower()
    is_protected = any(k in app_low for k in PROTECTED_APP_IDS)
    if is_protected or not bool(agent_managed):
        return {
            "action": "none",
            "advisory": bool(over_budget),
            "reason": "human_or_protected_tab",
        }

    if over_budget:
        return {
            "action": "rotate_handoff",
            "advisory": True,
            "reason": f"ctx={ctx_val},turns={turns_val}",
        }

    return {
        "action": "none",
        "advisory": False,
        "reason": "within_budget",
    }

