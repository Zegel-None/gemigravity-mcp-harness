---
status: proposed
date: 2026-12-25
decision-makers: [Gemigravity Harness Team]
---

# ADR-0007: 同构移植 Antigravity `native_swarm` 四工具原语与 `:17755` SQLite WAL 留言板 + 零 Token Watchdog 守护内核

## 一句话结论

在 `:3008` Hub 与 `:3006` Gateway 常驻暴露与 Antigravity 原生蜂群同名同参的四个工具（`swarm`、`post_message`、`read_board`、`swarm_wait`）及 `#seq` / `@mention` / `@#channel` 寻址语法，底层由 `:17755` Bridge 内置的 SQLite WAL 权威留言板（实时镜像同构 `board.jsonl` 与 `members.json`）、`git worktree` 自动物理切槽与双路径「3 秒微等待 + 回合停泊（Turn-Parking）」状态机驱动，并用本地 0-Token Python `SwarmWatchdogLoop` 守护线程全面接管门铃投递、`waiting_insert` 自动 `rescue`、45 秒全员静默破死锁与任务边界 `180K/240K` 页内 `new_session` 水位轮转。

## 背景与痛点（发生了什么真问题）

- **手改同一份 Markdown 小黑板在多工位下必撞锁**：2 个 Build 工位交替改 `BLACKBOARD.md` 尚可靠自觉排队，一旦扩到 3~6 个并发角色同时调 `edit_file` 登记文件锁，`oldText` 乐观匹配会连环失效重试；工位在 `ctx_execute` 脚本里写 `sleep` 循环等锁还会占满 `:3006` 网关连接并白烧对话轮次。
- **共享单一磁盘工作树会互相踩坏构建与死代码门禁**：即便给不同工位划分了不同源码文件，只要共用同一套工作目录，A 工位跑 `vite build` 清空 `dist/`、执行 `pip/npm install` 占住文件句柄，或跑 `stage-gate.mjs`（`knip`）扫描死代码时，就会把 B 工位刚新建尚未完成父组件 `import` 接线的文件判为孤儿死代码报错。
- **直接照搬服务端原生 `swarm_wait` 与 LLM `monitor` 在网页端水土不服**：
  1. 原生 `swarm_wait` 依赖服务端长连接阻塞挂起，若直接搬到 `:3006`（`gatewayEdge3006TimeoutSec = 110s`）或 `:3008`（`hubDefaultTimeoutMs = 85000ms`），等不到新帖就会直接触发网关超时断流并留下孤儿执行卡；
  2. 原生 `swarm_monitor` 每 3 分钟用大模型跑一次 Cron 读板查死锁，叠加 Chromium 后台标签节流导致的 `waiting_insert` 无人拍醒缺口，既烧稀缺对话配额又救不活网页端 DOM 卡顿。
- **单账号每日配额有硬物理边界，撑不起 10 角色常驻大军团**：本机 `token-ledger.jsonl` 跨美西重置日（`00:00 PT`）实测表明，Google AI Ultra 下单账号 Build Carbon 每日承重墙约为 `2.5 亿 ~ 3.8 亿 CREU`（约 `420 ~ 780` 个重度工具回合）且每日新建 App 硬上限仅 `10` 个；12 标签齐开日因冷启动破缓存税（`20x`）与同分钟 RPM 撞墙，实际有效产出反而比 3~4 槽位复用日少跑 270+ 轮。

## 最终决策（我们怎么定）

1. **工具表面 100% 同构移植（零学习成本唤醒 Gemini 4 原生肌肉记忆）**：
   - 新增 `local-runtime/swarm-mcp-tools.mjs` 同时挂载至 `:3008`（`local-runtime/streamable-mcp-hub.mjs`）与 `:3006`（`local-runtime/gateway-edge3006.json`），常驻暴露 `swarm`、`post_message`、`read_board`、`swarm_wait` 四工具（消除原生首轮 `add` 后工具迟到一轮的陷阱）。
   - 完整保留原生协议语义：`swarm` 支持 `status | models | add | model | kill | title | channel`（`add` 向后兼容可选 `pool: "auto" | "aistudio_build" | "gemini_web"`，默认按 `ADR-0001` 的 `85/15` 规则将写码工位路由至 Build 固定 UUID 槽、只读 `verifier/scout` 路由至 Gemini Web 或空闲槽）；`post_message{text, channel}` 严格复刻原生 `NAME_RUNE`（`/[\p{L}\p{Nd}_-]/u`）词首 `@name`、分片组前缀 `@<prefix>`、`@#channel`（禁 `@#main`）与 `@all` 解析规则；`read_board{since, channel, status}` 按游标增量拉取并推进 `last_read_seq`。
   - **无 `from` 参数下的三级发言人自动归属（Actor Attribution）**：网关垫片转发 `/supervisor/swarm/tool` RPC 时注入连接级 `X-Harness-Session-Id`（由 `:17755` 维护 `mcpSessionId -> tabId -> member_name` 映射），辅以独立 Worktree 路径反查与单活跃 `tool_running` 标签核验，拒绝未注册野标签发帖。

2. **`swarm_wait` 双路径「微等待 + 回合停泊（Turn-Parking）」状态机**：
   - **路径 A（竞态直返 Fast-Path）**：调用 `swarm_wait{since: N, mentions_only}` 时，若 SQLite 中已存在 `seq > N` 的可见唤醒帖，立即更新 `last_park_blocked_seq = head_seq` 并在同回合毫秒级返回新帖列表，不打断推理流。
   - **路径 B（3 秒微窗口 + 零成本停泊 Park-Path）**：若当前无新帖，在 `:17755` 内存条件变量上最多短等 `waitMicroGraceSec = 3.0s`（远低于 `:3006` `110s` 与 `:3008` `85s` 硬超时）；超时仍无呼叫则原子写入 `phase = 'waiting', wait_since = N` 并返回 `[SWARM_PARKED since=#N]` 短指令，引导网页标签立即结束本轮回复回到 `idle` 态（休眠期零模型消耗），后续由 `:17755` 在有人 `@` 它时主动派发门铃拍醒。

3. **`:17755` SQLite WAL 权威账本 + 原生看板镜像 + Worktree 物理隔离（`supervisor/bridge/swarm_kernel.py`）**：
   - 在 `D:/Agent-Studio/gemigravity-mcp-harness/.runtime/swarm/<swarm_id>/swarm_state.db` 建立 `swarm_meta`、`swarm_channels`、`swarm_members`、`swarm_posts` 四张表（开启 `WAL` 与 `request_id` 幂等去重），每次事务提交后增量同步导出同构 `board.jsonl`、`members.json` 与 `swarm.json`，无缝兼容原生看板与 `apps/control-dashboard`。
   - **精锐小队定编与固定 UUID 槽位复用**：在 `config/harness-policy.json` 新增 `swarm` SSOT 配置块，默认硬控活跃写码工位 `maxConcurrentWriteWorkers = 3`、只读验收/侦察工位 `maxConcurrentReadWorkers = 2`；Build 槽位一律从预绑定的固定 Applet UUID 池（URL 强制 `?showAssistant=true&showCode=true`，避开受保护的 `c076e051` / `96f9ea4b`）通过页内 `new_session` 复用，消耗 `0` 次每日新建应用配额。
   - **按 `workspace` 物理隔离读写**：`workspace: "share" | "branch"` 自动在 `.runtime/worktrees/<swarm_id>/<name>` 执行 `git worktree add -b swarm/<swarm_id>/<name>` 分配独立工作目录，并在首条 `brief` 注入共享文件禁改区（如冻结的 `contracts/`、根锁文件）；`workspace: "inherit"`（`verifier` / `scout`）在网关侧挂载只读路径守卫拦截源码写入；执行 `kill` 回收 Worktree 前自动检测未合并改动并导出 `.patch` 备份至 `.runtime/artifacts/` 防丢码。

4. **本地 0-Token `SwarmWatchdogLoop` 一体接管 `monitor`、DOM 自愈与边界轮转（`supervisor/bridge/swarm_watchdog.py`）**：
   - 在 `supervisor/bridge/server.py`（`:17755`）进程内运行 `5s` 周期后台守护线程，并在成员表注册虚拟系统成员 `monitor`（`pool_kind = "local_daemon"`）：
     1. **幂等门铃投递（Doorbell Dispatcher）**：发现成员 `phase IN ('waiting', 'stopped')`、对应浏览器标签 `busy == False` 且存在 `seq > last_nudged_seq` 的可见呼叫帖时，原子推进 `last_nudged_seq` 并单点投递仅含 `#seq` 序号指针的 `[SWARM_DOORBELL]` 唤醒信封（严禁群发抄送或粘贴长篇 diff）。
     2. **网页传输层 0-Token 自愈（DOM Auto-Rescue）**：检测到受管标签因后台节流卡在 `waiting_insert` / `idle_pending_insert >= 15s` 时自动执行 `focus_worker + rescue`（最多重试 2 次带 `30s` 冷却）；`dispatch_stuck_in_composer >= 12s` 自动补点提交；`:3006` 孤儿执行卡超 `115s` 自动 `stop` 并短提示恢复。
     3. **45 秒静默死锁破局与配额熔断**：当全员 `waiting` 且空闲满 `stallThresholdSec = 45s` 而蜂群未结项时，若末帖漏写 `@mention`，由本地 `monitor` 自动发单行帖 `@coordinator [stall] cites #last_seq` 拍醒主脑；若检测到当日 Build 限额耗尽或连续 2 帧降级为 `Hydrogen`，自动暂停该槽位并发 `@coordinator [quota]` 告警。
     4. **任务边界无缝热轮转**：当某 Build 槽位刚发出 `[done]` 转入 `waiting`，且 `contextTokens >= 180,000`（`preDispatch`）或 `domNodes >= 30,000` 时，趁任务间隙自动执行页内 `new_session` 清空历史；下次被 `@` 唤醒时在门铃信封自动附带其初始 `#brief_seq` 与最新交接 `#seq` 指针实现零断层续接。

## 为什么这么选（底层账怎么算）

- **模型适配与心智账**：Gemini 4 在训练期已深度内化 Antigravity `native_swarm` 的四工具协同范式（`@name` 门铃、`#seq` 引用、`[done]` 结项、`verifier` 只审不改）。原样保留这套工具外壳，比自造陌生自定义协作工具更贴合模型先验分布，指令遵循度高且无需塞入冗长协议教学 Prompt。
- **Token 与配额账**：① 追加式 SQLite `#seq` 指针通信砍掉了转发全文的 `100x` 双倍输出税与 `edit_file` 锁冲突重试；② `3+1` 精锐定编 + 固定 UUID 复用 + `180K` 边界轮转把多轮平方税（历史最高 `187.9x`）与 10 标签冷启动破缓存税（`20x`）压到最低，使单账号每日 `~3.3 亿 CREU` 预算可稳定支撑约 `10 ~ 14` 个中型工程切片；③ 本地 Python 线程顶替 LLM Cron `monitor`，把巡检与 `rescue` 的 Token 开销直接降为 `0`。
- **并发安全与延迟账**：`git worktree` 物理隔离让 2~3 个 Build 工位可以真正同时跑构建与局部单测而不互锁 `dist/` 或误伤 `knip`；`3s` 微等待兼顾了同回合高频乒乓交互的低延迟与网关绝对不超时断流的稳定性。

## 舍弃了什么（备选方案与取舍代价）

- **舍弃“多个工位共享同一份 Markdown 黑板靠 `edit_file` 抢锁”**：超过 2 个并发工位就会陷入文本匹配冲突和脚本 `sleep` 空转，仅保留自动导出的只读快照供人类与面板检视。
- **舍弃“让某个网页端大模型死循环轮询充当运行时总管”以及“10 个常驻 Build 标签大兵团”**：被动回合制网页无法后台常驻盯梢，轮询会迅速打穿 Gemini Web 5h 滚动配额，而 10 标签齐开会同时撞上每日 10 次新建 App 上限、Chromium 数 GB 渲染内存墙与同账号 RPM 限流。
- **我们接受的代价与兜底**：① 多个 `git worktree` 会多占少量工作树源码磁盘空间，且默认不复制数 GB 的重型虚拟环境（Python 直接指向主仓共享只读 `.venv` 解释器，前端依赖优先走硬链接/pnpm store 共享并在合流后由主树统一刷最终 `dist/`）；② `swarm_wait` 停泊后重新经浏览器扩展注入唤醒约有 `2 ~ 5 秒` 的页面交互延迟，对于分钟级编码切片而言完全可忽略。

## 防回退红线与对应验证

- **严禁回退的红线**：
  1. **严禁长轮询阻塞 MCP 网关**：`swarm_wait` 在 `:17755` 侧的单次阻塞上限必须严格小于 `min(gatewaySlot1TimeoutSec, gatewayEdge3006TimeoutSec) - 30s`（SSOT 默认 `3.0s`，硬顶不超过 `10s`），绝不允许在 `:3006` / `:3008` 挂起分钟级连接。
  2. **严禁破坏新建 App 硬锁与受保护资产**：`swarm add` 分配 Build 槽位必须走固定 Applet UUID 注册表 + 页内 `new_session`，严禁导航至 `/apps` 落地页自动新建 App，严禁触碰受保护的 `c076e051` / `96f9ea4b` 或人类非 `agentManaged` 直聊标签。
  3. **严禁回退大模型定时轮询 `monitor` 或多写工共享同一工作树**：多于 1 个并发写码工位时必须启用独立 Worktree 隔离，只读 `verifier` 必须保持写拦截开启；所有阈值统一锚定 `config/harness-policy.json` SSOT，零魔法数字。
  4. **严禁门铃信封复述长正文或把 `@all` 当常规通知**：`:17755` 门铃投递仅允许携带 `#seq` 元数据指针（硬控 `<= 600` 字符），且必须通过 `last_nudged_seq` 保证单条 `#seq` 对同一成员最多触发一次唤醒。
- **守护测试**：
  - 规范与 SSOT 门禁：`node scripts/adr.mjs verify`、`py -3.14 scripts/verify_harness_sync.py`、`py -3.14 -m pytest supervisor/tests/test_monorepo_ssot_invariants.py -q`。
  - 后续实施阶段配套单测（规划落盘路径）：`supervisor/tests/test_swarm_kernel.py`（并发 `#seq` 原子递增、`channels.mjs` 同构 `@mention`/`@#channel` 用例表对齐、`swarm_wait` 双路径停泊、`last_nudged_seq` 幂等门铃、Worktree 未合并补丁保护）与 `supervisor/tests/test_swarm_watchdog.py`（15s `waiting_insert` 自动 `rescue`、45s 静默 `[stall]` 破局、180K 任务边界 `new_session` 续接）。
