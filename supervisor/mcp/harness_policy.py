# -*- coding: utf-8 -*-
"""Monorepo Single-Source-of-Truth (SSOT) Policy Loader for Python Control Plane.

Loads `config/harness-policy.json` once (with optional reload) so `bd_dispatcher.py`,
`supervisor_mcp.py`, `mode_state.py`, `token_ledger.py`, and `transport/quota_policy.py`
share identical thresholds, ports, protected App IDs, and CREU weights with TypeScript.
"""

from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
POLICY_PATH = REPO_ROOT / "config" / "harness-policy.json"

_LOCK = threading.Lock()
_CACHED_POLICY: dict[str, Any] | None = None


def load_harness_policy(*, reload: bool = False) -> dict[str, Any]:
    """Load and cache `config/harness-policy.json`."""
    global _CACHED_POLICY
    with _LOCK:
        if _CACHED_POLICY is not None and not reload:
            return _CACHED_POLICY
        raw = POLICY_PATH.read_text(encoding="utf-8")
        data = json.loads(raw)
        if not isinstance(data, dict) or data.get("schemaVersion") != 1:
            raise ValueError(f"Invalid harness-policy.json at {POLICY_PATH}")
        _CACHED_POLICY = data
        return data


def get_protected_app_ids() -> tuple[str, ...]:
    """Return canonical short protected AI Studio App IDs (e.g. ('c076e051', '96f9ea4b'))."""
    pol = load_harness_policy()
    ids = pol.get("protectedApps", {}).get("appIds", [])
    return tuple(str(x).strip().lower() for x in ids if str(x).strip())


def get_protected_app_markers() -> tuple[str, ...]:
    """Return full UUIDs and short IDs for substring protection checks."""
    pol = load_harness_policy()
    prot = pol.get("protectedApps", {})
    markers: list[str] = []
    for u in prot.get("fullUuids", []):
        s = str(u).strip().lower()
        if s and s not in markers:
            markers.append(s)
        short = s.split("-", 1)[0]
        if short and short not in markers:
            markers.append(short)
    for a in prot.get("appIds", []):
        s = str(a).strip().lower()
        if s and s not in markers:
            markers.append(s)
    return tuple(markers)


def normalize_quota_pct_pair(
    *,
    used_pct: float | int | None = None,
    remaining_pct: float | int | None = None,
) -> dict[str, float]:
    """Normalize quota watermark into explicit dual `{usedPct, remainingPct}` (`used + remaining == 100`)."""
    if used_pct is not None:
        u = max(0.0, min(100.0, float(used_pct)))
    elif remaining_pct is not None:
        u = max(0.0, min(100.0, 100.0 - float(remaining_pct)))
    else:
        u = 0.0
    return {
        "usedPct": round(u, 2),
        "remainingPct": round(100.0 - u, 2),
    }


def get_quota_profile(profile_id: str | None = None) -> dict[str, Any]:
    """Return `BATCH_85_15` or `SOLO_HUMAN_RESERVE` profile dictionary from SSOT."""
    pol = load_harness_policy()
    qp = pol.get("quotaProfiles", {})
    profiles = qp.get("profiles", {})
    default_id = str(qp.get("defaultProfile") or "BATCH_85_15")
    key = str(profile_id or default_id).strip().upper()
    if key not in profiles:
        key = default_id
    return dict(profiles[key])
