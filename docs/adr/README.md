# 架构决策记录（ADR · 大白话 MADR v4.0.0）

本目录记录 Gemigravity Harness & Antigravity Web Supervisor 的核心架构定案。

## 写作铁律（拒绝黑话八股文）

1. **说人话、算实账**：每篇 ADR 必须让半年后的自己或刚接手的协作者在 **2 分钟内**看懂“当时踩了什么真坑 → 现在定了什么死规矩 → 为什么这么算账 → 哪条红线绝对不能回退”。
2. **结构遵循 MADR v4.0.0 精简版**：保留标准 YAML 头（`status` / `date` / `decision-makers`）以便工具校验，正文固定 6 节大白话结构（见 [`0000-template.md`](./0000-template.md)）。
3. **增改必须过校验**：新增或修改 ADR 后请运行 `node scripts/adr.mjs verify`（或 `npm run adr:verify`）。

## 历史与现行决策索引

| 编号 | 状态 | 日期 | 决策主题 | 核心守护红线 |
| :--- | :--- | :--- | :--- | :--- |
| [ADR-0001](./0001-dual-pool-85-15-build-first-quota-router.md) | `accepted` | 2026-12-20 | 双池额度 85/15 Build 优先动态路由 + 美西 `00:10 PT` 重置前冲刺 + Hydrogen 二帧急停 | 严禁本机午夜替代 `00:10 PT`；严禁 Hydrogen 跑复杂写码 |
| [ADR-0002](./0002-two-layer-anti-freeze-circuit-breaker-and-human-boundary.md) | `accepted` | 2026-12-20 | 24/7 双层防卡死断路器（28KB 落盘分流 + 扩展串行限流）与“护航不越权”人类边界 | 工具输出进 DOM 硬限 28KB；严禁抢焦点/改草稿/关人类直聊页 |
| [ADR-0003](./0003-zero-token-deterministic-four-layer-gate-and-maker-judge-isolation.md) | `accepted` | 2026-12-20 | 零 Token 四层确定性防作弊门禁与“写码人不自审（Maker ≠ Judge）”隔离原则 | 先过 0-Token 四层门禁再审；严禁 `.skip`/删测试/同会话自审 |
| [ADR-0004](./0004-dom-function-result-isolation-and-dropped-submit-recovery.md) | `accepted` | 2026-12-20 | 剥离 DOM 折叠 `<function_result>` 块与“提交被吞无回复（Issue #6）”自动聚焦自愈 | 提取哨兵前必剥离工具结果；`lastTurnRole=user` 严禁报 `settled_idle` |
| [ADR-0005](./0005-aistudio-no-preview-applet-reuse-and-dual-watermark-rotation.md) | `accepted` | 2026-12-20 | AI Studio Build 关闭实时预览、固定 Applet UUID 复用与双水位主动轮转 | 强制 `?showAssistant=true&showCode=true`；严禁乱建新应用与触碰 `c076e051` |
| [ADR-0006](./0006-positive-code-intelligence-and-extension-unboxing.md) | `accepted` | 2026-12-20 | “85% 疏 + 15% 堵”实时代码认知供给、扩展去黑盒化与 v0.4.1 唤醒体验闭环 | 扩展逻辑禁回退字符串黑盒；`repo-intel` 硬控 <4KB 且脏文件必 Lazy Sync；禁私改全局指令 |
| [ADR-0007](./0007-native-swarm-four-tool-port-and-zero-token-watchdog.md) | `proposed` | 2026-12-25 | 同构移植 Antigravity `native_swarm` 四工具原语与 `:17755` SQLite WAL 留言板 + 零 Token Watchdog 守护内核 | `swarm_wait` 禁长阻塞网关（`<=3s` 停泊）；多写工必切独立 Worktree；复用固定 UUID 禁乱建 App；0-Token 守护替掉 LLM `monitor` |

## CLI 常用命令

```bash
node scripts/adr.mjs list
node scripts/adr.mjs verify
node scripts/adr.mjs new my-decision-slug --title '用一句大白话说清楚新决策'
```
