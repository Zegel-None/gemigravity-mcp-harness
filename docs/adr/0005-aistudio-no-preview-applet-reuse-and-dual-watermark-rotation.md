---
status: accepted
date: 2026-12-20
decision-makers: [Gemigravity Harness Team]
---

# ADR-0005: AI Studio Build 默认关闭实时预览、固定 Applet UUID 复用与“Token + 内存”双水位主动轮转

## 一句话结论

所有 AI Studio Build 工作页 URL 强制规范化为 `?showAssistant=true&showCode=true`（关闭吃内存的右侧实时 Preview），每个本地仓库绑定固定的 Applet UUID 通过页内 `+`（`new_session`）复用而不乱建新应用；并以 AI Studio 服务端 `~256K` 自动压缩点为物理锚点，按 `config/harness-policy.json` SSOT 四级水位（派单前 `180K Token / 30K DOM / 55 轮 / 850MB 堆内存`、任务中软顶 `240K Token / 45K DOM / 1200MB 堆内存`、强制轮转 `340K Token / 60K DOM / 65 受管轮次 / 1500MB 堆内存`、硬上限 `400K Token`，空闲回收 `60m / 3600s`）执行主动轮转。

## 背景与痛点（发生了什么真问题）

- **每天新建 Applet 有硬上限（~10 个/天）**：如果在 `/apps` 落地页每跑一个任务就新建一个 Applet，不到半天就会撞上 `CreateApplet 429` 限流直接罢工。
- **右侧 WebContainer / iframe 实时预览是内存黑洞**：用 AI Studio Build 当本地 MCP 编码底座时，我们根本不需要跑它自带的远程 React 预览框；开着 `showPreview=true` 会白白多吃几百 MB 渲染内存并频繁触发无意义的远端构建报错。
- **长对话越跑越慢、且需对齐服务端 `256K` 自动压缩锚点**：实测 AI Studio Build 在 `~256K` 上下文处会触发服务端历史自动压缩（DOM 保留全量未压缩节点，而 History RPC 回落至 `~255K`），超过 `240K~340K` 上下文、`45K~60K` DOM 节点或 `1.2GB+` JS 堆内存后，不仅缓存失效率与推理延迟上升，Chromium 标签页还会面临 OOM 风险。

## 最终决策（我们怎么定）

1. **URL 强制去预览规范化（E-02）**：
   - `normalize_aistudio_build_url`（Python）与 `normalizeSupBuildUrl`（扩展后台）统一剔除 `showPreview`，强制补齐 `?showAssistant=true&showCode=true`。
   - 遇到意外 HTTP 404 页面时，`watch_worker.py` 自动导回最近一次已知的规范化 `last_known_applet_url`（E-05）。
2. **固定 Applet UUID 注册表复用 + 极简角色卡（E-02）**：
   - `AiStudioBuildAppletRegistry` 为每个目标仓库持久化绑定固定 Applet UUID，切换任务时一律调用页内 `new_session`（点击页内 `+` 新对话），绝不消耗每日新建应用配额；同时硬编码拦截受保护的宿主标签页 `c076e051` / `96f9ea4b`。
   - `build_minimal_role_card` 将首轮派单角色卡压缩在 `<= 12` 行以内，不塞冗长废话。
3. **Token + DOM + 轮次 + JS 堆内存多维 SSOT 水位主动轮转（E-03 & E-07 & Commit 4 校准）**：
   - **派单前软水位（`preDispatch`）**：Build `contextTokens >= 180,000`（Gemini Carbon 为 `160,000`；失温冷缓存提前至 `120,000` / `80,000`）、`domNodes >= 30,000`、`turns >= 55` 或 `jsHeapUsedMB >= 850MB` 时，趁还没开新活先原地 `new_session` 洗干净上下文。
   - **任务中软天花板与硬轮转（`midTaskSoft` / `hardRotate` / `hardLimit`）**：任务中达 `240,000 Token / 45,000 DOM / 1,200MB 堆内存` 进入长上下文预警（不在改码中途硬切），达 `340,000 Token / 60,000 DOM / 65 受管轮次 / 1,500MB 堆内存`（硬顶 `400,000 Token`）时落盘交接并强制轮转；`DBG-02` 通过 `text_chars >= max(48000, int(rpc_val * 4.5))` 精准识别 `256K` 服务端自动压缩态，避免误判为陈旧 RPC。
   - **重度空闲页回收（仅限 `agent_managed` 页）**：空闲超 `60 分钟（3600s）` 且堆内存膨胀的受管 Worker 页允许后台回收，保留规范化 `appletUrl` 以便下次秒开复用。

## 为什么这么选（底层账怎么算）

- **配额账**：固定 UUID 复用把“每天最多跑 10 个任务”变成了“每天只受模型对话额度限制，可跑上百个子任务”。
- **内存与稳定性账**：关掉无用 Preview + 850MB/1200MB 提前换页，让单浏览器实例 24 小时连续跑也不会把宿主机内存吃满。

## 舍弃了什么（备选方案与取舍代价）

- **舍弃“一任务一新建 Applet 的完全隔离”**：页内 `new_session` 同样清空了对话上下文，却省下了 100% 的 `CreateApplet` 配额。
- **舍弃“把一个 1M 上下文窗口死磕到底”与“88K/18 轮过早枷锁”**：既移除早期 `88K/18 轮` 的隐藏早切锁以吃满 `1:20:100` 热缓存红利，又在 `180K/240K/340K`（锚定 `256K` 服务端自动压缩水位）边界处主动切分交接，兼顾长任务连贯性与防 OOM 稳定性。

## 防回退红线与对应验证

- **严禁回退的红线**：
  1. 绝不允许自动化调度脚本在已有绑定 UUID 时反复访问 `/apps` 落地页新建 Applet。
  2. 绝不允许触碰、复用、重置或关闭受保护 Applet `c076e051` / `96f9ea4b`。
- **守护测试**：`supervisor/tests/test_phase2_phase3_dispatcher.py`、`supervisor/tests/test_monorepo_ssot_invariants.py` 与 `supervisor/tests/test_extension_net_tap.mjs`。
