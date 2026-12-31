#!/usr/bin/env node
/**
 * peer-msg.mjs — Zero-Token Peer-to-Peer Mission Group Bus (G-06)
 * Lets whitelisted web workers (e.g. Gemini Carbon <-> AI Studio Build Neon)
 * message each other directly by file pointer via local :17755 Bridge,
 * without routing bulky replies through Antigravity.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SUPER_DIR = process.env.MCP_SUPERASSISTANT_DIR || path.join(os.homedir(), "mcp-superassistant");
const BRIDGE_BASE = process.env.SUPERVISOR_BRIDGE_BASE || "http://127.0.0.1:17755";
const BRIDGE_TOKEN_PATH =
  process.env.SUPERVISOR_BRIDGE_TOKEN_PATH ||
  path.join(SUPER_DIR, "supervisor-bridge.token");
const DEFAULT_GROUP = "D:/Agent-Studio/gemigravity-mcp-harness/.runtime/blackboard/mission-group.json";
const LOG_PATH = "D:/Agent-Studio/gemigravity-mcp-harness/.runtime/blackboard/peer-chat-log.jsonl";
const MAX_SUMMARY_CHARS = 600;

function readBridgeToken() {
  try {
    return fs.readFileSync(BRIDGE_TOKEN_PATH, "utf8").trim();
  } catch {
    return "";
  }
}

function fileDigestMeta(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  const buf = fs.readFileSync(filePath);
  const lines = buf.toString("utf8").split(/\r?\n/).length;
  const sha8 = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);
  return ` (${buf.length} B, ${lines}L, sha256=${sha8})`;
}

function parseArgs(argv) {
  const cmd = argv[2] || "status";
  const opts = {};
  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        opts[k] = true;
      } else {
        opts[k] = next;
        i++;
      }
    }
  }
  return { cmd, opts };
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function appendLog(entry) {
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  fs.appendFileSync(LOG_PATH, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n", "utf8");
}

async function rpc(action, tabId, payload = {}, timeoutSec = 25) {
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  const tok = readBridgeToken();
  if (tok) headers["X-Supervisor-Token"] = tok;
  const res = await fetch(`${BRIDGE_BASE}/supervisor/rpc`, {
    method: "POST",
    headers,
    body: JSON.stringify({ action, tabId: Number(tabId), payload, timeoutSec }),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, status: res.status, raw: text.slice(0, 300) };
  }
}

async function main() {
  const { cmd, opts } = parseArgs(process.argv);
  const groupPath = opts.group || DEFAULT_GROUP;
  if (!fs.existsSync(groupPath)) {
    console.error(JSON.stringify({ ok: false, error: `Group config not found: ${groupPath}` }));
    process.exit(1);
  }
  const group = readJson(groupPath);

  if (cmd === "status") {
    console.log(JSON.stringify({
      ok: true,
      missionId: group.missionId,
      status: group.status || "active",
      hopCount: group.hopCount || 0,
      maxHops: group.maxHops || 6,
      peers: group.peers,
      blackboard: group.blackboard,
    }, null, 2));
    return;
  }

  if (cmd === "done" || cmd === "escalate") {
    const from = String(opts.from || "unknown");
    const summary = String(opts.summary || "").trim();
    const verdict = String(opts.verdict || (cmd === "done" ? "DONE" : "ESCALATE"));
    const file = opts.file || group.blackboard || "";
    if (!summary) {
      console.error(JSON.stringify({ ok: false, error: "--summary is required (<=600 chars)" }));
      process.exit(2);
    }
    group.status = cmd === "done" ? "done" : "escalated";
    group.completedAt = new Date().toISOString();
    group.completedBy = from;
    group.verdict = verdict;
    group.finalSummary = summary.slice(0, 1200);
    group.finalFile = file;
    writeJson(groupPath, group);
    appendLog({ event: cmd, missionId: group.missionId, from, verdict, file, summary: group.finalSummary });
    console.log(JSON.stringify({ ok: true, status: group.status, missionId: group.missionId, verdict, file }));
    return;
  }

  if (cmd === "send") {
    const from = String(opts.from || "").trim();
    const to = String(opts.to || "").trim();
    const summary = String(opts.summary || "").trim();
    const file = String(opts.file || group.blackboard || "").trim();
    const dryRun = Boolean(opts["dry-run"]);

    if (!from || !to || !group.peers?.[to]) {
      console.error(JSON.stringify({ ok: false, error: `Invalid --from/--to; allowed peers: ${Object.keys(group.peers || {}).join(", ")}` }));
      process.exit(2);
    }
    if (from === to) {
      console.error(JSON.stringify({ ok: false, error: "Cannot send message to self" }));
      process.exit(2);
    }
    if (!summary || summary.length > MAX_SUMMARY_CHARS) {
      console.error(JSON.stringify({ ok: false, error: `--summary required and must be <= ${MAX_SUMMARY_CHARS} chars (got ${summary.length}); put details in --file` }));
      process.exit(2);
    }
    if (file && !fs.existsSync(file)) {
      console.error(JSON.stringify({ ok: false, error: `Pointer file does not exist: ${file}` }));
      process.exit(2);
    }
    const maxHops = Number(group.maxHops || 6);
    const hopCount = Number(group.hopCount || 0);
    if (hopCount >= maxHops) {
      console.error(JSON.stringify({ ok: false, error: `HOP_LIMIT_REACHED (${hopCount}/${maxHops}); call 'peer-msg.mjs escalate' or 'done' instead.` }));
      process.exit(3);
    }

    const target = group.peers[to];
    const fileMeta = fileDigestMeta(file);
    const nextHop = hopCount + 1;
    const msg = [
      `[PEER_MSG mission=${group.missionId} runtime=local-mcp hop=${nextHop}/${maxHops} from=${from} -> to=${to}]`,
      file ? `共享黑板/产物指针：\`${file}\`${fileMeta}` : "",
      `对方摘要：${summary}`,
      ``,
      `协作指令（当前运行域为本机 MCP 网关，直接调工具读写本地文件；避免把已落盘正文在聊天框重复输出一遍）：`,
      `- 若需把施工结果或复核意见回传给 \`${from}\`：用 \`ctx_execute\` 跑 \`node D:/Agent-Studio/gemigravity-mcp-harness/local-runtime/peer-msg.mjs send --group "${groupPath}" --from ${to} --to ${from} --file "${file}" --summary "<=600字摘要"\` 直接回信（无需等总控中转）；`,
      `- **Write-Once & JSONL 防截断硬规**：凡已落盘内容，聊天框严禁复述正文或贴大段代码，仅输出 <=8 行指针回执；JSONL 字符串参数内严禁裸含字面三反引号，写长文档用 write_file(append=true) 或 Python chr(96)*3。`,
      `- 若已全部验收通过达成终局：跑 \`node D:/Agent-Studio/gemigravity-mcp-harness/local-runtime/peer-msg.mjs done --group "${groupPath}" --from ${to} --verdict PASS --summary "<=400字终验摘要"\` 并独占一行输出 \`[[SUPERVISOR_DONE]]\` 唤醒总控终验。`,
    ].filter(Boolean).join("\n");

    if (dryRun) {
      console.log(JSON.stringify({ ok: true, dryRun: true, targetTabId: target.tabId, nextHop, maxHops, messageChars: msg.length, preview: msg }, null, 2));
      return;
    }

    // 1. Inspect target to avoid interrupting active generation
    const insp = await rpc("inspect", target.tabId, {}, 15);
    if (insp?.ok && (insp.state === "generating" || insp.state === "tool_running" || insp.busy)) {
      console.error(JSON.stringify({ ok: false, error: `Target peer '${to}' (tabId=${target.tabId}) is currently busy (${insp.state}); retry shortly.` }));
      process.exit(4);
    }

    // 2. Focus target tab to bypass Windows Edge background throttling
    await rpc("focus_worker", target.tabId, {}, 10);

    // 3. Dispatch pointer message via native Bridge (never blindly 'never': use 'auto' or 'always' on 0-turn / tool-loss)
    const needAlways =
      Number(insp?.turnCount || 0) === 0 ||
      Number(insp?.toolResultCount || 0) === 0 ||
      String(insp?.sentinel || "") === "BLOCKED";
    const injectInstructions = needAlways ? "always" : "auto";
    const disp = await rpc("dispatch", target.tabId, {
      prompt: msg,
      injectInstructions,
      autoSubmit: true,
      forceOverwriteDraft: false,
    }, 28);

    if (!disp?.ok || !disp?.submitted) {
      console.error(JSON.stringify({ ok: false, error: "Bridge dispatch failed", dispatch: disp }));
      process.exit(5);
    }

    group.hopCount = nextHop;
    group.lastHopAt = new Date().toISOString();
    group.lastSender = from;
    group.lastRecipient = to;
    writeJson(groupPath, group);
    appendLog({ event: "send", missionId: group.missionId, hop: nextHop, from, to, tabId: target.tabId, file, summary });
    console.log(JSON.stringify({ ok: true, delivered: true, hop: nextHop, maxHops, to, tabId: target.tabId }));
    return;
  }

  console.error(JSON.stringify({ ok: false, error: `Unknown command: ${cmd}. Use status | send | done | escalate` }));
  process.exit(2);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: String(err?.message || err) }));
  process.exit(1);
});
