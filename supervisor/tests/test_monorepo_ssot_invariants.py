# -*- coding: utf-8 -*-
"""Wave 3 W3-4: Monorepo SSOT Anti-Drift Invariants & I-12 32-Combo FSM Completeness Tests.

Verifies:
1. Zero legacy repository paths (`_harness` / `antigravity-web-supervisor`) in active code/config/skills.
2. Exact cross-language SSOT alignment between `config/harness-policy.json`, Python control plane,
   `local-runtime` Node gateways/shims, and TypeScript workspace packages.
3. Strict hierarchical timeout inequalities (no inverted soft/hard/long-poll/GAS ceilings).
4. Protected AI Studio App IDs (`c076e051`, `96f9ea4b`) and hard new-app creation blocker (`I-17`).
5. Single-source deduplication (no redundant `supervisor/codegraph.json` or duplicate `ecosystem-router.json`).
6. I-12 32-combination worker health FSM completeness (all 2^5 combinations map deterministically).
"""

from __future__ import annotations

import itertools
import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
MCP_DIR = REPO_ROOT / "supervisor" / "mcp"
if str(MCP_DIR) not in sys.path:
    sys.path.insert(0, str(MCP_DIR))

import bd_dispatcher as disp  # noqa: E402
import harness_policy  # noqa: E402
import mode_state  # noqa: E402
import supervisor_mcp as sup  # noqa: E402
import token_ledger  # noqa: E402
from transport import quota_policy  # noqa: E402


def test_ssot_policy_python_parity():
    pol = harness_policy.load_harness_policy(reload=True)
    assert pol["schemaVersion"] == 1
    assert pol["monorepoRootName"] == "gemigravity-mcp-harness"

    rot_tok = pol["sessionRotation"]["contextTokens"]
    rot_dom = pol["sessionRotation"]["domNodes"]
    rot_heap = pol["sessionRotation"]["jsHeapMb"]
    rot_turns = pol["sessionRotation"]["turns"]
    qp = pol["quotaProfiles"]

    # Monotonic watermark & brake ordering invariants (zero hardcoded magic numbers)
    assert 0 < rot_tok["preDispatch"] < rot_tok["midTaskSoft"] < rot_tok["hardRotate"] <= rot_tok["hardLimit"]
    assert 0 < rot_tok["geminiCarbonRotate"] < rot_tok["hardRotate"]
    assert 0 < rot_dom["preDispatch"] < rot_dom["midTaskSoft"] < rot_dom["hardRotate"]
    assert 0 < rot_heap["preDispatch"] < rot_heap["midTaskSoft"] < rot_heap["hardRotate"]
    assert 0 < rot_turns["preDispatch"] <= rot_turns["managedMax"] < rot_turns["buildOomMedium"] < rot_turns["buildOomHigh"]
    assert 0 < qp["geminiSoftBrakeUsed5hPct"] < qp["geminiHardBrakeUsed5hPct"] <= 100

    # Python control-plane live SSOT binding across bd_dispatcher, quota_policy, token_ledger, and supervisor_mcp
    assert disp.PRE_DISPATCH_ROTATE_TOKENS == rot_tok["preDispatch"]
    assert disp.GEMINI_CARBON_ROTATE_TOKENS == rot_tok["geminiCarbonRotate"]
    assert disp.MID_TASK_CEILING_TOKENS == rot_tok["midTaskSoft"]
    assert disp.HARD_ROTATE_TOKENS == rot_tok["hardRotate"]
    assert disp.PRE_DISPATCH_ROTATE_DOM_NODES == rot_dom["preDispatch"]
    assert disp.MID_TASK_CEILING_DOM_NODES == rot_dom["midTaskSoft"]
    assert disp.HARD_ROTATE_DOM_NODES == rot_dom["hardRotate"]
    assert disp.PRE_DISPATCH_ROTATE_HEAP_MB == rot_heap["preDispatch"]
    assert disp.MID_TASK_CEILING_HEAP_MB == rot_heap["midTaskSoft"]
    assert disp.HARD_ROTATE_HEAP_MB == rot_heap["hardRotate"]
    assert disp.PRE_DISPATCH_ROTATE_TURNS == rot_turns["preDispatch"]

    assert quota_policy.MANAGED_SESSION_MAX_CTX_TOKENS == rot_tok["preDispatch"]
    assert quota_policy.MANAGED_SESSION_MAX_TURNS == rot_turns["managedMax"]
    assert token_ledger.LONG_CONTEXT_THRESHOLD == pol["pricingAndCache"]["longContextThresholdTokens"]
    assert token_ledger.HARD_ROTATE_TOKENS == rot_tok["hardRotate"]

    assert sup.CONTEXT_TOKEN_LIMIT == rot_tok["hardLimit"]
    assert sup.LONG_CONTEXT_SOFT_THRESHOLD == rot_tok["midTaskSoft"]
    assert sup.ROTATE_NOW_THRESHOLD == rot_tok["hardRotate"]
    assert sup.GEMINI_CARBON_ROTATE_TOKENS == rot_tok["geminiCarbonRotate"]
    assert sup.GEMINI_QUOTA_SOFT_BRAKE_PCT == qp["geminiSoftBrakeUsed5hPct"]
    assert sup.GEMINI_QUOTA_HARD_BRAKE_PCT == qp["geminiHardBrakeUsed5hPct"]
    assert sup.GEMINI_QUOTA_CACHE_TTL_SEC == float(qp["geminiQuotaCacheTtlSec"])

    # Protected App IDs SSOT across all Python modules
    expected_ids = set(harness_policy.get_protected_app_ids())
    assert {"c076e051", "96f9ea4b"}.issubset(expected_ids)
    assert expected_ids.issubset(set(quota_policy.PROTECTED_APP_IDS))
    for pid in expected_ids:
        assert any(pid in m for m in disp.PROTECTED_APP_MARKERS)


def test_ssot_policy_ts_and_local_runtime_parity():
    pol = harness_policy.load_harness_policy()

    # TypeScript shared-contracts imports config/harness-policy.json directly
    validators_ts = (REPO_ROOT / "packages" / "shared-contracts" / "src" / "validators.ts").read_text(encoding="utf-8")
    assert "config/harness-policy.json" in validators_ts
    assert "CREU_WEIGHTS_PRE_2027" in validators_ts
    assert "CREU_WEIGHTS_POST_2027" in validators_ts
    assert "GAS_TRIGGER_INTERVAL_MINUTES" in validators_ts

    # GAS validator uses structural inequality rather than brittle `!== 40`
    gas_ts = (REPO_ROOT / "packages" / "google-core-bridge" / "src" / "gas-validator.ts").read_text(encoding="utf-8")
    assert "maxStaleMinutes !== 40" not in gas_ts
    assert "GAS_TRIGGER_INTERVAL_MINUTES + GAS_MIN_JITTER_MARGIN_MINUTES" in gas_ts

    # Local-runtime modules load SSOT dynamically via local-runtime/harness-policy.mjs
    import subprocess

    caps = pol["outputCaps"]
    ports = pol["ports"]
    timeouts = pol["timeouts"]
    assert 0 < caps["astSkeletonBudgetBytes"] < caps["fileSkeletonDefaultBudgetBytes"] < caps["fileSkeletonHardMaxBytes"] <= caps["repoMapLiveMaxBytes"]
    assert 0 < caps["shimExecDefaultCapBytes"] < caps["shimGeneralCapBytes"] < caps["shimExecStructuredCapBytes"]

    lr_probe = (
        "import { PORTS, OUTPUT_CAPS, TIMEOUTS } from './local-runtime/harness-policy.mjs';"
        "import { V05_DEFAULT_GENERAL_CAP_BYTES, V05_DEFAULT_EXEC_CAP_BYTES, V05_STRUCTURED_EXEC_CAP_BYTES, computePythonSoftTimeoutSec, resolveGatewayExecCeilingMs } from './local-runtime/harness-stdio-shim.mjs';"
        "import { DEFAULT_SKELETON_BUDGET_BYTES, HARD_MAX_SKELETON_BYTES } from './local-runtime/ast-skeleton.mjs';"
        "import { computeBridgeCallTimeoutMs } from './local-runtime/peer-send-tool.mjs';"
        "console.log(JSON.stringify({"
        "  generalCap: V05_DEFAULT_GENERAL_CAP_BYTES,"
        "  execCap: V05_DEFAULT_EXEC_CAP_BYTES,"
        "  structCap: V05_STRUCTURED_EXEC_CAP_BYTES,"
        "  skelDefault: DEFAULT_SKELETON_BUDGET_BYTES,"
        "  skelHard: HARD_MAX_SKELETON_BYTES,"
        "  pySoftMax: computePythonSoftTimeoutSec({ timeoutMs: 999000 }),"
        "  ceilEdge3006: resolveGatewayExecCeilingMs('edge3006-ctx'),"
        "  ceilSlot1: resolveGatewayExecCeilingMs('slot1-ctx'),"
        "  ceilMcp: resolveGatewayExecCeilingMs('mcp'),"
        "  pySoftEdge3006: computePythonSoftTimeoutSec({ timeoutMs: 240000 }, 'edge3006-ctx'),"
        "  hubDefault: computeBridgeCallTimeoutMs({}),"
        "  hubMax: computeBridgeCallTimeoutMs({ timeoutMs: 999000 }),"
        "  hubPort: PORTS.geminiStreamableHub,"
        "  inlineSkel: OUTPUT_CAPS.astSkeletonBudgetBytes,"
        "  pySoftDef: TIMEOUTS.pythonSoftDefaultSec"
        "}));"
    )
    lr_proc = subprocess.run(
        ["node", "--input-type=module", "-e", lr_probe],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=20,
    )
    assert lr_proc.returncode == 0, f"local-runtime SSOT probe failed: {lr_proc.stderr}"
    lr_vals = json.loads(lr_proc.stdout.strip().splitlines()[-1])
    assert lr_vals == {
        "generalCap": caps["shimGeneralCapBytes"],
        "execCap": caps["shimExecDefaultCapBytes"],
        "structCap": caps["shimExecStructuredCapBytes"],
        "skelDefault": caps["fileSkeletonDefaultBudgetBytes"],
        "skelHard": caps["fileSkeletonHardMaxBytes"],
        "pySoftMax": timeouts["pythonSoftMaxSec"],
        "ceilEdge3006": 105000,
        "ceilSlot1": 85000,
        "ceilMcp": None,
        "pySoftEdge3006": 100,
        "hubDefault": timeouts["hubDefaultTimeoutMs"],
        "hubMax": timeouts["hubDynamicMaxTimeoutMs"],
        "hubPort": ports["geminiStreamableHub"],
        "inlineSkel": caps["astSkeletonBudgetBytes"],
        "pySoftDef": timeouts["pythonSoftDefaultSec"],
    }

    # Gateway JSON files stay aligned with SSOT ports & requestTimeout
    gw_3006 = json.loads((REPO_ROOT / "local-runtime" / "gateway-edge3006.json").read_text(encoding="utf-8"))
    gw_slot1 = json.loads((REPO_ROOT / "local-runtime" / "gateway-slot1.json").read_text(encoding="utf-8"))
    assert gw_3006["port"] == ports["aiStudioSseGateway"]
    assert gw_slot1["port"] == ports["oauthReserveSlot1"]
    assert gw_3006["mcpServers"]["edge"]["requestTimeout"] == timeouts["gatewayEdge3006TimeoutSec"] * 1000 == 110000
    assert timeouts["gatewayEdge3006TimeoutSec"] <= 115
    assert gw_slot1["mcpServers"]["slot1"]["requestTimeout"] == timeouts["gatewaySlot1TimeoutSec"] * 1000 == 90000
    assert timeouts["gatewaySlot1TimeoutSec"] <= 90

    # Deduplication invariants: no duplicate ecosystem-router.json or redundant supervisor/codegraph.json
    assert not (REPO_ROOT / "supervisor" / "codegraph.json").exists(), "Redundant supervisor/codegraph.json must stay deleted"
    assert not (REPO_ROOT / "packages" / "ultra-ecosystem-kit" / "assets" / "ecosystem-router.json").exists(), (
        "Duplicate packages/ultra-ecosystem-kit/assets/ecosystem-router.json must stay deleted"
    )
    assert (REPO_ROOT / "local-runtime" / "ecosystem" / "ecosystem-router.json").is_file()
    router_ts = (REPO_ROOT / "packages" / "ultra-ecosystem-kit" / "src" / "router-engine.ts").read_text(encoding="utf-8")
    assert "local-runtime/ecosystem/ecosystem-router.json" in router_ts


def test_timeout_hierarchy_inequalities():
    pol = harness_policy.load_harness_policy()
    t = pol["timeouts"]

    # Layer ordering: python soft < shim default < hub default < hub dynamic max
    assert t["pythonSoftDefaultSec"] < t["shimDefaultTimeoutSec"]
    assert t["shimDefaultTimeoutSec"] * 1000 < t["hubDefaultTimeoutMs"]
    assert t["pythonSoftMaxSec"] * 1000 < t["hubDynamicMaxTimeoutMs"]

    # Long-poll inequality: both policy AND live supervisor_mcp constants must stay strictly below gateway timeout - margin
    gw_3006 = json.loads((REPO_ROOT / "local-runtime" / "gateway-edge3006.json").read_text(encoding="utf-8"))
    live_gw_timeout_sec = gw_3006["mcpServers"]["edge"]["requestTimeout"] / 1000.0
    assert t["superviseLongPollMaxSec"] <= t["gatewayEdge3006TimeoutSec"] - t["gatewayLongPollSafetyMarginSec"]
    assert t["superviseLongPollDefaultSec"] <= t["superviseLongPollMaxSec"]
    assert sup._SUPERVISE_LONG_POLL_DEFAULT_SEC == t["superviseLongPollDefaultSec"]
    assert sup._SUPERVISE_LONG_POLL_MAX_SEC == t["superviseLongPollMaxSec"]
    assert sup._SUPERVISE_LONG_POLL_STEP_SEC == float(t["superviseLongPollStepSec"])
    assert sup.MAX_SLICE_TIMEOUT_SEC == t["maxSliceTimeoutSec"]
    assert sup.BRIDGE_RPC_DEFAULT_SEC == float(t["bridgeRpcDefaultSec"])
    assert sup._SUPERVISE_LONG_POLL_DEFAULT_SEC <= sup._SUPERVISE_LONG_POLL_MAX_SEC <= live_gw_timeout_sec - t["gatewayLongPollSafetyMarginSec"]

    # GAS dead-man's switch inequality: MAX_STALE_MINUTES >= triggerInterval + minJitterMargin
    gs_src = (REPO_ROOT / "packages" / "google-core-bridge" / "assets" / "deadmans-switch.gs").read_text(encoding="utf-8")
    m = re.search(r"MAX_STALE_MINUTES\s*=\s*(\d+)", gs_src)
    assert m, "MAX_STALE_MINUTES not found in deadmans-switch.gs"
    assert int(m.group(1)) >= t["gasTriggerIntervalMinutes"] + t["gasMinJitterMarginMinutes"]


def test_new_app_creation_hard_blocker_and_protected_apps():
    pol = harness_policy.load_harness_policy()
    assert pol["protectedApps"]["forbidAutoNewApp"] is True

    for forbidden in ("new_app", "https://aistudio.google.com/apps/new", "https://aistudio.google.com/apps/new?foo=1"):
        blocked = False
        try:
            disp.assert_no_new_app_navigation(forbidden)
        except ValueError:
            blocked = True
        assert blocked, f"Expected assert_no_new_app_navigation to block {forbidden!r}"

    # Allowed in-app reset action and existing UUIDs must pass cleanly
    disp.assert_no_new_app_navigation("new_session")
    disp.assert_no_new_app_navigation("https://aistudio.google.com/apps/da2b0204-708b-42a9-a8f6-64071a05a803")


def test_zero_legacy_repo_paths_in_active_source():
    legacy_re = re.compile(r"Agent-Studio[/\\]+(?:_harness|antigravity-web-supervisor)", re.I)
    active_dirs = [
        REPO_ROOT / "local-runtime",
        REPO_ROOT / "packages",
        REPO_ROOT / "apps",
        REPO_ROOT / "skills",
        REPO_ROOT / "config",
        REPO_ROOT / "scripts",
        REPO_ROOT / "supervisor" / "mcp",
        REPO_ROOT / "supervisor" / "bridge",
        REPO_ROOT / "supervisor" / "extension",
        REPO_ROOT / "supervisor" / "skills",
        REPO_ROOT / "supervisor" / "scripts",
    ]
    exempt_names = {"test_monorepo_ssot_invariants.py", "test-shim-v05-guards.mjs", "EXTENSION_NOFOCUS_AUDIT.md"}
    hits: list[str] = []
    agents_md = REPO_ROOT / "AGENTS.md"
    if agents_md.is_file() and legacy_re.search(agents_md.read_text(encoding="utf-8", errors="ignore")):
        hits.append("AGENTS.md")
    for base in active_dirs:
        if not base.exists():
            continue
        for p in base.rglob("*"):
            if not p.is_file() or p.name in exempt_names:
                continue
            if any(part in ("node_modules", "dist", "__pycache__", ".git", ".runtime") for part in p.parts):
                continue
            if p.suffix.lower() not in (".py", ".ts", ".tsx", ".js", ".mjs", ".json", ".ps1", ".md"):
                continue
            txt = p.read_text(encoding="utf-8", errors="ignore")
            if legacy_re.search(txt):
                hits.append(str(p.relative_to(REPO_ROOT)))
    assert hits == [], f"Found legacy repo paths in active files: {hits}"


def test_i12_32_combination_worker_fsm_completeness():
    """Exhaustive 2^5 = 32-state completeness check on supervisor_mcp._classify_health."""
    allowed_diagnoses = {
        "working",
        "working_context_200k_warning",
        "working_oom_warning",
        "working_plan_b_pending",
        "needs_rescue",
        "stalled",
        "stalled_after_submit",
        "done_sentinel",
        "done_context_200k_warning",
        "done_oom_warning",
        "healthy_idle",
        "context_limit_200k",
        "oom_high_risk",
        "waiting_for_peer",
    }

    now_ts = 1_800_000_000.0
    combos = list(itertools.product([False, True], repeat=5))
    assert len(combos) == 32

    seen_diagnoses: set[str] = set()
    for is_generating, has_pending_cards, has_composer_result, idle_over_35s, has_done_sentinel in combos:
        state = "generating" if is_generating else ("waiting_insert" if has_pending_cards else "idle")
        snap = {
            "ok": True,
            "mcpConnected": True,
            "agentManaged": True,
            "channelMode": "aistudio_build_app",
            "url": "https://aistudio.google.com/apps/da2b0204-708b-42a9-a8f6-64071a05a803",
            "state": state,
            "busy": is_generating,
            "stopVisible": is_generating,
            "pendingExecCards": 1 if has_pending_cards else 0,
            "pendingInsertButtons": 1 if has_pending_cards else 0,
            "composerHasResult": has_composer_result,
            "turnCount": 12,
            "lastTurnRole": "user" if (not is_generating and not has_done_sentinel) else "assistant",
            "sentinel": "DONE" if has_done_sentinel else None,
            "oomRisk": "low",
            "contextTokens": 42_000,
            "contextLimitTokens": 400_000,
            "watchdog": {
                "idleMs": 45_000 if idle_over_35s else 2_000,
                "lastEvent": "submit",
                "consecutiveFormatNudges": 0,
            },
            "network": {
                "source": "main_tap",
                "phase": "streaming" if is_generating else "idle",
                "httpStatus": 200,
                "lastChunkAt": now_ts - 1.0 if is_generating else 0.0,
            },
        }
        diag, rec = sup._classify_health(snap, {"consecutiveTailErrors": 0}, now_ts=now_ts)
        assert isinstance(diag, str) and diag in allowed_diagnoses, f"Unexpected diagnosis {diag!r} for combo={snap}"
        assert isinstance(rec, str) and len(rec.strip()) > 0
        seen_diagnoses.add(diag)

        # Invariant assertions across the state matrix:
        if has_composer_result and idle_over_35s and not is_generating:
            assert diag == "needs_rescue", f"Unsubmitted composer result idle >8s (not streaming) must trigger needs_rescue, got {diag}"
        elif has_done_sentinel and not is_generating and not has_pending_cards and not has_composer_result:
            assert diag == "done_sentinel", f"Clean idle DONE sentinel must return done_sentinel, got {diag}"
        elif is_generating and not has_composer_result:
            assert diag == "working", f"Actively generating worker without unsubmitted result must be working, got {diag}"

    # Verify FSM covers all key operational partitions
    assert {"working", "needs_rescue", "done_sentinel", "stalled_after_submit", "healthy_idle"}.issubset(seen_diagnoses)


def test_p1_1_gemini_silent_bridge_snapshot_never_triggers_mcp_proxy_disconnected():
    """[P1-1] Contract test: GeminiSilentDomAdapter snapshots (zero :3006 proxy) must NEVER trigger mcp_proxy_disconnected."""
    # 1) Updated v0.5 GeminiSilentDomAdapter inspect snapshot
    gemini_snap = {
        "ok": True,
        "site": "Gemini",
        "channelMode": "gemini",
        "adapterName": "GeminiSilentDomAdapter",
        "mcpProxyRequired": False,
        "mcpStatus": "not_applicable",
        "mcpConnected": True,
        "state": "idle",
        "busy": False,
        "turnCount": 2,
        "lastTurnRole": "assistant",
        "sentinel": "DONE",
    }
    diag, _ = sup._classify_health(gemini_snap, {"consecutiveTailErrors": 0})
    assert diag == "done_sentinel", f"Expected done_sentinel for GeminiSilentDomAdapter DONE turn, got {diag}"

    # 2) Pre-reload backward-compatibility: older Gemini tab still emitting mcpConnected=False
    legacy_unreloaded_gemini_snap = {
        "ok": True,
        "site": "Gemini",
        "channelMode": "gemini",
        "adapterName": "GeminiSilentDomAdapter",
        "mcpConnected": False,
        "mcpStatus": "unknown",
        "state": "generating",
        "busy": True,
    }
    diag_leg, _ = sup._classify_health(legacy_unreloaded_gemini_snap, {"consecutiveTailErrors": 0})
    assert diag_leg == "working", f"Un-reloaded Gemini silent tab must classify as working (not mcp_proxy_disconnected), got {diag_leg}"

    # 3) Positive control: AI Studio Build tab that genuinely requires :3006 MUST still report mcp_proxy_disconnected
    aistudio_disc_snap = {
        "ok": True,
        "site": "AI Studio",
        "channelMode": "aistudio_build_app",
        "adapterName": "AIStudioAdapter",
        "mcpProxyRequired": True,
        "mcpConnected": False,
        "mcpStatus": "disconnected",
        "state": "idle",
    }
    diag_ai, _ = sup._classify_health(aistudio_disc_snap, {"consecutiveTailErrors": 0})
    assert diag_ai == "mcp_proxy_disconnected"


def test_p2_1_and_p2_2_native_node_esm_json_imports_and_extension_ssot_watermarks():
    """[P2-1 / P2-2] Native Node ESM direct execution of TS JSON imports + package-mode token_ledger + supervisor_content.js watermarks."""
    import importlib
    import subprocess

    pol = harness_policy.load_harness_policy()

    # [P2-1] Native Node ESM runtime import (no Vite/Vitest bundler) + tsconfig rootDir lock
    tsc_cfg = json.loads((REPO_ROOT / "tsconfig.json").read_text(encoding="utf-8"))
    assert tsc_cfg.get("compilerOptions", {}).get("rootDir") == "."
    esm_probe = (
        "import { HARNESS_POLICY, CREU_WEIGHTS_PRE_2027 } from './packages/shared-contracts/src/index.ts';"
        "import { ecosystemRouterManifest } from './packages/ultra-ecosystem-kit/src/router-engine.ts';"
        "console.log(JSON.stringify({schema: HARNESS_POLICY.schemaVersion, uncached: CREU_WEIGHTS_PRE_2027.uncachedInput, router: ecosystemRouterManifest.schemaVersion}));"
    )
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", esm_probe],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=20,
    )
    assert proc.returncode == 0, f"Native Node ESM import failed: {proc.stderr}"
    parsed = json.loads(proc.stdout.strip().splitlines()[-1])
    assert parsed == {
        "schema": pol["schemaVersion"],
        "uncached": pol["pricingAndCache"]["creuWeights"]["pre2027"]["uncachedInput"],
        "router": 1,
    }

    # [P2-2] Package-qualified import `supervisor.mcp.token_ledger` works via relative import without broad except swallowing
    if str(REPO_ROOT) not in sys.path:
        sys.path.insert(0, str(REPO_ROOT))
    pkg_tl = importlib.import_module("supervisor.mcp.token_ledger")
    assert pkg_tl.LONG_CONTEXT_THRESHOLD == pol["pricingAndCache"]["longContextThresholdTokens"]
    tl_text = (REPO_ROOT / "supervisor" / "mcp" / "token_ledger.py").read_text(encoding="utf-8")
    tl_head = tl_text.split("MODEL_PRICING_PER_M", 1)[0]
    assert "from . import harness_policy" in tl_head
    assert "except ImportError:" in tl_head
    assert "except Exception:" not in tl_head

    # [P2-2] supervisor_content.js watermarks stay locked to config/harness-policy.json
    sc_text = (REPO_ROOT / "supervisor" / "extension" / "runtime" / "supervisor_content.js").read_text(encoding="utf-8")
    rot = pol["sessionRotation"]
    expected_js_constants = {
        "SSOT_PRE_DISPATCH_TOKENS": rot["contextTokens"]["preDispatch"],
        "CONTEXT_LIMIT_TOKENS": rot["contextTokens"]["hardLimit"],
        "SSOT_DOM_PRE_DISPATCH": rot["domNodes"]["preDispatch"],
        "SSOT_DOM_MID_SOFT": rot["domNodes"]["midTaskSoft"],
        "SSOT_DOM_HARD_ROTATE": rot["domNodes"]["hardRotate"],
        "SSOT_HEAP_PRE_MB": rot["jsHeapMb"]["preDispatch"],
        "SSOT_HEAP_MID_MB": rot["jsHeapMb"]["midTaskSoft"],
        "SSOT_HEAP_HARD_MB": rot["jsHeapMb"]["hardRotate"],
        "SSOT_MANAGED_MAX_TURNS": rot["turns"]["managedMax"],
        "SSOT_BUILD_OOM_MEDIUM_TURNS": rot["turns"]["buildOomMedium"],
        "SSOT_BUILD_OOM_HIGH_TURNS": rot["turns"]["buildOomHigh"],
    }
    for const_name, expected_val in expected_js_constants.items():
        assert f"const {const_name}={expected_val};" in sc_text, (
            f"supervisor_content.js drifted on {const_name}: expected {expected_val}"
        )
