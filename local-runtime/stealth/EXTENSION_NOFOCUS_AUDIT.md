# Extension No-Focus Audit Report (ISS-001)

> **审计模式**：只读扫描（未修改任何扩展源码或备份文件）
> **扫描范围**：
> - `D:\Agent-Studio\_tools\mcp-superassistant-g\`（排除 `*.map`）
> - `D:\Agent-Studio\antigravity-web-supervisor\extension\`
> **检索关键字**：`windows.update` / `focused` / `window.focus`

---

## 1. 命中清单（文件:行号）

### A. `D:\Agent-Studio\_tools\mcp-superassistant-g\`

| 文件:行号 | 命中模式 | 代码片段 | 风险分级 |
|---|---|---|---|
| `background.js:18755` | `chrome.windows.update` / `focused` | `{ active: !0 }), n.windowId != null && await chrome.windows.update(n.windowId, { focused: !0 }), fe(\`Focused tab ${r}.\`));` | **高（直接抢焦）** |
| `background.js:18823` | `chrome.windows.update` / `focused` | `{ active: !0 }), l.windowId != null && await chrome.windows.update(l.windowId, { focused: !0 });` | **高（直接抢焦）** |
| `background.js:19189` | `focused` | `focusedWinIds = new Set(wins.filter(w => w && w.focused).map(w => w.id));` | 低（仅只读状态查询） |
| `background.js:19203` | `focused` | `focused: !!t.active && focusedWinIds.has(t.windowId),` | 低（仅只读状态字段） |
| `background.js:19206` | `focused` | `rows.sort((a, b) => (Number(b.focused) - Number(a.focused)) || ...)` | 低（仅排序） |
| `background.js:19515` | `chrome.windows.update` / `focused` | `try { await chrome.windows.update(t.windowId, { focused: true }); } catch {}` | **高（ISS-001 主抢焦点，由 patch_extension.mjs 注入）** |
| `background.js:19517` | `focused` | `await postSupAck({ requestId: reqId, ok: true, tabId, focused: true });` | 中（回执字段，需语义对齐） |
| `background.js:19764` | `chrome.windows.update` / `focused` | `await chrome.windows.update(vo, { focused: !0 });` | **高（直接抢焦）** |
| `background.js:19776` | `focused` | `focused: !0` | 高（窗口创建/聚焦参数） |
| `.supervisor-backups\background.js.v0.3.0.bak:18755` | `chrome.windows.update` / `focused` | 同 `background.js:18755`（历史备份） | 备份忽略 |
| `.supervisor-backups\background.js.v0.3.0.bak:18823` | `chrome.windows.update` / `focused` | 同 `background.js:18823`（历史备份） | 备份忽略 |
| `.supervisor-backups\background.js.v0.3.0.bak:19221` | `chrome.windows.update` / `focused` | 同 `background.js:19764`（历史备份） | 备份忽略 |
| `.supervisor-backups\background.js.v0.3.0.bak:19233` | `focused` | 同 `background.js:19776`（历史备份） | 备份忽略 |

> 注：本次扫描未在 `mcp-superassistant-g` 非 map 源码中检出 `window.focus()` 调用。

### B. `D:\Agent-Studio\antigravity-web-supervisor\extension\`

| 文件:行号 | 命中模式 | 代码片段 | 风险分级 |
|---|---|---|---|
| `patch_extension.mjs:2627` | `focused` | `const focusedWinIds = new Set(wins.filter(w => w && w.focused).map(w => w.id));` | 低（仅只读查询） |
| `patch_extension.mjs:2641` | `focused` | `focused: !!t.active && focusedWinIds.has(t.windowId),` | 低（仅只读状态） |
| `patch_extension.mjs:2644` | `focused` | `rows.sort((a, b) => (Number(b.focused) - Number(a.focused)) || ...)` | 低（仅排序） |
| `patch_extension.mjs:2953` | `chrome.windows.update` / `focused` | `try { await chrome.windows.update(t.windowId, { focused: true }); } catch {}` | **高（ISS-001 根因，需优先补丁）** |
| `patch_extension.mjs:2955` | `focused` | `await postSupAck({ requestId: reqId, ok: true, tabId, focused: true });` | 中（可改为 `focused: false, activated: true`） |

---

## 2. ISS-001 最小不抢焦补丁清单（仅方案，未改动原文件）

### 补丁 1（核心根因）：`antigravity-web-supervisor/extension/patch_extension.mjs:2951-2956`

将切页逻辑改为仅在离屏窗口内部切换活跃标签页，不再调用 `chrome.windows.update(..., { focused: true })` 惊动 Windows 前台焦点：

```diff
-        const t = await chrome.tabs.update(tabId, { active: true });
-        if (t && typeof t.windowId === "number") {
-          try { await chrome.windows.update(t.windowId, { focused: true }); } catch {}
-        }
-        await postSupAck({ requestId: reqId, ok: true, tabId, focused: true });
+        await chrome.tabs.update(tabId, { active: true });
+        await postSupAck({ requestId: reqId, ok: true, tabId, focused: false, activated: true });
```

> 执行 `patch_extension.mjs` 重新打补丁后，`mcp-superassistant-g/background.js:19515-19517` 将自动同步消除该处抢焦。

### 补丁 2（上游扩展残留点，按需收敛）：`mcp-superassistant-g/background.js`

若后续需彻底封堵上游扩展自身的 `browser_focus_tab` / 弹窗聚焦路径，在构建/补丁管线中对以下 3 处做定向替换（仅保留 `chrome.tabs.update(tabId, { active: true })`，移除 `chrome.windows.update(..., { focused: !0 })`）：
1. `background.js:18755`：移除 `&& await chrome.windows.update(n.windowId, { focused: !0 })`。
2. `background.js:18823`：移除 `&& await chrome.windows.update(l.windowId, { focused: !0 })`。
3. `background.js:19764` / `19776`：若为隐身 Worker 窗口创建/激活路径，移除 `await chrome.windows.update(vo, { focused: !0 })` 并将创建参数 `focused: !0` 改为 `focused: !1`。
