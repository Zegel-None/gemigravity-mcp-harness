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

---

## 三、`agy-powertools`（v2.20.12）裁决归档（Carbon 源码级核验结论）

- **✅ E2E 绿灯后接入**：自研 ~60 行平级伴生插件 `agy-powertools-mods-harness-dispatch`（`plugin.json` + `subagent-adapter.json` + `adapter.mjs`），经 Powertools NDJSON Stdio v1 协议包装 `bd_dispatcher.py`，零修改 Powertools 本体，支持 UI 面板 0-Token 触发及 `external-wakeup.mjs` 异步完结 `<SYSTEM_MESSAGE>` 唤醒；保留 Powertools 被动只读遥测 UI。
- **❌ 明确不装**：`auto-skill`（与 `hindsight`/`context-mode` 重叠且自动改 `AGENTS.md` 破缓存）、`delete-guard`（每删临时文件偷偷调 `~/.codex` 烧外部额度）、`agy-supplier-models`（破坏四池隔离）、`agent-commander`（无四池配额闸门，会打穿 3% Pool C 红线）。
