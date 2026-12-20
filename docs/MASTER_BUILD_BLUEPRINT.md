Master Build Blueprint & Mega Development Checklist (For AI Studio Build · Gemini 4 Neon)1. 全家桶核查与查漏补缺总表（真源对齐基线）生态组件 / 权益当前状态本次 Build Neon 交付动作架构分层与硬红线L0 本地底座（黄金4工具 / lean-fs-mcp / harness-stdio-shim / bd_dispatcher / watch_worker / Win32 保活）已落地（84 单测全绿）禁重写底层；仅在 M4/M5/M6 对接 JSONL 契约与生成配置模板L0 SSOT；bd --no-daemon 单写者；双槽 :17881/:17882 物理隔离Remote MCP OAuth 2.1 网关 + Cloudflare Named Tunnel待编码M1 全量实现：PKCE S256、非轮换 refresh_token、7 段 CIDR 白名单、剥离 structuredContent禁匿名 DCR（返 403）；对接 Gemini 官方 Remote MCP ConnectorGoogle Tasks ([Agent-Inbox])仅路由 JSONM2 全量实现：60-90s 纯出站脚本同步器 ↔ .harness/tasks.jsonL1 0-Token；远程新任务强制进 _slots 隔离分支，禁推 mainGmail ([Agent-Report]) + Nonce 审批仅路由 JSONM2 全量实现：HTML 日报 + 密码学随机 Nonce 回执解析器L1 0-Token；强校验 from:self + SPF/DKIM pass + 专用标签；禁喂自然语言正文给 LLMGoogle Sheets 看板 + GAS 死人开关仅路由 JSONM2 全量实现：60s 防抖 batchUpdate 单向投影 + A1 15m 心跳 + deadmans-switch.gsL1 0-Token；Sheets 仅做只读镜像，云端 GAS >40m 失联发信告警Google Calendar ([Agent-Ops]) / Docs仅调研方案M2 轻量预留：长任务耗时块单向写入接口（可选开关）；Docs 仅做人工批注导出链接禁拿 Docs 当实时交接库Google Drive 20TB/30TB (rclone)仅 CLI 就绪M3 全量封装：DriveRcloneArchiver（账本/里程碑交接/日志/权重归档 + rclone check）L1 异步冷备；Colab 原生直挂零传输耗时Gemini Notebook（原 NotebookLM，nlm）仅 CLI/MCP 就绪M3 全量封装：NotebookLmOffloader 自动识别 >80KB 静态文档入库（500/600 源上限校验）L2 红线：严禁同步实时 HANDOFF.md 或进度看板Google Stitch (DESIGN.md / CLI)仅 MCP/Skill 就绪M3 全量封装：StitchDesignPipeline（DESIGN.md 结构校验与静态导出前置路由）0→1 UI 走独立免费配额；云端独立 stitch loop 标为 Waitlist 可选Google Colab (1000/2000 CU + colab CLI)仅 MCP 就绪M3 全量封装：ColabOffloadRunner（colab run --gpu 模板、CU 估算、强制销毁防漏关机）必带自动释放实例；严禁偷调已锁死的 $40/$100 GCP 赠金池四池额度防线（Antigravity / $40-$100 GCP / Web Ultra / 第三方 CLI Amp/Vercel fx/pi/opencode）规则已定，缺前端与路由守卫M3 路由引擎 + M6 控制台：硬锁 Antigravity 与 GCP 赠金；Web Ultra 60%/75% 保护；Pool C ≤15% 跳过区分 Build NEW_APP_LIMIT 与真实 RPD 耗尽Web-Jump Only（Flow 10k/25k 积分精修 / Notebook Studio 播客导图 / Gemini Canvas / Genie 3D）人工交互态M3/M6 仅做 URL 跳转卡片与状态灯严禁编写任何无头浏览器 DOM 爬虫L2 黑名单与退役工具（Jules / Project Mariner / Tabletop / Google Edge Eloquence / Google Keep / LLM 挂 MCP 轮询 / 自建 Firebase 后台）明确封禁M3 EcosystemRouterEngine 硬编码拦截并抛  GuardrailViolationError绝不允许 Build 编写任何上述黑名单适配器代码2. Build 云端沙盒边界与本机契约（防废代码铁律）2.1 云端沙盒编码边界（AI Studio Build 必守）纯跨平台栈：Node.js >=22 + TypeScript 5.7+ (strict: true) + npm workspaces (packages/*, apps/*) + Vitest 3.x + React 19 + Vite 6。零原生/系统耦合：严禁引入 better-sqlite3、node-pty、sharp、ffi-napi 等 C++ 编译包；严禁在运行期或测试中调用 Win32 API、powershell.exe 或真实外网请求。Windows 脚本（.ps1）与 GAS（.gs）仅作为纯文本模板生成与静态语法校验。100% 依赖注入可测性：所有外部 I/O 统一抽象为 HttpTransport、CliRunner、Clock、FileSystemLike 接口注入，npm test 全程离线毫秒级跑通。2.2 与本机已有组件的精确 JSON / CLI 接口契约TypeScript// 1) .harness/tasks.json (L0 唯一写真源 SSOT)
export interface HarnessTasksState {
  schemaVersion: 1;
  updatedAtUtc: string; // ISO-8601
  pools: {
    antigravity: { locked: true };
    gcpCreditsUsd: { monthlyCap: 40 | 100; remainingUsd: number; locked: true };
    buildPoolA: { rpdRemainingPct: number; newAppLimitHit: boolean };
    webUltraPoolB: { remaining5hPct: number; remainingWeeklyPct: number; soloProtect5h: 60; soloProtectWeekly: 75 };
    cliPoolC: { remainingMonthlyPct: number; minGatePct: 15; agents: ('pi' | 'opencode' | 'amp' | 'vercel-fx')[] };
  };
  tasks: Array<{
    id: string;                 // bd task id, e.g. "bd-104"
    externalGoogleTaskId?: string;
    title: string;
    source: 'local' | 'google-tasks';
    slotId: 'dhs-slot-1' | 'dhs-slot-2' | null;
    worktreeBranch: string;     // 远程任务强制 "sandbox/<id>"，严禁 "main" | "master"
    status: 'ready' | 'running' | 'gate_pending_nonce' | 'done' | 'failed';
    riskLevel: 'low' | 'medium' | 'high';
    selfGatePassed?: boolean;
    errorSummary?: string;
    updatedAtUtc: string;
  }>;
}

// 2) tool-telemetry.jsonl (由本机 harness-stdio-shim.mjs 产出，5s 幂等去重)
export interface ToolTelemetryRecord {
  ts: string;                   // ISO-8601
  sessionId: string;
  tabId: string;
  toolName: 'ctx_execute' | 'ctx_search' | 'read_outline' | 'edit_file' | string; // 黄金4工具优先
  workloadType: 'rd' | 'research'; // 研发 vs 调研分桶
  durationMs: number;
  deduplicated: boolean;        // 5s 窗口命中去重垫片
  ok: boolean;
  errorPreview?: string;        // 截断至 <=160 字符
}

// 3) token-ledger.jsonl (由 bd_dispatcher.py / watch_worker.py 记录)
export interface TokenLedgerRecord {
  ts: string;                   // 用于判定 2027-01-12 倍率切换点
  experimentGroup: 'A_baseline' | 'B_harness';
  taskId: string;
  poolId: 'ai-studio-build' | 'gemini-web-ultra' | 'third-party-cli';
  model: 'gemini-4-carbon' | 'gemini-4-neon' | 'gemini-4-helium';
  routeAction: 'REUSE_HOT' | 'ROTATE' | 'HELIUM_DOWNGRADE' | 'QUOTA_BRAKE_100';
  idleSecBeforeTurn: number;    // 对比 270s TTL
  cachedInputTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  usagePctDelta?: number;       // /usage 实扣百分比增量
}

本机 CLI 调用约定（仅由 M3/M5 生成参数数组或模板，不直接执行宿主机二进制）：
- `bd --no-daemon create --title <t> --json`（单写者队列入队）
- `py -3.14 bd_dispatcher.py --repo <path> --ttl-sec 270 [--dry-run]`
- `node harness-stdio-shim.mjs --dedup-window-ms 5000 --telemetry <path> -- node lean-fs-mcp.mjs --root <slotDir>`

## 3. 六大核心模块目录树、文件清单、接口签名与验收 Checklist

### 3.1 Monorepo 顶层骨架
```text
harness-google-workbench/
├── package.json                 # workspaces: ["packages/*", "apps/*"], scripts: build, test, typecheck
├── tsconfig.base.json           # target: ES2023, moduleResolution: Bundler, strict: true
├── vitest.config.ts             # 全局单测汇总配置
├── packages/
│   ├── oauth-non-rotating/      # M1: OAuth 2.1 AS + CIDR 白名单 + MCP 净荷代理
│   ├── google-core-bridge/      # M2: Tasks / Gmail+Nonce / Sheets / GAS 0-Token 胶水
│   ├── ultra-ecosystem-kit/     # M3: Drive / NotebookLM / Stitch / Colab / RouterEngine
│   ├── ab-benchmark/            # M4: CREU (1:20:100 & 1:25:100) 反自嗨 A/B 验收器
│   └── setup-cli/               # M5: harness-init 双槽 + 黄金4工具 + Tunnel 生成器
└── apps/
    └── control-dashboard/       # M6: React + Vite 四池监控 & 270s TTL 盈亏模拟器
```

### M1 · `packages/oauth-non-rotating`
- `src/cidr.ts`（纯位运算 IPv4 CIDR 匹配器 + 默认 Google 7 段出站 CIDR 表，支持环境变量覆盖）
- `src/pkce.ts`（RFC 7636 S256 `BASE64URL(SHA256(verifier)) === challenge` 校验，禁 plain）
- `src/token-store.ts`（内存/JSON 可持久化授权码单次销毁 + 非轮换恒定 `refresh_token` 签发 `access_token`）
- `src/mcp-proxy.ts`（转发 Streamable HTTP MCP 响应并递归剥离 `edit_file` 返回的 `structuredContent` 字段）
- `src/server.ts`（Node 原生 http 路由：`GET /.well-known/oauth-authorization-server`、`GET /authorize`、`POST /token`、`POST /register` 恒返 403、`ALL /mcp` Bearer + CIDR 双重守卫）
- `test/oauth.test.ts`

```ts
export interface OAuthServerConfig {
  issuerUrl: string;              // Cloudflare Named Tunnel HTTPS URL
  staticClientId: string;
  staticClientSecret: string;     // timingSafeEqual 常量时间比对
  staticRefreshToken?: string;    // 支持预置永不轮换长效 refresh_token
  allowedCidrs?: readonly string[]; // 默认内置 7 段 Google 出站 IPv4 CIDR
  trustCloudflareHeader?: boolean;  // 读取 cf-connecting-ip
  upstreamMcpHandler: (jsonRpcReq: unknown) => Promise<unknown>;
}
export function createOAuthMcpServer(cfg: OAuthServerConfig): import('node:http').Server;
export function stripStructuredContent<T>(mcpPayload: T): T;
```
验收测试 Checklist：
- [ ] `[M1-T1]` `/.well-known/oauth-authorization-server` 返回含 `code_challenge_methods_supported: ["S256"]` 且无 `registration_endpoint`（或 `POST /register` 严格返回 `403 dcr_disabled`）。
- [ ] `[M1-T2]` 连续 3 次用同一 `refresh_token` 调 `POST /token`，每次均返回新 `access_token` 且原 `refresh_token` 保持有效不轮换；已用过的 `authorization_code` 重放返 `400 invalid_grant`。
- [ ] `[M1-T3]` 非白名单 IP 访问 `/mcp` 或 `/token` 返 `403`；7 段白名单内 IP 放行；`stripStructuredContent` 精确移除 `result.structuredContent` 且保留 `result.content`。

### M2 · `packages/google-core-bridge`
- `src/http-transport.ts`（`HttpTransport` 接口 + `MockHttpTransport` + `FetchHttpTransport`）
- `src/tasks-sync.ts`（`TasksInboxSync`：`[Agent-Inbox]` ↔ `.harness/tasks.json` 双向状态闭环）
- `src/gmail-nonce-gate.ts`（`GmailReportSender` + `NonceApprovalGate`）
- `src/sheets-projector.ts`（`SheetsBoardProjector`：60s 防抖 + Overview/Tasks/Failures + 15m A1 心跳）
- `assets/deadmans-switch.gs` & `src/gas-validator.ts`（Apps Script 源码与超时阈值校验器）
- `test/core-bridge.test.ts`

```ts
export interface BridgeOptions { http: HttpTransport; dryRun?: boolean; now?: () => number; }

export class TasksInboxSync {
  constructor(opts: BridgeOptions & { tasklistId: string });
  syncOnce(localState: HarnessTasksState): Promise<{
    nextState: HarnessTasksState; enqueuedTaskIds: string[]; dryRunOps: string[];
  }>;
}

export class NonceApprovalGate {
  constructor(opts: BridgeOptions & { ownerEmail: string; ttlMs?: number });
  issueChallenge(taskId: string): { nonceId: string; approveToken: string; dropToken: string; expiresAtMs: number };
  pollAndVerifyReplies(): Promise<Array<{ taskId: string; decision: 'APPROVE' | 'DROP'; messageId: string }>>;
}

export class SheetsBoardProjector {
  constructor(opts: BridgeOptions & { spreadsheetId: string; debounceMs?: number; heartbeatIntervalMs?: number });
  scheduleProjection(state: HarnessTasksState): void;
  flushNow(state: HarnessTasksState): Promise<{ updatedRanges: string[]; heartbeatWritten: boolean }>;
}
```
验收测试 Checklist：
- [ ] `[M2-T1]` `TasksInboxSync` 拉取未完成 Task 后强制分配 `worktreeBranch: "sandbox/<id>"`（任何试图注入 `main` 分支的备注参数均被覆写隔离），并在云端备注回写本地 ID、标记 `completed`；`dryRun: true` 时零写请求发出。
- [ ] `[M2-T2]` `NonceApprovalGate` 严格拦截三类攻击：① `from !== ownerEmail`、② `Authentication-Results` 缺 `spf=pass` 或 `dkim=pass`、③ 过期或二次重放的 `APPROVE-XXXX` 短码；绝不解析自然语言段落。
- [ ] `[M2-T3]` `SheetsBoardProjector` 在 60s 内连续触发 5 次状态变更仅合并为 1 次 `values:batchUpdate`；每满 15m 在 `Overview!A1` 写入 UTC ISO 时间戳。
- [ ] `[M2-T4]` `deadmans-switch.gs` 脚本在 `vm.Script` 沙盒通过语法与模拟执行测试：A1 距当前 >40 分钟触发 `MailApp.sendEmail` 告警，≤40 分钟静默。

### M3 · `packages/ultra-ecosystem-kit`
- `src/cli-runner.ts`（`CliRunner` 接口：`exec(bin, args, opts) => Promise<{ code, stdout, stderr }>`）
- `src/drive-archiver.ts`（`DriveRcloneArchiver`）
- `src/notebook-offloader.ts`（`NotebookLmOffloader`）
- `src/stitch-pipeline.ts`（`StitchDesignPipeline`）
- `src/colab-runner.ts`（`ColabOffloadRunner`）
- `src/router-engine.ts`（`EcosystemRouterEngine` + 内置 `ecosystem-router.json` 强类型 Schema）
- `test/ultra-kit.test.ts`

关键接口签名：TypeScriptexport class DriveRcloneArchiver {
  constructor(private cli: CliRunner, private remoteRoot: string, private tierTb: 20 | 30 = 20);
  archiveArtifacts(paths: string[], dryRun?: boolean): Promise<{ synced: number; verified: boolean; cmdLog: string[][] }>;
}
export class NotebookLmOffloader {
  constructor(private cli: CliRunner, private tier: 'ultra5x' | 'ultra20x' = 'ultra5x');
  scanAndOffload(files: Array<{ path: string; sizeBytes: number; wordCount: number }>, currentSourceCount: number): Promise<{
    offloaded: string[]; skippedLiveFiles: string[]; rejectedOverCap: string[];
  }>;
}
export class StitchDesignPipeline {
  validateDesignMd(markdownContent: string): { valid: boolean; missingSections: string[] };
  buildExportCommand(route: 'design-md' | 'static-html', targetUrlOrPrompt: string): string[];
}
export class ColabOffloadRunner {
  constructor(private cli: CliRunner, private monthlyCuCap: 1000 | 2000 = 1000);
  runEphemeralJob(job: { scriptPath: string; gpu: 'T4' | 'L4' | 'A100'; estHours: number; usedCu: number }): Promise<{
    estCuBurn: number; command: string[]; autoTeardownVerified: boolean;
  }>;
}
export class EcosystemRouterEngine {
  resolveRoute(scenario: string, poolSnapshot: HarnessTasksState['pools']): {
    selectedTarget: string; tier: 'L0' | 'L1'; warnings: string[];
  };
  assertNotBlacklisted(toolOrPattern: string): void; // 命中 Jules/Mariner/Tabletop/Eloquence/Keep 立即抛错
  doctor(installedBins: string[]): { healthy: boolean; checks: Array<{ id: string; ok: boolean; detail: string }> };
}
验收测试 Checklist：[ ] [M3-T1] DriveRcloneArchiver 先调 rclone copy/sync 再调 rclone check 双向校验返回码。[ ] [M3-T2] NotebookLmOffloader 仅卸载 >81,920 Bytes (80KB) 且 <=500,000 词的静态文档；遇到 HANDOFF.md 或 .harness/tasks.json 强制归入 skippedLiveFiles；超过 500（5x）/ 600（20x）源上限拒绝入库。[ ] [M3-T3] StitchDesignPipeline 校验 DESIGN.md 必含色彩/排版 Token、布局骨架与组件约束三段结构。[ ] [M3-T4] ColabOffloadRunner 校验脚本/命令具备自动销毁保障（colab run 或 runtime.unassign()），按费率（T4 1.2 / L4 1.5 / A100 6.5 CU/h 参考值）阻断超额任务。[ ] [M3-T5] EcosystemRouterEngine 对 Jules、Project Mariner、Tabletop、Google Edge Eloquence、Google Keep 抛 GuardrailViolationError；当 cliPoolC.remainingMonthlyPct <= 15 自动跳过 Pool C，当 antigravity 或 gcpCreditsUsd 被请求自动派活时硬拒绝。M4 · packages/ab-benchmark精确文件清单：src/creu.ts（CREU 倍率计算器：2027-01-12T00:00:00Z 前 1:20:100，及该时间点起 1:25:100）src/evaluator.ts（聚合 token-ledger.jsonl + tool-telemetry.jsonl + /usage 快照）src/reporter.ts（输出结构化 JSON + Markdown 验收表）test/ab-benchmark.test.ts关键接口签名：TypeScript// CREU = cachedInputTokens * 1 + uncachedInputTokens * (isPost20270112 ? 25 : 20) + outputTokens * 100
export function computeCreu(rec: Pick<TokenLedgerRecord, 'ts' | 'cachedInputTokens' | 'uncachedInputTokens' | 'outputTokens'>): number;
export function evaluateAbBenchmark(ledgers: TokenLedgerRecord[], telemetry: ToolTelemetryRecord[]): {
  groupA: GroupMetrics; groupB: GroupMetrics;
  creuReductionPct: number;
  dedupStats: { rdDedupRate: number; researchDedupRate: number; topErrors: string[] };
  markdownReport: string;
};
验收测试 Checklist：[ ] [M4-T1] 2026-12-20T10:00:00Z 记录按 1:20:100 计分；2027-01-12T00:00:00Z 记录精准切换为 1:25:100 计分。[ ] [M4-T2] 正确拆分 rd（研发）与 research（调研）两桶的 deduplicated 命中率、汇总非空 errorPreview Top-N 与 /usage 单位任务耗额比，生成完整 Markdown 对比表。M5 · packages/setup-cli (harness-init)精确文件清单：src/generators.ts（生成双槽配置、黄金 4 工具 + 去重垫片 gateway-slot1.json / gateway-slot2.json、start-worker-edge.ps1、cloudflared-tunnel.yml、QUICKSTART.md）src/cli.ts（支持 --target-dir、--tunnel-hostname、--dry-run）test/setup-cli.test.ts关键生成契约：gateway-slot1.json（端口 17881）与 gateway-slot2.json（端口 17882）：外层包 harness-stdio-shim.mjs --dedup-window-ms 5000，内层挂黄金 4 工具（lean-fs-mcp.mjs + 检索执行集），根目录严格锁死各自 _slots/dhs-slot-{1,2}。start-worker-edge.ps1：内含 -WatchMinimize 开关、--disable-background-timer-throttling、--disable-renderer-backgrounding 及 127.0.0.1:7897 可选代理参数模板。验收测试 Checklist：[ ] [M5-T1] 在临时虚拟目录运行 generateWorkspaceInit() 一次性产出全部 5 类配置文件，JSON/YAML 键值与双槽端口（17881/17882）、-WatchMinimize 参数 100% 校验通过。M6 · apps/control-dashboard精确文件清单：src/domain/ttl-simulator.ts（「三段式 + 270s TTL」热复用盈亏平衡纯函数模型）src/domain/health-catalog.ts（Google 全家桶 13 项组件元数据与状态灯判定）src/components/PoolWatermarksPanel.tsx（四池水位条 + LOCKED 硬锁红标 + ≤15% 熔断徽章）src/components/HotReuseSimulator.tsx（纯 SVG 实时曲线 + Carbon / Neon / Helium / Web Ultra 预设切换 + 滑块调参）src/components/AbTelemetryView.tsx（A/B CREU 柱状对比 + 研发 vs 调研 5s 去重率面板，支持粘贴/导入本地 JSONL）src/components/GoogleEcosystem13Grid.tsx（13 项健康灯 + Web-Jump 快捷入口 + 一键导出 harness-bundle.json）src/App.tsx、test/dashboard.test.ts模拟器核心签名与 13 项固定清单：TypeScriptexport interface SimulatorInput {
  modelPreset: 'carbon' | 'neon' | 'helium' | 'web-ultra';
  tier1StaticPrefixTokens: number;   // 位置 1/2 冻结系统与仓库骨架前缀
  tier2RollingHistoryTokens: number; // 累积历史轮次膨胀体积
  tier3CurrentDeltaTokens: number;   // 本轮增量指令
  expectedOutputTokens: number;
  idleSeconds: number;               // >270s 触发隐式缓存失效冷启动重算
  pricingEra: 'pre_2027_01_12' | 'post_2027_01_12';
}
export function simulateTurnEconomics(input: SimulatorInput): {
  reuseHotCreu: number;
  rotateFreshCreu: number;
  ttlExpired: boolean;
  breakEvenHistoryTokens: number;
  recommendation: 'REUSE_HOT' | 'ROTATE';
};
13 项组件健康灯固定枚举：1.Antigravity(LOCKED)、2.GCP-$40/$100(LOCKED)、3.Build-PoolA、4.WebUltra-PoolB(60/75%)、5.CLI-PoolC(>15%)、6.Tasks-Inbox、7.Gmail-NonceGate、8.Sheets-ReadonlyBoard、9.GAS-DeadManSwitch、10.Drive-20/30TB-Rclone、11.GeminiNotebook-Offloader、12.Stitch-DesignMD、13.Colab-EphemeralGPU。验收测试 Checklist：[ ] [M6-T1] 当 idleSeconds <= 270 且累积历史未越过盈亏平衡点时推荐 REUSE_HOT；当 idleSeconds > 270（缓存失温）或 tier2RollingHistoryTokens > breakEvenHistoryTokens 时精准翻转为 ROTATE。[ ] [M6-T2] vite build 零报错产出静态 dist/；四池硬锁红标、13 项健康灯渲染与一键 JSON 配置导出单测全绿。4. 喂给 AI Studio Build (Gemini 4 Neon) 的一次性自主长闭环执行指令模板直接将本规格书全文连同以下指令粘贴进 AI Studio Build（选 Gemini 4 Neon · Max Autonomous Mode）：Markdown【最高执行指令 — Autonomous Full-Stack Monorepo Build】
请严格按照上方《Master Build Blueprint & Mega Development Checklist》，在当前工作区从零构建完整 Monorepo（M1 ~ M6 共 6 个子包/应用），并在单次自主长闭环内跑通全部编译、单测与前端生产构建。

### 分阶段自主执行路径（禁止中途停顿询问，按阶段自检推进）：
- **Phase 1（底座与契约层）**：初始化顶层 `package.json` (npm workspaces)、`tsconfig.base.json`、`vitest.config.ts`；优先落地共享真源类型（`.harness/tasks.json`、`tool-telemetry.jsonl`、`token-ledger.jsonl`）以及 **M4 (`ab-benchmark`)** 与 **M1 (`oauth-non-rotating`)**，立刻跑通第一批 Vitest 单测。
- **Phase 2（Google L1 0-Token 桥接与 Ultra 套件）**：实现 **M2 (`google-core-bridge`)**（含 `deadmans-switch.gs` 与 Nonce/DKIM/SPF 门禁）与 **M3 (`ultra-ecosystem-kit`)**（含内嵌 `ecosystem-router.json` 与 L2 黑名单拦截），全部使用可注入 Mock Transport / Mock CLI Runner 完成 100% 离线单测覆盖。
- **Phase 3（初始化 CLI 与单屏控制台）**：实现 **M5 (`setup-cli`)** 全部 5 类模板生成器，以及 **M6 (`apps/control-dashboard`)**（四池红线面板、270s TTL 三段式交互 SVG 模拟器、A/B 去重遥测视图、13 项健康灯与 JSON 导出）。
- **Phase 4（全仓四重门禁终验）**：依次执行并修复至 0 错误：
  1. `npm run typecheck`（全仓 `tsc --noEmit` 0 error）
  2. `npm test`（`vitest run` 覆盖 `[M1-T1]` 至 `[M6-T2]` 全部用例且 100% PASS）
  3. `npm run build`（含 `apps/control-dashboard` 的 `vite build` 静态产物生成成功）
  4. 全局扫描确认代码中无 `TODO`、`FIXME`、`it.skip`、硬编码黑名单工具（Jules/Mariner/Tabletop/Eloquence/Keep）或原生 C++ 依赖。
