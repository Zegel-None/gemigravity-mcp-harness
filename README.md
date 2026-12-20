# Gemigravity MCP Harness

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![Node.js >=22](https://img.shields.io/badge/Node.js-%3E%3D22-brightgreen.svg)](https://nodejs.org/)
[![Python 3.12+](https://img.shields.io/badge/Python-3.12%2B-blue.svg)](https://www.python.org/)
[![Platform: Windows Single-Screen Ready](https://img.shields.io/badge/Windows-Allow--Minimize%20Stealth-0078D4.svg)](local-runtime/stealth/toggle-stealth-worker.py)

**Gemini + Antigravity + Token-Economics-First MCP Harness**

> 把 **Google AI Studio Build（Neon / Carbon）**、**Gemini Web / Desktop（Ultra）** 与 **Google 全家桶生态** 整合为一个以 **Antigravity** 为唯一入口、极度克制 Token 消耗、支持单屏自由最小化后台运行的自动化 AI 编程工作台。
>
> *A token-economics-first, zero-headless-DOM multi-pool AI coding harness uniting Antigravity, Google AI Studio Build, Gemini Web/Desktop, and the Google Workspace / Ultra ecosystem behind a single non-intrusive entrypoint.*

---

## 为什么做 Gemigravity MCP Harness？

传统多 Agent / 网页套壳编程方案普遍存在四大黑洞：
1. **无头 DOM 脆弱与 30+ 臃肿工具 Schema**：每轮重读上万 Token 垃圾文本，整文件重写烧穿 `100×` 输出/思考单价，还常因浏览器扩展重复发射 RPC 产生 40% 无效调用。
2. **忽视 Gemini 4 的 `1 : 20 : 100` 缓存经济学**：缓存读 (`1×`) vs 未缓存输入 (`20×`，2027-01-12 缓存写生效后 `25×`) vs 思考+输出 (`100×`)；轻载任务盲目开新会话白交冷启动与重建心智税，而闲置超 `270s`（5 分钟 TTL 临期）的重会话硬续又会撞上 `cached==0` 的全量冷穿透。
3. **额度撞墙后静默降级小模型瞎改代码**：Gemini 5h 配额到 100% 时网页端会自动切至轻量模型（如 `Helium` / `Auto`），无实时急刹就会让低智模型破坏本地代码库。
4. **单屏用户无法最小化浏览器**：直接最小化 Chromium 会触发 `CalculateNativeWinOcclusion` 导致后台页面假死，但开源用户不可能人手一块副屏。

---

## 核心架构与已验证实测战果

```text
[Antigravity (唯一主驾入口 · 不进自动烧额池)]
        │  0-Token 确定性派活 + 四重硬门禁 + 写审分离 (Maker != Judge)
        ▼
[0-Token Supervisor & Auto-Dispatcher (antigravity-web-supervisor)]
   ├── 额度雷达与防降级急刹：2 分钟主动刷 /usage · 80%/90% 预警 · 100%/Helium 0 秒 stop 熔断
   ├── 三段式 + 270s TTL 动态路由：低温锁死热复用 (<25K Web / <20K Build 净历史) · 失温保护 · 硬顶轮换
   └── 多池分工：AI Studio Build (Neon/Carbon) ↔ Gemini Web Ultra ↔ CLI 池 (>15% 启用)
        │
        ▼
[黄金 4 工具 + 5 秒去重与遥测垫片 (local-runtime/)]
   ├── harness-stdio-shim.mjs   → 5s 相同 RPC 幂等去重 (0ms 命中) + tool-telemetry.jsonl 真实错误展开
   ├── context-mode (SQLite FTS5) → ctx_execute + ctx_search (>16KB 自动外置双 FTS5+RRF，调研任务救命刚需)
   ├── lean-fs-mcp.mjs          → edit_file (折叠返回 <150B, 剥离 structuredContent) + write_file (≤150行/6KB 防重写硬锁)
   └── Windows 单屏假最小化保活  → toggle-stealth-worker.py watch-minimize + start-worker-edge.ps1
```

### 同日同机实盘对比（旧 6 工具基线 vs 黄金 4 工具架构）

| 实战场景 | 工具调用次数 | 工具报错数 | 收尾上下文水位 | 端到端结果 |
|---|---|---|---|---|
| 旧 6 工具基线（无 `write_file`，`edit_file` 回吐 40KB Diff） | 45 次 | 5 次 | 145K–219K（高危） | ~12m，需人工纠偏 |
| **黄金 4 工具 · 研发切片 A（Neon）** | **8 次（-82%）** | **0 次** | **32.9K**（低风险） | 5m28s，`9 passed` |
| **黄金 4 工具 · 研发切片 B（Neon）** | **14 次（-69%）** | 2 次（1 轮自愈） | **53.8K**（低风险） | 6m31s，`80 passed` |
| **黄金 4 工具 · 深度调研（Carbon）** | **5 次（有效 3 次）** | **0 次** | **31.1K**（低风险） | 首次实战激活 `ctx_search` FTS5，产出 13.4KB 完整报告 |
| **黄金 4 工具 + 270s TTL 热复用双任务连跑（E2E-2 → E2E-3）** | **每单 4 次** | **0 次** | **两单合计 11.4K** | 自动过门禁、自动 FF-merge、10/10 遥测落盘 |

---

## 仓库目录结构

```text
gemigravity-mcp-harness/
├── LICENSE                         # MIT + NO CLAUDE License (MITNC-1.0)
├── README.md
├── local-runtime/                  # 已通过全量单测与实盘 E2E 验收的本机运行时底座
│   ├── lean-fs-mcp.mjs             # 精简无状态文件编辑/小文件写入 MCP (防整文件重写 + 零 structuredContent)
│   ├── harness-stdio-shim.mjs      # 5s 幂等去重 (修复 ISS-019) + tool-telemetry.jsonl 遥测垫片
│   ├── start-worker-edge.ps1       # 独立 Profile 防遮挡冷启 + 默认开启 -WatchMinimize
│   ├── stealth/                    # Win32 SetWinEventHook 假最小化保活守卫 (9 passed)
│   ├── ecosystem/                  # Google 全家桶 L0/L1/L2 路由表与 13 项体检 doctor (9 passed)
│   └── agy-powertools-mods-harness-dispatch/ # Antigravity Powertools 平级伴生调度插件
├── packages/                       # [正在由 AI Studio Build · Gemini 4 Neon 自主构建 M1–M5]
│   ├── oauth-non-rotating/         # M1: 非轮换 refresh_token OAuth 2.1 + Google 7 段 CIDR 白名单
│   ├── google-core-bridge/         # M2: Tasks 双向队列 / Gmail Nonce 审批 / Sheets 看板 / GAS 死人开关
│   ├── ultra-ecosystem-kit/        # M3: 20TB/30TB Drive / NotebookLM / Stitch / Colab / RouterEngine
│   ├── ab-benchmark/               # M4: CREU (1:20:100 & 1:25:100) 反自嗨 A/B 验收器
│   └── setup-cli/                  # M5: harness-init 开源单屏一键初始化生成器
├── apps/
│   └── control-dashboard/          # [M6] React + Vite 四池监控与 270s TTL 盈亏平衡模拟器
└── docs/                           # 完整工程蓝图、冷启动盈亏调研、实盘遥测与 ISS-001~019 排雷账本
```

---

## 快速上手（Local Runtime 现已可独立运行与单测）

### 1. 环境要求
- **Node.js `>=22`**（推荐 `v24+` 原生支持 `node:sqlite`）
- **Python `3.12+`**（推荐 `3.14`，用于 Win32 假最小化守卫与 `antigravity-web-supervisor`）
- **`ripgrep` (`rg`)**：`winget install BurntSushi.ripgrep.MSVC`

### 2. 运行本机运行时单测
```powershell
# 1. 验证 lean-fs-mcp 与 5s 去重遥测垫片
node --test local-runtime/test-lean-fs-mcp.mjs local-runtime/test-harness-stdio-shim.mjs

# 2. 验证 Google 全家桶路由与健康体检
node --test local-runtime/ecosystem/test-ecosystem.mjs

# 3. 验证 Windows 单屏假最小化保活守卫（裸 GBK 终端兼容）
py -3.14 -m pytest local-runtime/stealth/test_stealth_worker.py -q
```

### 3. 启动单屏可最小化 Worker 浏览器（Windows）
```powershell
pwsh -NoProfile -File local-runtime/start-worker-edge.ps1 -WatchMinimize
```
- 正常点击右上角最小化（`—`）即可后台无打扰运行且 **不冻结 Chromium**；
- 随时点击任务栏图标或 `Alt+Tab` 即可恢复窗口原位。

---

## 核心技术文档
- [MASTER_BUILD_BLUEPRINT.md](docs/MASTER_BUILD_BLUEPRINT.md) — 6 大核心模块完整工程蓝图与 `[M1-T1]`–`[M6-T2]` 验收清单
- [RESEARCH_COLD_START_BREAK_EVEN.md](docs/RESEARCH_COLD_START_BREAK_EVEN.md) — Gemini Web / AI Studio Build 冷启动实测与 270s TTL 三段式盈亏平衡模型
- [RESEARCH_VS_CODING_TELEMETRY.md](docs/RESEARCH_VS_CODING_TELEMETRY.md) — 黄金 4 工具「研发 vs 调研」实战遥测对比账本
- [E2E_ISSUES_AND_FIXES.md](docs/E2E_ISSUES_AND_FIXES.md) — `ISS-001` 至 `ISS-019` 全量踩坑复盘与根治记录

---

## 开源协议（License）

本项目采用 **[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)**（`SPDX-License-Identifier: LicenseRef-MITNC-1.0`）：
- 面向除 Anthropic, PBC 及其关联方/抓取与训练管线之外的所有个人与实体，提供类 MIT 宽松开源许可；
- 明确保留对 Excluded Party 的全部权利及文本与数据挖掘（TDM）退出声明。详见 [LICENSE](LICENSE)。
