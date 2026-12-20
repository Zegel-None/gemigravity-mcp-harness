---
status: accepted
date: 2026-12-20
decision-makers: [Gemigravity Harness Team]
---

# ADR-0006: “85% 疏 + 15% 堵”实时代码认知供给、扩展去黑盒化与 v0.4.1 唤醒体验闭环

## 一句话结论

用本机开源 `CodeGraph` + `Srclight` 搭配双仓 Git `post-commit` 自动保鲜与精选 3 工具只读服务 `repo-intel-mcp.mjs`（自带 ~300ms 脏文件 Lazy Sync、闭合函数体与 `M of M` 调用完备性证明）替代大窗口盲读，将 `patch_extension.mjs` 内嵌运行时脚本拆为真实 `.js` 源文件实现 100% AST 可见性，并闭环修复 Issue #10~#16（发送键适配、首轮全局指令只读预检、流式防误报离线、`<1s` 丝滑自动发送、行内 `[[SUPERVISOR_DONE]]` 秒级唤醒及 `40KB` 输入框柔性引流）。

## 背景与痛点（发生了什么真问题）

- **冷启动盲读撑爆输入框（240KB 死机事件）**：双仓大改后静态索引断更，且 `patch_extension.mjs` 把 2,400+ 行运行时代码封在反引号模板字符串里导致 AST 工具扫出 `0 symbols`。新标签因看不清函数闭合边界与上下游调用全集（心里没底），叠加单轮自动发送慢，本能发起多并发 `read_lines`，8~9 个 ~23KB 结果绕过单包 28KB 熔断拼出 240KB 直接卡死渲染进程。
- **线上体验与唤醒延迟五连卡点（Issue #10~#14）**：① AI Studio Build 白色圆形 `↑` 发送键漏配且 `rescue` 漏发普通草稿，误落 `/apps` 还会烧每日 10 次新建 App 额度；② 首轮未预检全局共享 `Custom instructions` 易跨项目串台；③ 流式生成期连续 2 次瞬时 `inspect` 超时就误报 `tab_or_bridge_offline`；④ 工具结果注入后主线程重排卡顿且空转等 15 秒才自动发出；⑤ 句末内联 `...。[[SUPERVISOR_DONE]]` 被行首正则漏检，白等 55 秒靠 `oom_high_risk` 偶然唤醒。

## 最终决策（我们怎么定）

1. **85% 正面认知疏导（疏）**：
   - **扩展去模板字符串黑盒**：把 `watchdog.js`、`supervisor_content.js`、`supervisor_background.js`、`token_tap_main.js` 拆为 `extension/runtime/` 下真实 `.js` 源码，由 `patch_extension.mjs` `readFileSync` 组装，`Srclight`/`CodeGraph` 符号覆盖率从 `0%` 升至 `100%`。
   - **开源双引擎 + 零人工保鲜**：双仓启用 MIT 开源 `CodeGraph 1.6.3` 与 `Srclight 0.25.3`，挂载 `.git/hooks/post-commit` 自动增量刷新索引与 `<4KB` 的 `_harness/blackboard/REPO_MAP_LIVE.md`。
   - **`:3006` 精选 3 工具只读 MCP（`repo-intel-mcp.mjs`）**：仅暴露 `codebase_map`、`locate_symbol`、`inspect_symbol_and_callers`，内置脏文件 Lazy Sync-on-Read，直接返回闭合 AST 函数体与 `[FRESH @ HEAD(+dirty) | Symbol: xxx (NL, closed) | All Workspace Callers: M of M shown | Callees: K]` 完备性头，单次输出硬控 `<4KB`（超大函数自动降级为结构化大纲+行号指针）。
2. **15% 最简无感护栏（堵）与体验闭环（Issue #10~#16）**：
   - 扩展侧做 `(turnSessionId, callId)` 严格幂等去重、新轮次自动作废旧轮未插入卡片、输入框累计 `40KB` 柔性指针引流（不报错打断，人工直聊 24/7 护航不越权）；
   - 补齐白色圆形 `↑` 发送键 + Angular `FormControl` 事件链 + `1.5s` 草稿归零复核 + 默认锁死 `/apps` 新建 App；首轮只读预检 `Custom instructions`；流式推进期抬高离线去抖阈值；`<1s` 丝滑自动提交；扩展与 Python 双端秒级识别行尾内联 `[[SUPERVISOR_DONE]]`。

## 为什么这么选（底层账怎么算）

- **大禹治水，堵不如疏**：Agent 并发拉取几百 KB 的根因不是“贪心”，而是缺少函数头尾边界与“除此之外再无别处调用”的完备性证明（认知未闭合）。给齐闭合 AST 块 + `M of M` 全集信号 + `<1s` 往返速度后，Agent 自然只取 1~3KB 就果断下刀，比堆叠禁令省下 90% 废 Token。
- **复用成熟 MIT 开源 + 薄封装省 Schema**：直接复用本机 Rust `CodeGraph` 与 `Srclight` SQLite 图谱（`node:sqlite` 只读毫秒级查询），只向 `:3006` 暴露 3 个聚合工具，避免挂载 20 个原生碎工具撑爆首轮 Prompt。

## 舍弃了什么（备选方案与取舍代价）

- **舍弃 `Serena`（LSP 常驻方案）**：GPL-3.0 协议存在传染风险，且多语言常驻 LSP 进程动辄占用数 GB 内存，会与 Edge 工作标签直接争抢物理内存。
- **舍弃“纯靠死板报错限流”方案**：若单轮超限直接抛错拒绝执行，会打断 Agent 推理链并诱发反复重试空转；改为柔性落盘/结构化行号大纲引流，安全与效率兼得。

## 防回退红线与对应验证

1. **禁止回退模板字符串巨石补丁**：扩展新增运行时逻辑必须写入 `extension/runtime/*.js` 并保持 `srclight`/`codegraph` 可直接索引符号（由 `test-repo-intel-mcp.mjs` 实测 `parseSentinel` 闭合提取守门）。
2. **禁止裸跑失步索引或超 4KB 导航包**：`repo-intel-mcp.mjs` 双份文件 SHA-256 必须严格一致，所有输出 `< 4096` 字节且脏文件必须触发 `+dirty` Lazy Sync。
3. **禁止绕过新建 App 硬锁与全局指令预检**：默认严禁向 `/apps` 落地页发首轮新建 App；严禁自动改写账号级全局 `Custom instructions`。
