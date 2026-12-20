---
status: accepted
date: 2026-12-20
decision-makers: [Gemigravity Harness Team]
---

# ADR-0001: 双池额度采用“AI Studio Build 优先 85/15 动态路由 + 美西 00:10 重置前冲刺 + Hydrogen 二帧急停”

## 一句话结论

日常批量编码把 85% 重活交给每天重置的 AI Studio Build（Carbon 1M 上下文），把 Gemini Web Carbon 的滚动额度留作 15% 的独立验收、架构仲裁和兜底通道；每天美西时间 `00:10 PT` 重置前 4 小时内自动切换到 95/5 冲刺清债，一旦检测到模型被偷偷降级为 Hydrogen（连续 2 帧确认）立即急停换池。

## 背景与痛点（发生了什么真问题）

- **两套池子脾气完全不同**：AI Studio Build 每天在太平洋时间午夜重置（安全锚点 `00:10 PT`，冬令时即北京时间 `16:10`），不用完当天就清零作废；而 Gemini Web Carbon 是跨天滚动的稀缺配额，一旦被长代码循环吃光，连人类自己交互提问或独立 Judge 验收都没得用，甚至会被系统静默降级到轻量模型 Hydrogen（智商断崖下跌，容易乱改代码）。
- **单帧抖动误杀**：网页刚加载或菜单切换的一瞬间，DOM 模型标签可能短暂读空或闪现旧值；如果单帧看到降级就立刻杀任务，会导致正常跑了一半的任务被冤杀。

## 最终决策（我们怎么定）

1. **两档显式路由模式（`quota_policy.select_85_15_route` / `bd_dispatcher.py --mode`）**：
   - `batch` 模式（默认，`85/15`）：常规编码、重构、写测全部优先走 AI Studio Build；Gemini Web 仅承接独立 Judge 验收、Deep Research 检索及 Build 当日耗尽后的溢出任务。
   - `interactive` 模式（人类在场协同，`70/30`）：提前收紧 Gemini Web 刹车线，给人类留足直聊余量。
2. **重置前 240 分钟冲刺窗口（E-01）**：距离下一个 `00:10 PT` 不足 240 分钟且 Build 池未耗尽时，自动进入 `95/5_drain_sprint`，优先榨干即将清零的当日 Build 额度。
3. **Gemini Web 三级刹车 + Hydrogen 二帧确认急停（E-06）**：
   - Gemini Web 用量达 `60%` 停接普通编码；达 `75%` 仅允许小变更轻量验收；达 `80%` 硬性锁池保底。
   - 监控器（`watch_worker.py`）只有在**连续 2 个采样帧**都确认降级到 Hydrogen/Flash 时才触发中断换池，屏蔽单帧 UI 抖动。

## 为什么这么选（底层账怎么算）

- **额度账最划算**：“当天过期作废的粮”先吃光，“能存着救急的细粮”留给裁判和人类自己用，两边都不浪费。
- **质量账最稳**：禁止 Hydrogen 跑复杂代理改码，比事后花三倍时间去修烂补丁便宜得多；二帧确认又把误报率压到了接近零。

## 舍弃了什么（备选方案与取舍代价）

- **舍弃“五五开轮询负载均衡”**：看起来均匀，实际上会把滚动恢复慢的 Gemini Web 额度提前烧穿。
- **舍弃“单帧立即熔断”**：换来 1 个轮询周期（约 3~5 秒）的确认延迟，但彻底消除了页面渲染瞬间的误杀。

## 防回退红线与对应验证

- **严禁回退的红线**：
  1. 绝不允许用本地机器时区的 `00:00` 代替 `America/Los_Angeles` 的 `00:10 PT` 计算 AI Studio 重置（必须兼容冬令时/夏令时）。
  2. 绝不允许让降级后的 Hydrogen 模型继续执行无人值守代码写入。
- **守护测试**：`antigravity-web-supervisor/tests/test_phase2_phase3_dispatcher.py`（`test_e01_e02_0010_pt_reset_drain_sprint_and_url_normalization`、`test_85_15_router_batch_vs_interactive_and_hydrogen_2frame_brake`）。
