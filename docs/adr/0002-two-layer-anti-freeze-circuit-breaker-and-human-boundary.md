---
status: accepted
date: 2026-12-20
decision-makers: [Gemigravity Harness Team]
---

# ADR-0002: 24/7 双层防卡死断路器（28KB 工具输出落盘分流 + 浏览器串行限流）与“护航不越权”人类边界

## 一句话结论

所有工具返回在进入浏览器前先过两道硬闸门：网关垫片层超 `28KB` 自动落盘为临时文件并只回传首尾摘要与行号指针，浏览器扩展层再做 `28KB` 兜底截断与输入框串行互斥锁；同时严守“护航不越权”铁律——在人类自己打开的直聊标签页上，只做防卡死限流和右下角被动健康提示，绝不抢焦点、绝不改草稿、绝不自动关页或重置会话。

## 背景与痛点（发生了什么真问题）

- **大输出直接把网页渲染进程撑爆（Issue #8）**：一条没加限制的 `grep`、测试日志或整文件读取动辄几百 KB 甚至几 MB。一旦直接塞进网页 DOM 卡片和富文本输入框，Angular/Quill 会发生灾难性的同步重排，标签页瞬间假死甚至 OOM 崩溃——哪怕人类自己直聊挂着 MCP 工具也会中招。
- **多工具并发回填撞车**：同一轮多个工具几乎同时跑完时，并发调用 `insertText` 会互相覆盖输入框快照或把半截文本吞掉。
- **自动化越界干扰人类（Issue #9）**：人类平时也在同一个浏览器里自己开标签页聊天。如果后台回收器或纠偏看门狗分不清“哪个页归 Agent 管、哪个页是人类自己在聊”，就会发生偷改人类草稿、乱切窗口焦点甚至把人类聊了一半的标签页关掉的恶性事故。

## 最终决策（我们怎么定）

1. **第一层（MCP 网关垫片层 `harness-stdio-shim.mjs`）**：
   - 默认单次工具返回硬上限 `28672` 字节（28KB，可通过 `HARNESS_MAX_TOOL_OUTPUT_BYTES` 调整）。
   - 超限内容完整写入 `D:/Agent-Studio/_harness/artifacts/tool_spill_<ts>_<sha8>.txt`，向网页只返回前 4KB + 后 2KB + 精确的 `read_lines(path, start_line, end_line)` 按需切片指引；`lean-fs-mcp.mjs` 对 `tool_spill_*.txt` 开放只读切片权限（仍禁止越界写入）。
2. **第二层（浏览器扩展层 `extension/patch_extension.mjs`）**：
   - `__mcpClampToolResultForDom` 对任何未走垫片的第三方 MCP 输出在进 DOM 前同样强制截断在 `28672` 字符以内。
   - `window.__mcpRunInsertSerial` 用 Promise 互斥链把所有手动/自动结果插入严格串行化。
   - 右下角轻量被动健康浮层 `#mcp-passive-health-hud`：每 15 秒无侵入检查内存（`>=1100MB`）、DOM 节点（`>=30000`）、`showPreview=true` 或 Hydrogen 降级信号，可一键点 `×` 忽略，永不抢焦点。
3. **“护航不越权”硬边界（`window.__mcpAgentManagedTab` & `reclaim_heavy_idle_worker`）**：
   - 只有显式收到 Supervisor `dispatch` / `intervene` / `custom_instructions(set)` 的标签页才打上 `agentManaged = true`。
   - 对 `agentManaged == false` 的人类直聊页：严禁覆盖非空输入框草稿、严禁后台回收关页、严禁自动 `new_session`、严禁抢夺窗口焦点。

## 为什么这么选（底层账怎么算）

- **为什么定在 28KB？** 28KB 足够完整放下约 500~700 行代码或测试报错核心上下文，模型九成情况不用二次翻页；同时对浏览器富文本编辑器来说低于卡顿阈值一个数量级。
- **为什么要双层而不是单层？** 网关层落盘能保住 100% 原始输出供 `read_lines` 精确回查；扩展层兜底能防住任何漏配垫片的外部 MCP Server，两层合起来才是真正的 24/7 不死鸟。

## 舍弃了什么（备选方案与取舍代价）

- **舍弃“直接丢弃超出部分不落盘”**：虽然实现少 20 行代码，但一旦报错关键行恰好在中间段，模型就彻底瞎了；落盘 + `read_lines` 既保住了浏览器不卡，又保住了完整信息。
- **舍弃“全局无差别自动清理高内存标签页”**：宁可只弹右下角礼貌提醒让人类自己决定，也绝不碰人类直聊标签页一下。

## 防回退红线与对应验证

- **严禁回退的红线**：
  1. 任何新增网关配置（`gateway-*.json`）挂载高输出本地工具时，必须经过 `harness-stdio-shim.mjs` 并保留 `28672` 字节上限。
  2. 任何自动关页、会话重置或纠偏草稿覆盖逻辑，必须先校验 `agentManaged` / 草稿非空保护与受保护 Applet 黑名单（`c076e051` / `96f9ea4b`）。
- **守护测试**：`local-runtime/test-harness-stdio-shim.mjs`、`local-runtime/test-lean-fs-mcp.mjs`、`antigravity-web-supervisor/tests/test_extension_net_tap.mjs`。
