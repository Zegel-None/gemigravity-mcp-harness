# 黄金 4 工具架构实战对比账本：研发任务 vs 调研任务（2026-12-20）

> 对比基于 2026-12-20 同日、同机实盘抓包日志（旧 6 工具 Carbon 基线 vs 黄金 4 工具 Neon 研发切片 vs 黄金 4 工具 Carbon 调研任务），全部数据来自真实 `:3006/sse` 网关日志与 `token-ledger.jsonl`。

## 一、四组真实任务核心指标横向对比

| 维度 | 基线：旧 6 工具研发（Carbon，实战演练 R1+R2） | 研发切片 A：黄金 4 工具（Neon，Slice 2A 最小化守卫） | 研发切片 B：黄金 4 工具（Neon，Slice 2B 调度器 5 项升级） | 调研任务：黄金 4 工具（Carbon，ATP 语音可行性调研 · 已完整完结） |
|---|---|---|---|---|
| **工具集形态** | 旧 6 工具（无 `write_file` + `edit_file` 回吐 40KB Diff） | 黄金 4 工具（`ctx_execute`, `ctx_search`, `edit_file`, `write_file` + `lean-fs-mcp.mjs`） | 黄金 4 工具 + `lean-fs-mcp.mjs` | 黄金 4 工具 + `lean-fs-mcp.mjs`（只读约束） |
| **总工具调用次数** | **45 次** | **8 次**（-82%） | **14 次**（-69%） | **5 次**（其中 2 次为扩展重复发射 `ISS-019`，有效仅 3 次！） |
| **工具分布明细** | 大量分散 `ctx_execute` + 10 次膨胀 `edit_file` | `ctx_execute ×5`, `edit_file ×3`, `ctx_search ×0` | `ctx_execute ×8`, `edit_file ×6`, `ctx_search ×0` | `ctx_execute ×3`, **`ctx_search ×2`**（首次实战激活！）, 写工具 ×0 |
| **工具报错次数** | **5 次**（含 36.2KB 双重转义报废 + 3 次空 `edits`） | **0 次**（0% 报错） | **2 次**（复杂原始正则 `edit_file` 目标串微差，1 轮即自愈） | **0 次**（0% 报错） |
| **首轮冷启动可见输入** | ~4,919 tokens（旧 6 工具） | **4,269 tokens**（-650 tokens） | ~4,300 tokens | 续跑已有 2.8K 上下文 + 黄金 4 工具指令 |
| **收尾上下文水位** | **145K–219K tokens**（高危） | **32.9K tokens**（DOM 2,465，低风险） | **53.8K–56.7K tokens**（DOM 3,208，低风险） | **31.1K tokens**（DOM 4,318，低风险，0 截断输出 13.4KB 完整报告） |
| **端到端耗时与交付** | ~12 分钟（需人工纠偏） | **5m 28s**（9 passed，裸 GBK 全绿） | **6m 31s**（80 passed，全量全绿） | **~5m 实际完成**（含本地 ATP+DSH 源码与磁盘实探 + 全 3 维度报告 + `[[SUPERVISOR_DONE]]`；因 13:16 撞 5h=100% 前端 SSE 断流未刷出，16:00 重开 URL **0 额外消耗**完整取回） |

---

## 二、调研任务暴露出的 3 个「研发任务未曾触发」的新规律

1. **`ctx_search`（SQLite FTS5 溢出检索）是调研任务的保命刚需，绝不能砍**：
   - 在全部 3 轮精准研发切片（Slice 1 / 2A / 2B）里，`ctx_search` 一次都没被调用过（研发只读指定几百行源码，几乎不超 16KB 阈值）；
   - 但在 **ATP 语音可行性调研**中，Carbon 一次性跨 ATP 与 DSH 多个目录扫描本地源码与模型资产，stdout 超过 16KB 被 `context-mode` 自动索引进 FTS5 后，Carbon **立刻自主调用 `ctx_search`** 精准检索 `dshApiRs / antigravityMatches / executorsRs / webcodexFacade`，把调研上下文死死压在 **24.5K tokens**（若全量打印原始输出会直接暴涨到 80K+）。这用实战证明了 **保留 `ctx_search` 在黄金 4 工具内完全正确**。
2. **新发现 `ISS-019`：扩展端存在 40% 重复 RPC 发射**：
   - 对比 `task-990.log` 发现：`id=18/19` 发了两次一字不差的 `ctx_execute`，`id=27/28` 发了两次一字不差的 `ctx_search`。
   - 这类重复在写工具上危险、在读/检索工具上白占上下文与延迟，建议后续在本地网关层加 **5 秒幂等去重缓存**（按 `sha256(tool + args)` 直接秒回缓存结果，不重复起子进程）。
3. **调研任务长思考极易撞上「5h 额度 100% 伪生成死等」（已同步根治 `ISS-015`–`ISS-018`）**：
   - 研发任务频繁有工具调用（每 30–60 秒一次 RPC），容易暴露断流；
   - 调研任务最后一步常进入 3–5 分钟纯深度思考与长文汇总，一旦撞上 5h=100% 额度，页面会永远停在 `"Putting together your final details"` 且悄悄准备降级到 `Helium`。
   - 现已通过 `ISS-015`（正则纳入 `helium`）、`ISS-016`（2 分钟主动刷 `/usage` + 80%/90% 预警 + 100% 退出）、`ISS-017`（占位文案静止 >180s 破死等）、`ISS-018`（运行中降级 0 秒自动 `stop` 急刹）彻底闭环。

---

## 三、最终交付状态（16:00 CST 核验闭环）
- **0 额外消耗完整取回**：16:00 CST 确认 5h 额度已清零（`0%`，下次重置 `20:54`）且 AI Studio Build 每日重置已就绪；重开 [ATP 语音输入可行性调研](https://gemini.google.com/app/<session-id>) 后发现 Carbon 实际在 13:16 前就已在服务端完整落盘了 **13,376 字节（0 截断）** 的最终报告并带 `[[SUPERVISOR_DONE]]`。
- 完整调研报告已归档至 [RESEARCH_ATP_VOICE_INPUT_2026-12-20.md](file:///D:/Agent-Studio/_harness/RESEARCH_ATP_VOICE_INPUT_2026-12-20.md)（UTF-8 无 BOM），本次取回消耗 **0% 新 5h 额度**。
