# E2E 实盘联调问题与优化台账（2026-12-20）

> 原则：大问题、小问题全部实时记账，不漏项、不吞错；每条记录 **复现/来源 → 根因 → 修复方案 → 状态**。
> 完整 Carbon 首轮审计原文已留档：[CARBON_AUDIT_2026-12-20.md](file:///D:/Agent-Studio/_harness/CARBON_AUDIT_2026-12-20.md)

---

## 一、P0 实盘阻断 Bug（E2E 前必须全部修通）

### ISS-P0-1 · `bd_dispatcher.py:427` 调用不存在的 `mode_state.read_mode_state()`
- **来源**：Gemini Carbon 实盘源码审计（`bd_dispatcher.py:427`）
- **根因**：`mode_state.py` 导出的是 `load_mode_state(path=None)`，调用 `read_mode_state()` 会直接抛 `AttributeError` 导致 `--dry-run` 第 1 秒崩溃。
- **修复**：改为 `mode_state.load_mode_state()`。
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-P0-2 · `bd_dispatcher.py:436, 648` 调用不存在的顶层函数 `sup.web_list_workers()` / `sup.web_dispatch_task()`
- **来源**：Gemini Carbon 实盘源码审计（`bd_dispatcher.py:436, 648`）
- **根因**：`supervisor_mcp.py` 通过 `sup._handle_tool_call(name, args)` 分发工具；原代码在 `:436` 被宽泛 `except Exception: pass` 静默吞错导致恒判 `no_healthy_pool`，在 `:648` 直接抛 `AttributeError`，且未校验 `ok` 返回值。
- **修复**：改为 `sup._handle_tool_call("web_list_workers", {})` 与 `sup._handle_tool_call("web_dispatch_task", ...)`，打印 stderr 诊断不吞异常，并在 `not dres.get("ok")` 时立即返回错误。
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-P0-3 · 严重红线漏洞：未排除 `Remix`（`<protected-app-2>`）、未过滤 `quota_exhausted/offline` 标签、缺显式 `--build-tab`/`--gemini-tab`/`--judge-tab`/`--base-branch`
- **来源**：Gemini Carbon 实盘源码审计（`bd_dispatcher.py:444-450, 661-673`）
- **根因**：仅过滤了 `<protected-app-1>`（RAG），漏掉正在用的 `<protected-app-2>`（Remix 法标溯源），Build 重置后会误把测试任务灌进 Remix；且没有显式 tab 锁定参数与 `new_session` 干净轮换选项。
- **修复**：定义 `PROTECTED_APP_MARKERS = ("<protected-app-1>", "<protected-app-2>")`（支持 `DHS_PROTECTED_URL_MARKERS` 追加），排除 `quota_exhausted`/`offline_or_crashed`/`busy` 标签，新增 `--build-tab`、`--gemini-tab`、`--judge-tab`、`--base-branch`、`--new-session` 参数；新增实盘 `_default_judge_dispatch` 接入 `main()`。
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-P0-4 · Untracked 新建文件绕过行数统计、防篡改扫描与 Judge Diff
- **来源**：Gemini Carbon 实盘源码审计（`bd_dispatcher.py:313-320, 594`）
- **根因**：`git diff --shortstat HEAD` 与 `git diff -U0 HEAD` 都不包含 untracked 新文件，导致新建 500 行模块+测试时 `net_lines = 0`（误触发 `SOLO_ULTRA_MODE` 免盲审）、新测试写 `.skip` 逃逸检测、Judge 拿到空 diff。
- **修复**：遍历 `untracked_cp` 语义文件累加行数到 `net_lines`、逐行跑 `TAMPER_ADDED_LINE_RE` 检测，并在构建 Judge diff 时拼接标准 `--- /dev/null` / `+++ b/<file>` 伪 diff 块；同时 `--gate-cmd` 改用 `shlex.split`（Windows `posix=False`）。
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-P0-5 · `:3006/sse` 与 E2E 沙盒槽位目录必须对齐
- **来源**：Gemini Carbon 实盘审计（`gateway-edge3006.json` vs `bd_dispatcher.py:665`）
- **根因**：Edge `MCP-SuperAssistant-G` 实际连 `:3006/sse`，若 E2E 测 `e2e-slot-1` 但 `:3006` 仍指 `dhs-slot-1`，网页 Worker 改错目录会 100% 报 `NO_SEMANTIC_DIFF`。
- **修复**：为沙盒 E2E 临时切 `:3006/sse` 指向 `e2e-slot-1`（配独立 `CONTEXT_MODE_DATA_DIR` 避免 DB 竞争），E2E 验收结束后自动恢复 `:3006/sse` 指回 `dhs-slot-1`。
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-001 · Edge 后台标签页节流导致首次派发卡在输入框（`submitted: true` 假阳性）
- **来源**：11:20 CST 首次实盘派发 `tabId=1069056484` 实测
- **根因**：Chromium `IntensiveWakeUpThrottling` + `CalculateNativeWinOcclusion` 冻结非活动标签页 Angular 提交；`web_dispatch_task` 未校验 `composerDraftLen` 归零即报 `submitted: true`。
- **修复**：
  1. [start-edge-antithrottle.ps1](file:///D:/Agent-Studio/_harness/start-edge-antithrottle.ps1) 补齐 `--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling`。
  2. `bd_dispatcher.py` 派发后校验 3–5s 内输入框是否发出，若卡在输入框自动触发 `web_intervene(action="focus")` / 重试，不盲等假空闲。
  3. 后续扩展层补丁：在 `MCP-SuperAssistant-G` 改为只调用 `chrome.tabs.update(tabId, {active:true})`（不调窗口 focus），做到副屏唤醒完全不抢主屏键鼠焦点，并实测输入框归零再报 `submitted: true`。
- **状态**：`1/2 修复中，3 待扩展侧补丁`

---

## 二、P1 / P2 工程与体验优化项

### ISS-002 [P1] · `watch_worker.py` 在派发卡输入框（`turnCount=0, composerDraftLen>0`）时误报 `settled_idle (exitCode=0)`
- **复现**：11:20 CST `task-390` 20s 后以 `exitCode=0` 退出，而消息根本没发出去。
- **修复**：`watch_worker.py` single 模式检测 `watchdogLastEvent == "supervisor-dispatch"` 且 `composerDraftLen > 0`（且 `turnCount == 0` 或 `lastReplyLen == 0`）时，上报 `dispatch_stuck_in_composer`（非 0 退出码），不再误判 `settled_idle`。
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-005 [P1] · Gemini 账号内置记忆污染新基线会话（串入老版本 UI 额度面板等需求）
- **来源**：用户 11:28 CST 实盘观察提醒
- **根因**：Gemini Web 账号级 Saved Info / Memory 会自动把老版本项目的需求带入新标签会话。
- **修复**：在 `bd_dispatcher.py` 的 `build_worker_prompt` 与 `build_judge_prompt` 顶部加入硬约束：`STRICT GROUND TRUTH: Base all work ONLY on files on disk in this slot and this task prompt. IGNORE any legacy project design, old UI quota panels, or past architecture remembered from Gemini account memory.`
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-006 [P1] · `extract_terminal_sentinel` 漏检“尾随简短说明文字”的 `[[SUPERVISOR_DONE]]`
- **复现**：11:28 CST Carbon 末尾输出 `...目录。[[SUPERVISOR_DONE]] 审计已完成（严格只读未改任何文件）。接下来你可以选择：`，`watch_worker` 返回 `sentinel: null`（因原正则只允许哨兵后跟标点，不允许尾随汉字/句子）。
- **修复**：放宽 `openai_compat_adapter.py` 的 `extract_terminal_sentinel`，在剥离代码块后的末尾 600 非代码字符中，只要 `[[SUPERVISOR_DONE]]` / `[[SUPERVISOR_BLOCKED: ...]]` 未被反引号/引号包裹作元引用（且不在旧 `<function_result>` 块内），即准确提取。
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-007 [P1] · `MCP-SuperAssistant-G` 暴露的 10 个内置 `browser_*` 工具 + `context-mode` 16KB 折叠提示
- **来源**：Gemini Carbon 实盘调用 6 工具底座体感反馈
- **根因**：① 扩展内置 `browser_list_tabs`/`browser_close_tab` 仍在工具列表中，无人值守 Worker 可能误点其他标签页；② `ctx_execute` stdout 超过 ~16KB 会自动折叠前半段进 FTS5。
- **修复**：在 `build_worker_prompt` 中明确写入两条硬纪律：① `NEVER call browser_* tools (only use ctx_* and edit_file).` ② `Keep each ctx_execute stdout under 14 KB (read files in <=250-line slices or filter via rg/ctx_search).`（同时建议后续在扩展设置里关闭 Built-in Browser Tools）。
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-003 [P2] · 首轮注入指令残留旧 `[DIRECTOR_FIRST_TURN_PREFLIGHT]` / `web-supervisor.web_list_workers` 幽灵提示
- **来源**：11:22 CST `get_window_state` 抓取 + Carbon 审计确认
- **根因**：`supervisor_mcp.py` 在 `web_dispatch_task` 对 0-turn Gemini 标签页自动拼入了 Direct 模式首轮预检文案。
- **修复**：检查 `supervisor_mcp.py` 的 `web_dispatch_task` 预检注入逻辑，仅在 `mode == "direct"` 且配置含 `web-supervisor`（或显式启用）时注入，纯 Worker 派发不灌幽灵工具名。
- **状态**：`已修复并单测验收通过（Slice 2B，84 passed）`

### ISS-004 [P2] · `:3006` 与 `:17881` 双 `supergateway` 实例共享默认 `~/.context-mode/context.db`
- **来源**：11:23 CST 自查 + Carbon 审计确认
- **修复**：为 `gateway-edge3006.json` / `gateway-slot1.json` / `gateway-slot2.json` 的 `ctx` 子进程显式注入独立 `env.CONTEXT_MODE_DATA_DIR`（如 `D:\Agent-Studio\_harness\data\edge3006`、`slot1`、`slot2`），彻底隔离 SQLite DB。
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-008 [P2] · `read_full_reply` 对 >11KB 长回复做了中间截断（`...[truncated 4444 chars]...`）
- **复现**：11:29 CST 读取 Carbon 15.8KB 完整报告时，中间 4,444 字符被 bridge/DOM 摘要截断。
- **记录**：后续排查 `supervisor_mcp.py` / `bridge/server.py` 的 `read_full_reply` 截断上限（应支持按需完整拉取或落盘路径返回）。
- **状态**：`已记录 / E2E 后优化`

### ISS-009 [P0] · 本机新版 `bd.exe` 已移除 `--no-daemon` 参数
- **复现**：11:33 CST 在 `e2e-sandbox-repo` 实盘执行 `bd --no-daemon init` 报 `Error: unknown flag: --no-daemon`。
- **修复**：`bd_dispatcher.py` 中 `bd_ready()` / `bd_close()` 改为 `bd --sandbox`（继续在子进程环境变量强制 `BEADS_USE_DAEMON=0`）。
- **状态**：`已修复`

### ISS-010 [P0] · 本机 `%USERPROFILE%\go\bin\bd.exe` 为 `CGO_ENABLED=0` 构建且未装 `dolt.exe`
- **复现**：11:34 CST 执行 `bd --sandbox init` 报 `embedded Dolt requires a CGO build`，执行 `bd init --proxied-server` 报 `dolt binary not found on PATH`。
- **修复**：在 `bd_dispatcher.py` 中增加零外部依赖的本地 JSON 任务图后端（`.harness/tasks.json`，支持 `id / title / description / labels / status / depends_on`，单写者原子落盘）：仓库有可用 `.beads/` 时优先走 `bd --sandbox`，无可用 `bd`/Dolt 时无缝回退至 `.harness/tasks.json`（同时记明：若后续要用原版 Beads，只需装 `dolt` 或 `npm i -g @beads/bd`）。
- **状态**：`已修复并实盘 E2E 验收通过`

### ISS-011 [P0 归因纠偏 · 经全新 Carbon 法医审计推翻旧误判] · `call 112/132` 真实死因是“无 `write_file` 被迫手搓 25KB 双重转义 JS”，而非 ESM `import`！
- **真相纠偏**：原始 42 次遥测证明 `ctx_execute(javascript)` 全程 15+ 次顶层 `import` 均绿灯通过（旧误判源于 `supergateway` 默认打印 `content: [[Object]]` 遮蔽了真实错误文本）。真正导致 `call 112`（11KB）与 `call 132`（25.1KB，重试 `call 140` 仅多 7 个转义字节！）全包报废的根因，是网关只暴露 `edit_file` 没放行 `write_file`，逼模型在 JS 字符串数组里做双重引号/反引号转义；另发现 `call 184/191/200` 连续 3 次 89B 空 `edits` 参数（高上下文 160K+ 退化/截断）与 `edit_file` 10 次累计回吐 40KB 冗余 Unified Diff 税。
- **黄金优化方案（详见 [CARBON_FORENSIC_OPTIMIZATION_AUDIT_2026-12-20.md](file:///D:/Agent-Studio/_harness/CARBON_FORENSIC_OPTIMIZATION_AUDIT_2026-12-20.md)）**：
  1. 网关“加 1 砍 13”收敛为**黄金 4 工具**（`ctx_execute`, `ctx_search`, `write_file`, `edit_file`）+ 扩展侧关掉 10 个 `browser_*`（`write_file` 经精确算账 ROI = **218.8×**）；
  2. `bd_dispatcher.py` 硬轮换阈值前移至 `contextTokens >= 135K || domNodes >= 4,500` + 派发首轮注入 Zero-Turn Repo Map；
  3. 修正 `build_worker_prompt`（单轮合并批读 + `write_file` 建新文件 `<12KB` + `execFileSync` 防 Bash 反斜杠）；
  4. 遥测日志展开 `isError: true` 的真实 `content[0].text`，杜绝 `[Object]` 盲区。
- **状态**：`已修复并实盘狗粮验收通过（Slice 1 + Slice 2A/2B，黄金 4 工具 + lean-fs-mcp.mjs）`

### ISS-012 [P1] · 隐身模式实盘证伪发现：复挂默认 Edge 进程会静默丢弃 `--disable-features=CalculateNativeWinOcclusion`
- **复现（12:33 CST）**：向已运行的默认 `msedge.exe` 进程拉起 `--new-window --disable-features=CalculateNativeWinOcclusion` 并立即 `hide` 至 `x=-3998`，Chromium 单实例 IPC 直接忽略新传入的防遮挡参数，导致离屏窗口被遮挡冻结（UIA 节点从 651 缩至 100，2,671 字卡在输入框直至瞬时 `show` 才发出）。
- **根治方案**：单屏隐身 Worker 必须用独立 `--user-data-dir=D:\Agent-Studio\_harness\edge-worker-profile` 冷启动独立 `msedge.exe` 进程，确保 `--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling` 真正生效（首次登一次 Google，之后全程纯离屏零闪烁）。
- **状态**：`已修复并单测验收通过（start-worker-edge.ps1 独立 Profile + watch-minimize，9 passed）`

### ISS-013 [P0 · 用户实盘抓出] · 复挂普通 Edge 离屏隐藏 + 桌面端旧会话残留 `stopVisible: true` 导致 `watch_worker` 傻等
- **复现（12:38 CST）**：架构师已在云端答完（桌面端已看到完整回复），但复挂默认 Edge 进程（无防遮挡参数）离屏后 DOM 冻结未重绘，且该桌面端创建的旧会话 `<session-id>` DOM 持续残留 `stopVisible: true`（`state="generating"`），导致 `watch_worker.py` 误判仍在生成而傻等。
- **修复**：① 单屏隐身 Worker 强制走独立 `--user-data-dir` 冷启带 `--disable-features=CalculateNativeWinOcclusion` 的独立 Edge 进程；② 在 `supervisor_mcp.py` / `watch_worker.py` 中，只要 `lastReplyTail` 出现未加引号的 `[[SUPERVISOR_DONE]]` 且 DOM 节点/字数连续 15s 不再增长，即使 `stopVisible: true` 也判定已完结并唤醒宿主（防僵尸停止按钮卡死）。
- **状态**：`已修复并单测验收通过（Slice 2B is_stale_stop_completed，84 passed）`

### ISS-014 [P1 · 用户实盘抓出] · `GeminiAdapter` 在 `lastReplyTail` 中将旧用户 Prompt 拼在 `[[SUPERVISOR_DONE]]` 之后导致尾窗漏检
- **复现（12:38 CST）**：`lastReplyTail` 文本形如 `...可直接锁版投产。[[SUPERVISOR_DONE]]【交叉质证 · 原始架构师...`，2,600 字回显 Prompt 紧跟在 `[[SUPERVISOR_DONE]]` 后面，把哨兵推离了末尾 360/600 字符窗口导致 `sentinel: null`。
- **修复**：在 `extract_terminal_sentinel` 识别到 `GeminiAdapter` 回显分隔或在非代码正文中放宽检查（忽略紧跟在 `[[SUPERVISOR_DONE]]` 后的重复用户 Prompt 片段，同时只在 `not state=="generating"` 或结合连续静止判定放行）。
- **状态**：`已修复并单测验收通过（Slice 2B 5000 字符独立行回退匹配，84 passed）`

### ISS-015 [P0 · 13:16 CST 实盘抓出] · `_AUTO_OR_WEAK_GEMINI_MODEL_RE` 漏掉 2026-12-18 新上线的 `helium`
- **复现**：5h 额度打到 100% 后 Gemini 网页端自动静默切换至 `Helium`，但原正则仅含 `auto|fast|flash|hydrogen|lite`，`is_auto_or_weak_gemini_model()` 返回 `False`，导致弱模型拦截闸门失效。
- **修复**：在 `supervisor_mcp.py` 将 `helium` 与中文 `基础` 加入 `_AUTO_OR_WEAK_GEMINI_MODEL_RE`，并补齐单测 `test_iss015_helium_detected_as_weak_gemini_model`。
- **状态**：`已修复并全量单测验收通过（84 passed）`

### ISS-016 [P0 · 13:16 CST 实盘抓出] · 额度探测被动滞后（41 分钟假缓存）且 `watch_worker --mode single` 无实时额度拦截与预警
- **复现**：`GEMINI_QUOTA_CACHE_TTL_SEC` 高达 1,200s 且缺少单标签轮询主动刷新，导致 41 分钟一直停在过期 `77%`；直到用户手工打开 `/usage` 才刷新为 `100%`，但 `watch_worker` 单标签循环仍继续死等。
- **修复**：`supervisor_mcp.py` 缩短缓存 TTL 至 `300s` 并新增 `refresh_gemini_quota_if_stale(max_age_sec=120.0)`；`watch_worker.py` 单标签循环每 2 分钟自动刷新 `/usage`、80%/90% 提前打印 `[quota-warning]`、100% 立即触发 `quota_exhausted_abort`（exitCode=2）。
- **状态**：`已修复并全量单测 + 实盘 0.0s 秒退冒烟验收通过`

### ISS-017 [P0 · 13:16 CST 实盘抓出] · 额度见底后陷入「伪生成死等」（35 字符思考占位文案 + 心跳噪声重置冻结计时）
- **复现**：`tabId: 1069056545` 连续 16 分钟卡死在 `"Putting together your final details"`（`stopVisible=true`），因扩展心跳与页面侧边栏总字数微跳导致原 `frozen_generating_sec` 计时器不断归零。
- **修复**：`watch_worker.py` 新增纯函数 `is_placeholder_generating_hung()`，基于仅追踪正文尾窗的 `static_since` 在占位文案静止 `>=180s` 且 `running_cards == 0` 时直接判定 `generating_hung_placeholder`（exitCode=2）退出报警。
- **状态**：`已修复并全量单测验收通过（84 passed）`

### ISS-018 [P0 · 13:16 CST 实盘抓出] · 缺少多轮运行中「静默降级急刹（In-Flight Kill Switch）」
- **复现**：原保护仅在派单前检查弱模型；若多轮循环跑到一半撞 100% 静默切去 `Helium`，扩展自动执行将继续让低智小模型改写本地代码。
- **修复**：`watch_worker.py` 新增 `evaluate_inflight_safety_abort()`，每轮轮询只要发现 `modelDowngraded == True` 或弱模型命中（含 `helium`），0 秒延迟自动触发 `web_intervene(action="stop")` 拍停生成并退出 `model_downgraded_abort`（`emergencyStopped: true`）。
- **状态**：`已修复并全量单测验收通过（84 passed）`

### ISS-019 [P1 · 13:12 CST ATP 调研实盘新发现] · 浏览器扩展对同一次调研工具卡片连发重复 RPC（40% 重复调用）
- **复现**：在 `:3006/sse` 日志 `task-990.log` 中观测到 `id=18/19` 连续发了 2 次完全相同的 `ctx_execute`，`id=27/28` 连续发了 2 次完全相同的 `ctx_search`（总 5 次调用中有 2 次完全重复）。
- **根因/后续方向**：`MCP-SuperAssistant-G` 的 Auto-Execute 观察器在 DOM 重绘瞬间重复触发了同一张未标记已执行的卡片；待后续在本地网关层（或扩展 `background.js` 补丁）加 5 秒内相同 `(tool, argsHash)` 请求去重缓存即可根治。
- **状态**：`已实盘取证记录 / 待纳入下一轮网关幂等去重`

### ISS-020 [P0 · 2026-12-30 已修复] · AI Studio Build 发送键「假锁定」（`sendButtonAriaDisabled="true"`），并非额度耗尽！
- **复现与纠偏来源**：2026-12-29 夜间至 12-30 凌晨在 `ComplianceRAG` Build App（`0a0cd0f1-b2bc-4aaa-9d65-1d644d6609e9`）连续跑完两轮重任务后，新打开该 App 标签页（含 `?showCode=true`）并执行 `new_session` / 文本派发时，扩展持续返回 `send_button_disabled`（`sendButtonAriaDisabled="true"`），导致调度侧误判为 Build 已限额/锁死并提前切去 Gemini Web。**经用户 2026-12-30 实盘核实：Build 并无限额，发送键仅处于前端 `aria-disabled="true"` 假锁定状态，直接点击灰色发送键即可提交！**
- **已落地修复（三重门槛判定 + 机械强点灰键）**：
  1. **三重判定 SSOT（`quota_policy.py:evaluate_build_quota_triple_check` + `supervisor_content.js:evaluateBuildQuotaTripleCheck`）**：仅当 **(1) HTTP 429 / 配额信号**、**(2) 后台 Build 额度记录已耗尽（`buildQuotaExhaustedAt` 当日周期未重置或活跃 Build slot cooldown）**、**(3) 发送键灰显**三者**同时为真**时，才判定为 `build_quota_exhausted_confirmed` 拒绝发送；
  2. **机械强点破除假锁定（`supervisor_content.js:mechanicalForceClickSendButton` + `supervisor_background.js:performTrustedDebuggerClick`）**：在 `dispatch` 与 `rescue` 路径中，只要前两项条件未同时成立，即使发送键呈现 `aria-disabled="true"` 灰色假锁定，也机械执行 MAIN-world 同步 + DOM 点击，并在合成事件（`isTrusted=false`）被拒时自动经 `chrome.debugger`（`Input.dispatchMouseEvent`）向按钮坐标发送后台原生 `isTrusted=true` 鼠标点击并立刻 `detach`（不抢焦点，最多 2 轮，确认草稿清空或 Stop 出现）；
  3. **后台额度透传与可观测性（`supervisor_mcp.py:_get_backend_build_quota_state` / `_build_quota_rpc_fields`）**：`web_dispatch_task`、`nudge`、`rescue`、`watch_worker.py`（自动救场、丢包催促改走 `dispatch`、压缩重注）与 `ai_studio_rescue_retry.py` 统一向扩展透传 `desiredModel` 与 `backendBuildQuotaExhausted`（精确匹配 `account:<acct>` / `tab:<id>` / 多账号隔离并排除纯 Gemini 账号冷却），并在 `quota_status` 中同步暴露 `buildQuota`。
- **状态**：`已修复并纳入 VM + pytest 回归测试`

### ISS-021 [P0/P1 · 2026-12-31 已修复] · Gemini Web 任务模式静默回退裸 Chat + `:3008` Streamable HTTP 原生远程 MCP 握手兼容性加固
- **复现与根因**：
  1. **Gemini Web 任务模式与原生 MCP 探测断层**：`supervisor_content.js` 中 `findGeminiWorkModePair` 未剥离 `<mat-icon>`/`<svg>`/`.badge` 字体连字且存在 `!txt && CHAT_RE.test(aria)` 短路，未穿透 Shadow DOM / `mat-button-toggle` / 单下拉切换器，且 `dispatch` 在 `turnCount === 0` 时传了 `waitForMount: false`；当切换器未检出且 `:3008` 原生连接器未挂载时，静默在无任何工具的裸 `chat` 模式下发出提示词；
  2. **`:3008` Streamable HTTP 协议细节不兼容云端探针**：`streamable-mcp-hub.mjs` 原先采用 `sessionIdGenerator: undefined` 纯无状态模式（`initialize` 不返回 `Mcp-Session-Id`），对仅带 `Accept: application/json` 的 `POST` 请求返回 `HTTP 406 Not Acceptable`，非 `OPTIONS` 响应缺少 CORS 暴露头，且部分下游工具 `annotations` 含空字段 / 缺 `additionalProperties: false`；
  3. **配套白名单与遥测缺口**：油猴脚本严格模式白名单缺 `file_skeleton`、`ast_search`、`peer_send` 及 `omniroute`/`tailebbb35`/`tailscale`；`harness-stdio-shim.mjs` 拦截 `BLIND_READ_BLOCKED` / `SPIN_LOOP_BLOCKED` 时未写 `errorPreview`；Tailscale Funnel 存在 `/` 与 `/mcp` 双重冗余路由。
- **已落地修复**：
  1. **`supervisor_content.js`**：新增 `closestDeep` + `collectDeepNodes` + `cleanNodeLabel` 剥离图标/徽章并全链路穿透 Shadow DOM（含侧栏子树剪枝与 `+` 菜单项深层扫描），修复 `aria-label` 短路，扩展 `TASK_RE` 覆盖 `任务|Tasks?|Agent|Spark`（含 `Beta`）与单下拉模式切换器；`turnCount === 0` 时开启 `waitForMount: true`（`3500ms`），自动检查 `+` 菜单挂载 MCP 连接器，并在 `reqWorkMode === "task"` 且模式未就绪且原生 MCP 未挂载时 Fail-Closed 返回 `gemini_task_mode_and_mcp_unready`；
  2. **`streamable-mcp-hub.mjs` + `peer-send-tool.mjs` + `lean-fs-mcp.mjs`**：实现有状态 `Mcp-Session-Id` 会话池（30 分钟空闲回收 + `DELETE` 销毁 + 失败批量 `initialize` 零泄漏 + `409/406` `GET` 零误杀活跃 SSE + 无会话头平滑无状态回退）、`POST` `Accept` 自动补齐（彻底消除 `HTTP 406`）、全路由 CORS 与 `Mcp-Session-Id` 暴露头、`GET` SSE 20s `: keepalive` 心跳、11 个工具全量 4 布尔 `annotations` + `additionalProperties: false`、下游 `2025-06-18` 协议握手、RFC 9728 `X-Forwarded-Proto` OAuth 元数据修正、多层 URL 编码宽容脱敏请求日志（`redactSecrets`）及重复启动 `/healthz` 自检退避；
  3. **油猴 `v6.4.4` + `harness-stdio-shim.mjs` + Funnel 路由**：补齐白名单、补写 `errorPreview`、重置 Tailscale Funnel 为单一 `/` -> `http://127.0.0.1:3008` 路由。
- **状态**：`已修复并通过本地 :3008 + Tailscale Funnel 实盘 HTTP 探针及全量单测验收`

### ISS-022 [P0 · 2026-12-31 已修复] · 实盘 `<side-navigation-v2>` 包裹 `<chat-window>` 误剪枝 `<chat-spark-toggle>` / `+` 菜单 + `#harness-mcp-v6-badge` 伪造 `nativeStreamableMcpMounted: true`
- **复现与根因**：
  1. **`<side-navigation-v2>` 顶层包裹树误剪枝**：Google Gemini Web 实盘 Angular DOM 将 `<bard-sidenav-container><bard-sidenav-content><chat-window>`（含输入框、`<chat-spark-toggle>` 对话/任务切换器与 `+` 工具按钮）全部包裹在顶层 `<side-navigation-v2>` 元素内；原先 `TURN_OR_NAV_SEL` / `isIgnoredScope` / `isIgnoredPlusScope` 将 `side-navigation-v2` 列入侧边栏跳过选择器，导致 `collectDeepNodes` 在根节点一层直接把整棵主聊天区剪枝，完全扫不到 `<chat-spark-toggle>` 与 `+` 按钮；
  2. **油猴悬浮徽章伪造原生 MCP 已挂载 + 绕过 Fail-Closed**：挂载在 `document.body` 上的油猴自动确认徽章 `#harness-mcp-v6-badge`（文本 `"MCP Allow v6.4.x"` 命中 `harness[-_ ]?mcp`）未被 `EXT_SCOPE_SEL` 排除，导致 `detectNativeStreamableMcp("gemini")` 恒返回假阳性 `true`；叠加原逻辑在 `nativeMcpMounted === true` 时未对 `reqWorkMode === "task"` 强制拦截，致使 `<chat-spark-toggle>` 被剪枝漏检后仍静默落入裸 `对话 (Chat)` 模式提交；
  3. **`<gem-segmented-button>` 选中态类名与 `Helium` 降级正则对齐**：实盘 `<chat-spark-toggle>` 使用 `<gem-segmented-button class="gem-segmented-button gem-segmented-button-selected">` 标记当前选中模式（子 `<button>` 无 `aria-pressed`）；此外 `supervisor_content.js:readUiSelectedModel` 弱模型正则漏同步 `ISS-015` 的 `helium` / `基础`。
- **已落地修复**：
  1. **精确侧栏剪枝（`supervisor_content.js`）**：从 `TURN_OR_NAV_SEL`、`isIgnoredScope`、`isIgnoredPlusScope` 及诊断 `ignored` 选择器中移除外层容器 `side-navigation-v2`，仅精确剪枝真正的侧边栏抽屉 `side-navigation-content, bard-sidenav`；
  2. **排除油猴徽章 + 严格 Fail-Closed `geminiMode: "task"`**：将 `#harness-mcp-v6-badge, [id^="harness-mcp"]` 加入全部 `EXT_SCOPE_SEL` / `isExt` / `isExtNode`；当 `reqWorkMode === "task"` 且切换器未就绪时，无论 `nativeMcpMounted` 是否为真一律 Fail-Closed 拒发（已挂载返回 `gemini_work_mode_toggle_not_found`，未挂载返回 `gemini_task_mode_and_mcp_unready`），并将首轮水合等待上限提升至 `waitMs: 10000` 并附带 `workModeDiagnostics`；
  3. **`gem-segmented-button-selected` 识别 + `Helium`/`基础` 降级对齐 + VM Test C9h**：`isWorkModeBtnSelected` 支持向上穿透 `gem-segmented-button` 并匹配 `gem-segmented-button-selected`；`readUiSelectedModel` 补齐 `helium` 与 `基础`（与 `supervisor_mcp.py:_AUTO_OR_WEAK_GEMINI_MODEL_RE` 1:1 对齐）；`test_supervisor_bridge.mjs` 新增实盘 DOM 同构回归用例 `Test C9h`（`45/45` 全绿）。
- **状态**：`已修复并在 Gemini Web 任务模式 + :3008 Streamable HTTP MCP 实盘独立盲审与全量门禁验收通过`

### ISS-023 [P0 · 2026-12-31 已修复] · `watch_worker.py` 在 Gemini Web `:3008` 活跃执行工具期间忽略 `--frozen-generating-sec` 且漏关联 `streamable-*` 遥测（`180s` 误报 `generating_hung_placeholder`）
- **复现与根因**：
  1. **硬编码 `threshold_sec=180.0` 覆盖 `--frozen-generating-sec`**：`watch_worker.py:run_watcher` 仅将 `frozen_generating_sec` 传入 `evaluate_snapshot`，却在 `is_placeholder_generating_hung(...)` 调用处硬编码 `threshold_sec=180.0`，导致传入 `--frozen-generating-sec 900` 仍在 `180s` 提前触发 `generating_hung_placeholder`；
  2. **无 `tabId` 网关遥测被 `_read_telemetry_summary(tab_id=...)` 全量丢弃**：`:3008`（`streamable-*`）与 `:3006`（`edge3006-*`）经 `harness-stdio-shim.mjs` 写入 `tool-telemetry.jsonl` 时仅携带 `server` 前缀而不含浏览器 `tabId`，原 `_read_telemetry_summary` 在 `row_tab is None` 时直接 `continue`，导致 `watch_worker.py` 输出 `lastToolCallAgeSec: null`，且 `is_placeholder_generating_hung` 未检查近期活跃工具调用。
- **已落地修复**：
  1. **按通道关联网关遥测（`supervisor_mcp.py:_read_telemetry_summary` / `_telemetry_server_matches_channel`）**：新增可选 `channel_mode` 参数——在保留显式 `tabId` 跨标签严格隔离的前提下，当 `row_tab is None` 时自动为 `gemini` 关联 `streamable-*` / `peer-send` 遥测、为 `aistudio*` 关联 `edge3006-*` 遥测，并兼容 `durationMs` 与 `errorPreview` 字段；
  2. **遵守 `--frozen-generating-sec` + 活跃工具抑制误报（`watch_worker.py:is_placeholder_generating_hung` / `run_watcher` / `run_direct_pair_watcher`）**：`run_watcher` 将 `threshold_sec=frozen_generating_sec` 与 `last_tool_call_age_sec=telem.get("lastToolCallAgeSec")` 传入 `is_placeholder_generating_hung`；只要近期 `:3008` 工具调用年龄 `< threshold_sec` 即抑制空回复/占位文案假死误报，并补齐 `test_iss023_gemini_3008_streamable_telemetry_and_frozen_generating_sec` 回归单测。
- **状态**：`已修复并通过全量 pytest (110/110) 验收`

### ISS-024 [P0 · 2027-01-01 已修复] · Google Gemini 云端跨轮复用 `Mcp-Session-Id` 超 30 分钟（实盘 96 分钟）及 `streamable-3008` 重启丢失内存会话导致 `POST /mcp/<secret> rpc=tools/list` 返回 `HTTP 404`（当轮 0 本地 MCP 工具）
- **复现与实盘日志锚点（`.runtime/logs/streamable-3008.log` @ `2026-12-31T15:56:40.386Z` & `16:41:33.796Z`）**：
  - Google Gemini 后端跨轮次长连接池化复用 `Mcp-Session-Id` 远超 30 分钟（实测 `sid=9217c0ca-10fd-440f-8fc1-e6bec2007c6f` 空闲 96 分钟后直接发起 `POST /mcp/<secret> rpc=tools/list proto=2025-11-25`）。
  - 因 `local-runtime/streamable-mcp-hub.mjs` 原默认 `SESSION_IDLE_TTL_MS = 30 * 60 * 1000`（30 分钟）且仅在进程内存中保存会话，过期或 `streamable-3008` 重启后 `tools/list` 返回 `HTTP 404`；Google 虽随即重发 `initialize` + `notifications/initialized` 建立新会话（`sid=ccd591c6-...`）并 `DELETE` 旧会话，**但在当前轮次不会重试 `tools/list`**，直接导致该轮 Gemini 在 `0` 本地 MCP 工具状态下裸跑！
- **已落地修复（兼顾 MCP `2025-11-25` 规范与 `404` 安全边界）**：
  1. **默认空闲 TTL 提升至 24 小时（`local-runtime/streamable-mcp-hub.mjs`）**：`DEFAULT_SESSION_IDLE_TTL_MS = 24 * 60 * 60 * 1000`（支持 `HARNESS_MCP_SESSION_TTL_MS` 环境变量覆盖并带 `NaN`/非法值防自旋校验）；
  2. **零密钥会话元数据原子落盘与透明重水合（`.runtime/streamable-3008-sessions.json`）**：仅持久化活跃未过期会话的纯元数据（`sid`、`createdAt`、`lastActivityAt`、`protocolVersion`——**零密钥、零 URL、零鉴权头**），采用临时文件原子重命名写盘，在显式 `DELETE`、TTL 过期与容量淘汰时立即清理磁盘记录（优雅 `close()` 先刷盘保留活跃会话再关内存传输层；隔离单测支持 `sessionsFile` / `--sessions-file` / `HARNESS_MCP_SESSIONS_FILE`）；Hub 启动及首包请求时通过内存合成 Web Standard `initialize` + `notifications/initialized` 透明重水合有效会话，重启后池化 `tools/list` / `tools/call` / `GET` SSE 直接 `200 OK`，而未知/伪造或已 `DELETE`/过期会话仍严格返回 `HTTP 404`；
  3. **同轮独立红队盲审顺带加固**：修复 `watch_worker.py:evaluate_direct_pair` 双标签 `w_telem`/`d_telem` 跨通道活跃工具年龄串扰、`supervisor_mcp.py` 中 `nudge(inject_instructions="never"|"always")` 绕过 Gemini 弱模型 Fail-Closed 拦截与 `web_subagent(spawn)` 切模/派发失败槽位泄漏、`supervisor_content.js:select_model` 图标连字（`flash_on`）清洗与 `model_option_disabled` 快败，以及 `governance_verifier.py` / `openai_compat_adapter.py` / `supervisor_mcp.py` 的 `urllib` `http`/`https` 协议白名单校验。
- **状态**：`已修复并通过 test-streamable-mcp-hub.mjs (5/5)、VM bridge (47/47) 与全量 pytest 回归验收（注：外部宿主可在空闲时重启一次 streamable-3008 加载新会话持久化代码）`

---

## 三、`agy-powertools`（v2.20.12）裁决归档（Carbon 源码级核验结论）

- **✅ E2E 绿灯后接入**：自研 ~60 行平级伴生插件 `agy-powertools-mods-harness-dispatch`（`plugin.json` + `subagent-adapter.json` + `adapter.mjs`），经 Powertools NDJSON Stdio v1 协议包装 `bd_dispatcher.py`，零修改 Powertools 本体，支持 UI 面板 0-Token 触发及 `external-wakeup.mjs` 异步完结 `<SYSTEM_MESSAGE>` 唤醒；保留 Powertools 被动只读遥测 UI。
- **❌ 明确不装**：`auto-skill`（与 `hindsight`/`context-mode` 重叠且自动改 `AGENTS.md` 破缓存）、`delete-guard`（每删临时文件偷偷调 `~/.codex` 烧外部额度）、`agy-supplier-models`（破坏四池隔离）、`agent-commander`（无四池配额闸门，会打穿 3% Pool C 红线）。
