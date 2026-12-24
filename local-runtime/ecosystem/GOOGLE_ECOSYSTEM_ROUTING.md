# Google AI Ultra 全家桶路由速查手册（Antigravity / Harness 对接版）

> 真源基准：`ecosystem-router.json`（2026-12-20）| 一键体检：`node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\ecosystem\ecosystem-doctor.mjs`

## 1. 四池硬护栏与退役黑名单（严禁违背）

- **锁死池（禁入后台自动派活）**：
  - `antigravity`：保留人类主驾（Gemini 4 Carbon / Neon 5x/20x 速率池），绝不接入后台自动循环。
  - `gcp-credits-40usd`：每月 `$40`（Ultra 20x `$100`）GCP 赠金池默认锁死，仅显式批准的离线批处理/云端服务可解封。
- **自动派活三池（`bd_dispatcher.py`）**：
  - **Pool A（主力）**：AI Studio Build（区分 `NEW_APP_LIMIT` 与真实 RPD 耗尽）。
  - **Pool B（次选）**：Gemini Web Ultra（受 `SOLO_ULTRA_MODE` 5h `60%` / 周 `75%` 保护线约束）。
  - **Pool C（异构溢出/盲审）**：第三方 CLI（`pi` / `opencode` / `Amp` / `Vercel fx`），**剩余月度额度 `<=15%` 强制跳过**。
- **退役 / 拒接黑名单（严禁写入任何路由）**：
  - `Jules`（2026-11-11 下线）、`Project Mariner`（2026-05-04 关停）、`Tabletop`（消费级群组投票工具，无工程 API）、`Google Edge Eloquence`（官方查无此产品）、`Google Keep`（个人版无官方稳定 REST API）。

## 1.5 L0 / L1 / L2 三层融合架构边界

- **L0 强留本地（核心热路径 SSOT）**：`.harness/tasks.json` 与 `bd --no-daemon` SQLite 单写者任务图、固定外部 Worktree 槽位、`HANDOFF.md` 轮次交接、`self-gate.mjs` 确定性门禁与额度计数器（断网照常闭环）。
- **L1 0-Token 单向/异步嵌入（跨端触达 + 云端心跳 + 重资源卸载）**：全部数据搬运与轮询一律用 Python/Node 纯脚本直调官方 REST API（纯出站零公网端口暴露，0 LLM Token），包括 `Google Tasks` 手机收件箱、`Gmail` 日报 + 随机 Nonce 审批、`Google Sheets` 60s 防抖单向镜像、`Google Apps Script` 20 行云端心跳看门狗，以及 `Notebook` / `Colab` / `Drive rclone`。
- **L2 明确否决（反模式黑名单 `antiPatterns`）**：
  1. 禁接 `Google Keep` 做自动化入口（个人版无官方 API，用 `Google Tasks` 替代）；
  2. 禁拿 `Gemini Notebook (NotebookLM)` 或 `Sheets/Docs` 当每轮实时交接 `HANDOFF.md` 或实时读写主库（RAG 滞后、新旧片段混召回且 Token 倒挂）；
  3. 禁让大模型挂 Workspace MCP 定时轮询邮箱/看板/待办（白烧 Schema Token）；
  4. 禁为个人单机工作台自建 `Firebase / Cloud Run` 全栈任务后台。

## 2. 十二大场景标准路由表（含 L1 基础生态嵌入）

| 场景 ID | 触发阈值 | 主路由（Primary） | 备选（Fallback） | 本机入口 |
|---|---|---|---|---|
| `code-new-module` | 独立新模块 / 已入 `bd ready` 子任务 | `bd_dispatcher.py`（Pool A -> Pool B） | Pool C（`>15%` 额度）；人工攻坚回主驾 `antigravity` | `bd --no-daemon`、`mod:harness-dispatch`、`:17881/mcp` |
| `code-local-debug` | 实盘联调、跨进程竞争、`<10min` 单点热修 | `antigravity` 人类主驾（Carbon/Neon） | `self-gate.mjs` + `rg` + `node --test` | `ctx_execute`、`edit_file`、`rg` |
| `ui-design-loop` | 0->1 新页面、改版视觉、URL 抽设计规范 | `local-runtime/stitch-cli.mjs`（默认 V2 `/mcp/v2` 32 工具，`--api v1` 回退，0 常驻 Schema）或 `stitch` MCP + `stitch-*` 4 技能 -> 冻结 `DESIGN.md` | `@google/stitch` CLI 快照走查；业务逻辑回 `antigravity` | `node local-runtime/stitch-cli.mjs`、`stitch` MCP、`~/.gemini/config/skills/stitch-*` |
| `long-docs-rag` | 参考资料累计 `>30K tokens`（禁直接 `read_file`） | `nlm` CLI 入库 + `gemini-notebook-mcp` 只读探针 | `SKILL.md` 挂载压缩规范或 `ctx_index/ctx_search` | `nlm.exe`、`notebooklm-mcp.exe`（按需唤醒） |
| `heavy-gpu-compute` | CPU 耗时 `>3min` 或任何 CUDA/TPU 任务 | `colab run --gpu L4/A100` + `colab-mcp`（跑完销毁 VM） | `agy-colab-panel` 交互挂载或本地分段降级 | `colab.exe`、`colab-mcp` |
| `media-assets` | 配图（Nano Banana/Imagen）、TTS、Veo、BGM | 按需唤醒 `antigravity-flow` / 消耗 Flow 独立积分池 | 浏览器直跳 Google Flow / Flow Music 分镜精修 | `plugins/antigravity-flow`、Flow Web |
| `writing-polish` | 技术报告、README、制度文稿多轮润色 | 本地与 Web 共用 `SKILL.md` + Markdown 批处理 | Google Docs 内置 Gemini / Gemini Canvas 人工打磨 | `skills/*/SKILL.md`、`edit_file` |
| `cloud-backup-sync` | `>100MB` 数据集、Colab 权重中转、构建冷备 | `rclone` 增量同步 + Google One 20TB/30TB Drive | 本地压缩快照 + Drive Web 上传 | `D:\Agent-Studio\_tools\rclone\rclone.exe` |
| `project-board` | 多池派活状态、DAG 依赖与随身监控台 | 本地 `.harness/tasks.json`（及 `bd --no-daemon`）为唯一写真源，单向 60s 防抖 `batchUpdate` 投影到 `Google Sheets` | 仓库 Markdown `HANDOFF.md` 台账（禁用 Tabletop / 禁双向写 Sheets） | `.harness/tasks.json`、`bd.exe`、0-Token 同步脚本 |
| `remote-mobile-inbox` | 人不在电脑前通过手机远程下达新任务 | `Google Tasks API` (`[Agent-Inbox]`) 60-90s 0-Token 纯脚本出站轮询 -> 进隔离 Worktree 槽位 | `Gmail` 自发自收专用标签（禁用 `Google Keep`，零入站端口暴露） | `tasks.list` 轮询脚本、`bd`、`_slots` Worktree |
| `overnight-notify-approval` | 过夜门禁完工汇报与高危合并远程审批 | `Gmail API` 0-Token 发 HTML 日报 (`[Agent-Report]`) + 本地随机 Nonce 自发自收回复放行 | 本地门禁挂起待终端人工确认（严禁读开放收件箱，禁喂自然语言正文） | `Gmail API` 脚本（校验 `from:self` + `DKIM/SPF` + Nonce 正则） |
| `dead-mans-switch-watchdog` | 本机断电/蓝屏/断代理失联告警 | `Google Apps Script` 20 行云端脚本每 30m 巡检 `Google Sheets` `A1` UTC 心跳（超 40m 云端发信告警） | GAS 每日 15:55 CST 归档旧日报；外部情报走 Gemini Scheduled Actions | 本地 15m 写 `Sheets A1`、云端 GAS Time Trigger |

## 3. 严禁无头 DOM 自动化边界

以下环节无官方生成 API，只保留人工网页跳转，严禁编写脆弱的浏览器 DOM 抓取脚本：
1. **Gemini Notebook Studio**：Audio/Video Overview 播客与 Mind Map 交互导图。
2. **Google Flow / Flow Music 时间轴**：多轨 Veo 分镜与配乐卡点精修。
3. **Gemini Canvas / Search AI Mode Canvas / Project Genie**：纯人工交互画布与 3D 世界沙盒。
