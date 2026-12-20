---
status: accepted
date: 2026-12-20
decision-makers: [Gemigravity Harness Team]
---

# ADR-0004: 剥离 DOM 折叠 `<function_result>` 块与“提交被吞无回复（Issue #6）”自动聚焦自愈

## 一句话结论

网页巡检提取助手回复和哨兵标记前，必须彻底剥离 `<function_result>...</function_result>` 工具回填文本，并将纯工具结果气泡一律归类为 `user` 轮次；一旦发现“工具结果或用户消息已提交但处于空闲无新助手回复”，严禁误判为任务正常结束（`settled_idle`），必须归类为 `submit_dropped_no_reply` 并先激活标签页焦点（`focus_worker`）再自动轻推续跑。

## 背景与痛点（发生了什么真问题）

- **折叠的工具结果块制造了“假完工”幻觉（Issue #6）**：在 AI Studio Build 和 Gemini Web 中，MCP SuperAssistant 把工具执行结果包在 `<function_result>` 里发回对话流。如果 DOM 气泡没带 `.user` 类名，旧巡检器会把它错认成“助手的最新回复”；更糟的是，如果刚读取的文件内容或日志里恰好出现了 `[[SUPERVISOR_DONE]]` 字样，巡检器会当场误以为模型已经干完活交卷了！
- **后台标签页提交被吞导致假绿灯**：Chromium 对后台失焦标签页有严格的定时器节流。有时输入框点了发送、按钮变灰停下，但请求实际被网页吞掉或没触发生成，最后一轮停留在 `user`（或纯 `<function_result>`）。旧 `watch_worker` 看到页面 `idle` 满一定秒数就直接报 `settled_idle`（退出码 0），导致流水线把“半路断片”当成“圆满完成”。

## 最终决策（我们怎么定）

1. **源头与服务端双剥离**：
   - 扩展侧 `cleanNodeText` 与 Python 侧 `strip_function_result_blocks` 双重清除闭合与未闭合的 `<function_result ...>` 块，确保工具输出里的文本永远不会污染 `lastAssistantReply` 和哨兵提取。
   - 扩展侧 `collectTurns` 只要发现节点剥离 `<function_result>` 后正文为空且包含工具结果容器或标签，强制判定 `role = 'user'`。
2. **显式暴露 `awaitingReplyAfterSubmit` 并阻断假 `settled_idle`**：
   - 记录最近一次提交时间戳 `window.__mcpLastSubmitAt`，当页面不忙（`!busy`）但最后一轮仍是 `user` 或提交后助手回复为空时，置 `awaitingReplyAfterSubmit = true`。
   - `watch_worker.py` 和 `watch-peer-mission.mjs` 在判定 `settled_idle` 前必须先拦一道：凡属 `lastTurnRole == 'user'`、`awaitingReplyAfterSubmit` 或剥离后无有效助手回复，一律判定为 `submit_dropped_no_reply`（非 0 异常原因）。
3. **失焦节流自愈（E-05）**：
   - 触发救援（`intervene(rescue)`）或 `submit_dropped_no_reply` 续推前，先调用 `focus_worker` 唤醒后台标签页解除浏览器定时器冻结，再发送最小续跑提示（带冷却与最多 2 次上限防死循环）。

## 为什么这么选（底层账怎么算）

- **宁可报卡住重推一次，绝不漏过一次“假绿灯”**：无人值守流水线最怕的不是慢 20 秒重试，而是没干完活却返回 `rc = 0` 把半成品带进下一棒。

## 舍弃了什么（备选方案与取舍代价）

- **舍弃“仅靠 CSS 类名 `.function-result-container` 过滤”**：当网页把工具结果渲染成普通折叠纯文本气泡时 CSS 选择器会漏网，正则 + 结构双过滤才彻底。
- **我们接受的代价**：自动救援和续推会短暂 `focus_worker` 切一下 Agent 浏览器窗口焦点（仅限受管 Worker 页）。

## 防回退红线与对应验证

- **严禁回退的红线**：
  1. 绝不允许对未剥离 `<function_result>` 的原始 DOM 文本调用 `parseSentinel` / `_extract_sentinel`。
  2. `lastTurnRole == 'user'` 或 `awaitingReplyAfterSubmit == true` 时，`evaluate_snapshot` 永远不得返回 `settled_idle`。
- **守护测试**：`antigravity-web-supervisor/tests/test_phase2_phase3_dispatcher.py`（`test_issue6_strip_function_result_and_submit_dropped_no_reply`）与 `tests/test_extension_net_tap.mjs`。
