#!/usr/bin/env node
/**
 * watch-peer-mission.mjs — Zero-Token Mission Group Guardian (G-02 + G-06)
 * Polls mission-group.json until status becomes "done" or "escalated",
 * and silently auto-rescues background tab stalls (focus + rescue) on the
 * currently active recipient without ever waking Antigravity for mechanical clicks.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__DIR, "..");
export const DEFAULT_GROUP_PATH = path.join(REPO_ROOT, ".runtime", "blackboard", "mission-group.json");
const SUPER_DIR = process.env.MCP_SUPERASSISTANT_DIR || path.join(os.homedir(), "mcp-superassistant");

const BRIDGE_BASE = process.env.SUPERVISOR_BRIDGE_BASE || "http://127.0.0.1:17755";
const BRIDGE_TOKEN_PATH =
  process.env.SUPERVISOR_BRIDGE_TOKEN_PATH ||
  path.join(SUPER_DIR, "supervisor-bridge.token");
const GROUP_PATH = process.argv[2] || DEFAULT_GROUP_PATH;

export function isAutoRescuableStuckComposer(insp) {
  if (!insp || typeof insp !== "object" || insp.state !== "idle") return false;
  if (insp.composerHeldByUserEdit === true) return false;
  const draftLen = Number(insp.composerDraftLen || 0);
  const idleMs = Number(insp?.watchdog?.idleMs || 0);
  if (draftLen <= 20 || idleMs < 22000) return false;
  const sample = String(insp.composerDraftPreview || insp.composerDraft || "");
  const hasProtocolFingerprint =
    insp.composerHasResult === true ||
    insp.composerHasPeerMsg === true ||
    sample.includes("<function_result") ||
    sample.includes("[PEER_MSG");
  return hasProtocolFingerprint;
}
const MAX_MIN = Number(process.argv[3] || 90);
const POLL_MS = 10000;

function readBridgeToken() {
  try {
    return fs.readFileSync(BRIDGE_TOKEN_PATH, "utf8").trim();
  } catch {
    return "";
  }
}

async function rpc(action, tabId, payload = {}, timeoutSec = 15) {
  try {
    const headers = { "Content-Type": "application/json", Accept: "application/json" };
    const tok = readBridgeToken();
    if (tok) headers["X-Supervisor-Token"] = tok;
    const res = await fetch(`${BRIDGE_BASE}/supervisor/rpc`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action, tabId: Number(tabId), payload, timeoutSec }),
    });
    return await res.json();
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const start = Date.now();
  const maxMs = MAX_MIN * 60 * 1000;
  const rescueCooldown = new Map();
const orphanRetryCount = new Map();
const orphanCooldown = new Map();
const idleReminded = new Map();
  let polls = 0;

  while (Date.now() - start < maxMs) {
    polls++;
    const group = JSON.parse(fs.readFileSync(GROUP_PATH, "utf8"));
    if (group.status === "done" || group.status === "escalated") {
      console.log(JSON.stringify({
        watcher: "peer_mission_v1",
        event: `mission_${group.status}`,
        missionId: group.missionId,
        hopCount: group.hopCount,
        verdict: group.verdict,
        completedBy: group.completedBy,
        finalFile: group.finalFile,
        finalSummary: group.finalSummary,
        elapsedSec: Math.round((Date.now() - start) / 1000),
      }, null, 2));
      process.exit(0);
    }

    const activeRole = group.lastRecipient || group.initialOwner || "carbon";
    const peer = group.peers?.[activeRole];
    if (peer?.tabId) {
      const insp = await rpc("inspect", peer.tabId);
      if (insp?.ok) {
        const idleMs = Number(insp?.watchdog?.idleMs || 0);
        const stuckComposer = isAutoRescuableStuckComposer(insp);
        const stuckCards = (insp.state === "waiting_insert" || insp.state === "plan_b_recovering" || Number(insp.pendingInsertButtons || 0) > 0 || Number(insp.pendingExecCards || 0) > 0) && idleMs >= 16000;
        if (stuckComposer || stuckCards) {
          const lastAt = rescueCooldown.get(peer.tabId) || 0;
          if (Date.now() - lastAt >= 25000) {
            rescueCooldown.set(peer.tabId, Date.now());
            await rpc("focus_worker", peer.tabId, {}, 10);
            await rpc("rescue", peer.tabId, {}, 15);
            console.error(`[auto-rescue] role=${activeRole} tab=${peer.tabId} reason=${stuckComposer ? "composer_stuck" : "cards_pending"} idleMs=${idleMs}`);
          }
        }
        // W6 + Issue #6: Strip folded <function_result> blocks before sentinel/prose checks
        const rawTail = String(insp.lastReplyTail || "");
        const tail = rawTail.replace(/<function_result\b[\s\S]*?<\/function_result>/gi, "").replace(/<function_result\b[\s\S]*$/gi, "");
        const hasPendingCards = Number(insp.pendingInsertButtons || 0) > 0 || Number(insp.pendingExecCards || 0) > 0;
        const droppedSubmit = insp.state === "idle" && !hasPendingCards && !tail.includes("[[SUPERVISOR_DONE]]") && idleMs >= 22000 && (
          insp.awaitingReplyAfterSubmit === true ||
          insp.lastTurnRole === "user" ||
          (rawTail.includes("<function_result") && !tail.trim())
        );
        if (droppedSubmit) {
          const retries = orphanRetryCount.get(peer.tabId) || 0;
          const lastOrphanAt = orphanCooldown.get(peer.tabId) || 0;
          if (retries < 2 && Date.now() - lastOrphanAt >= 35000) {
            orphanRetryCount.set(peer.tabId, retries + 1);
            orphanCooldown.set(peer.tabId, Date.now());
            await rpc("focus_worker", peer.tabId, {}, 10);
            await rpc("dispatch", peer.tabId, {
              prompt: "[Harness续推] 上一个工具结果已提交但未检测到助手回复（Issue #6），请基于已有结果继续推进任务。",
              injectInstructions: "never",
              autoSubmit: true,
              forceOverwriteDraft: false,
            }, 20);
            console.error(`[submit-drop-heal] role=${activeRole} tab=${peer.tabId} retry=${retries + 1}/2 idleMs=${idleMs}`);
          }
        }
        const orphanToolBlock = insp.state === "idle" && !hasPendingCards && idleMs >= 18000 && (
          insp.unexecutedToolCall === true || tail.includes("function_call_end")
        );
        if (orphanToolBlock) {
          const retries = orphanRetryCount.get(peer.tabId) || 0;
          const lastOrphanAt = orphanCooldown.get(peer.tabId) || 0;
          if (retries < 2 && Date.now() - lastOrphanAt >= 45000) {
            orphanRetryCount.set(peer.tabId, retries + 1);
            orphanCooldown.set(peer.tabId, Date.now());
            await rpc("focus_worker", peer.tabId, {}, 10);
            await rpc("dispatch", peer.tabId, {
              prompt: "[Harness自动纠偏] 你上一条回复包含未执行的 JSONL 工具块（可能因字面三反引号截断）。请重发单条合法 jsonl 工具调用，勿在 JSONL 字符串内裸写字面三反引号，长文档改用 write_file(append=true) 或 Python chr(96)*3。",
              injectInstructions: "never",
              autoSubmit: true,
              forceOverwriteDraft: false,
            }, 20);
            console.error(`[orphan-tool-heal] role=${activeRole} tab=${peer.tabId} retry=${retries + 1}/2 idleMs=${idleMs}`);
          }
        }
        // W6: Silent idle >= 120s without sentinel or peer-msg -> remind once, then escalate
        if (insp.state === "idle" && !hasPendingCards && !tail.includes("[[SUPERVISOR_DONE]]") && idleMs >= 120000) {
          const rem = idleReminded.get(peer.tabId) || { count: 0, at: 0 };
          if (rem.count === 0) {
            idleReminded.set(peer.tabId, { count: 1, at: Date.now() });
            await rpc("focus_worker", peer.tabId, {}, 10);
            await rpc("dispatch", peer.tabId, {
              prompt: `[Harness空转提醒] 你已静默空闲 ${Math.round(idleMs / 1000)}s 且未发出 peer-msg 或 [[SUPERVISOR_DONE]]。请立即继续执行当前任务或通过 peer-msg.mjs 交接。`,
              injectInstructions: "never",
              autoSubmit: true,
              forceOverwriteDraft: false,
            }, 20);
            console.error(`[idle-remind] role=${activeRole} tab=${peer.tabId} idleMs=${idleMs}`);
          } else if (Date.now() - rem.at >= 120000) {
            console.log(JSON.stringify({
              watcher: "peer_mission_v1",
              event: "peer_idle_stalled",
              missionId: group.missionId,
              activeRole,
              tabId: peer.tabId,
              hopCount: group.hopCount,
              idleMs,
              elapsedSec: Math.round((Date.now() - start) / 1000),
            }, null, 2));
            process.exit(3);
          }
        }
        // Fallback: if active peer emitted [[SUPERVISOR_DONE]] without running peer-msg done, wake host cleanly
        if (insp.state === "idle" && idleMs >= 25000 && tail.includes("[[SUPERVISOR_DONE]]") && group.hopCount > 0) {
          console.log(JSON.stringify({
            watcher: "peer_mission_v1",
            event: "peer_done_sentinel_fallback",
            missionId: group.missionId,
            activeRole,
            tabId: peer.tabId,
            hopCount: group.hopCount,
            finalFile: group.blackboard,
            elapsedSec: Math.round((Date.now() - start) / 1000),
          }, null, 2));
          process.exit(0);
        }
      }
    }
    await sleep(POLL_MS);
  }

  console.log(JSON.stringify({ watcher: "peer_mission_v1", event: "timeout", maxMin: MAX_MIN, groupPath: GROUP_PATH }));
  process.exit(2);
}

const isMainModule = Boolean(
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
);

if (isMainModule) {
  main().catch((e) => {
    console.error(String(e?.message || e));
    process.exit(1);
  });
}
