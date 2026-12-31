
/* === ATP Native Injection Bridge (127.0.0.1:17755) === */
(function __initAtpBridge() {
  const ATP_BASE = __ATP_BRIDGE_URL_JSON__;
  const AI_HOST_RE = /(?:^|\.)(?:aistudio\.google\.com|gemini\.google\.com)$/i;
  globalThis.__mcpIsLegacy3006Tab = (tab) => {
    if (!tab || !tab.id) return false;
    const u = String(tab.url || "");
    if (!u) return true;
    if (/(?:^|\/\/|\.)gemini\.google\.com(?:\/|:|$)/i.test(u)) return false;
    return /(?:^|\/\/|\.)aistudio\.google\.com(?:\/|:|$)/i.test(u);
  };
  let sseRunning = false;
  let tabSyncTimer = null;

  function siteFromUrl(u) {
    try {
      const h = new URL(u).hostname.toLowerCase();
      if (h === "gemini.google.com" || h.endsWith(".gemini.google.com")) return "Gemini";
      if (h === "aistudio.google.com" || h.endsWith(".aistudio.google.com")) return "AI Studio";
      return h;
    } catch { return ""; }
  }

  async function collectAiTabs() {
    const [tabs, wins] = await Promise.all([
      chrome.tabs.query({}),
      chrome.windows.getAll({}).catch(() => []),
    ]);
    const focusedWinIds = new Set(wins.filter(w => w && w.focused).map(w => w.id));
    const rows = [];
    for (const t of tabs) {
      if (!t || typeof t.id !== "number" || !t.url) continue;
      let host = "";
      try { host = new URL(t.url).hostname; } catch { continue; }
      if (!AI_HOST_RE.test(host)) continue;
      rows.push({
        tabId: t.id,
        windowId: t.windowId ?? 0,
        title: (t.title || host).trim(),
        url: t.url,
        site: siteFromUrl(t.url),
        active: !!t.active,
        focused: !!t.active && focusedWinIds.has(t.windowId),
      });
    }
    rows.sort((a, b) => (Number(b.focused) - Number(a.focused)) || (Number(b.active) - Number(a.active)) || a.title.localeCompare(b.title));
    return rows;
  }

  async function syncTabsNow() {
    try {
      const tabs = await collectAiTabs();
      await fetch(ATP_BASE + "/atp/tabs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tabs }),
      });
    } catch {}
  }

  function scheduleTabSync() {
    if (tabSyncTimer) clearTimeout(tabSyncTimer);
    tabSyncTimer = setTimeout(() => { tabSyncTimer = null; syncTabsNow(); }, 250);
  }

  async function postAck(obj) {
    try {
      await fetch(ATP_BASE + "/atp/ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(obj),
      });
    } catch {}
  }

  async function handleInjectEvent(payload) {
    const reqId = String(payload && payload.requestId || "");
    try {
      const tabs = await collectAiTabs();
      if (tabs.length === 0) {
        await postAck({ requestId: reqId, ok: false, error: "no_ai_tabs_open" });
        return;
      }
      let target = null;
      if (typeof payload.tabId === "number") {
        target = tabs.find(t => t.tabId === payload.tabId) || null;
      }
      if (!target && payload.targetTitle) {
        const needle = String(payload.targetTitle).toLowerCase();
        target = tabs.find(t => t.title.toLowerCase().includes(needle) || needle.includes(t.title.toLowerCase())) || null;
      }
      if (!target) target = tabs[0];
      const resp = await chrome.tabs.sendMessage(target.tabId, {
        type: "atp:inject",
        expectResponse: true,
        payload,
      });
      await postAck({
        requestId: reqId,
        ok: !!(resp && resp.ok),
        tabId: target.tabId,
        tabTitle: target.title,
        site: (resp && resp.site) || target.site,
        inserted: !!(resp && resp.inserted),
        attachedCount: (resp && resp.attachedCount) || 0,
        submitted: !!(resp && resp.submitted),
        error: resp && resp.error ? String(resp.error) : undefined,
      });
    } catch (err) {
      await postAck({
        requestId: reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function postSupAck(obj) {
    try {
      await fetch(ATP_BASE + "/supervisor/ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(obj),
      });
    } catch {}
  }

  function sendTabMsgTimeout(tabId, msg, timeoutMs = 2000) {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) { done = true; resolve({ ok: false, error: "tab_timeout" }); }
      }, timeoutMs);
      chrome.tabs.sendMessage(tabId, msg).then((resp) => {
        if (!done) { done = true; clearTimeout(timer); resolve(resp || { ok: false, error: "empty_response" }); }
      }).catch((err) => {
        if (!done) { done = true; clearTimeout(timer); resolve({ ok: false, error: err instanceof Error ? err.message : String(err) }); }
      });
    });
  }

  async function waitTabComplete(tabId, maxMs = 12000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      try {
        const t = await chrome.tabs.get(tabId);
        if (t && t.status === "complete") return t;
      } catch {
        return null;
      }
      await new Promise(r => setTimeout(r, 300));
    }
    try { return await chrome.tabs.get(tabId); } catch { return null; }
  }

  function isSupervisorTargetTab(t) {
    return !!(t && (t.site === "Gemini" || t.site === "AI Studio"));
  }

  function normalizeSupBuildUrl(rawUrl) {
    const u = String(rawUrl || "").trim();
    if (!u) return u;
    try {
      const parsed = new URL(u);
      if (parsed.hostname.toLowerCase() === "aistudio.google.com" && /^\/(?:app\/)?apps\/[^/?#]+/i.test(parsed.pathname)) {
        parsed.searchParams.delete("showPreview");
        parsed.searchParams.set("showAssistant", "true");
        parsed.searchParams.set("showCode", "true");
        return parsed.toString();
      }
    } catch {}
    return u;
  }

  function isProtectedSupAppletUrl(rawUrl) {
    return /(?:c076e051|96f9ea4b)/i.test(String(rawUrl || ""));
  }

  async function handleSupervisorCmd(cmd) {
    const reqId = String(cmd && cmd.requestId || "");
    const rawAction = String(cmd && cmd.action || "");
    const action = rawAction === "focus" ? "focus_worker" : rawAction;
    const payload = (cmd && cmd.payload && typeof cmd.payload === "object") ? cmd.payload : {};
    try {
      if (action === "list_workers") {
        const allTabs = await collectAiTabs();
        const targets = allTabs.filter(isSupervisorTargetTab);
        const workers = await Promise.all(targets.map(async (t) => {
          const snap = await sendTabMsgTimeout(t.tabId, {
            type: "supervisor:cmd",
            expectResponse: true,
            action: "inspect",
            payload: { summaryOnly: true },
          }, 4000);
          if (snap && snap.ok) {
            return { ...t, responsive: true, ...snap, site: t.site };
          }
          return {
            ...t,
            responsive: false,
            state: "offline_or_crashed",
            error: (snap && snap.error) || "unresponsive",
          };
        }));
        await postSupAck({ requestId: reqId, ok: true, workers, totalAiTabs: allTabs.length });
        return;
      }

      if (action === "open_worker") {
        const ch = String(payload.channel || "").toLowerCase();
        const rawTargetUrl = String(payload.url || "").trim() || (
          ch === "aistudio_build" ? "https://aistudio.google.com/apps" :
          ch === "gemini" ? "https://gemini.google.com/app" :
          "https://aistudio.google.com/apps"
        );
        if (isProtectedSupAppletUrl(rawTargetUrl)) {
          await postSupAck({ requestId: reqId, ok: false, error: "protected_applet_url_blocked" });
          return;
        }
        const url = normalizeSupBuildUrl(rawTargetUrl);
        if (!/^https:\/\/(?:gemini\.google\.com|aistudio\.google\.com)(?:\/|$)/i.test(url)) {
          await postSupAck({ requestId: reqId, ok: false, error: "disallowed_worker_url" });
          return;
        }
        const bg = payload.background !== false;
        let targetWindowId = (typeof payload.windowId === "number" && Number.isFinite(payload.windowId) && payload.windowId > 0) ? payload.windowId : undefined;
        if (targetWindowId === undefined) {
          const existing = (await collectAiTabs()).filter(isSupervisorTargetTab);
          const wantSite = ch === "gemini" ? "Gemini" : "AI Studio";
          const match = existing.find(t => t.site === wantSite && t.active) || existing.find(t => t.site === wantSite);
          if (match && typeof match.windowId === "number") targetWindowId = match.windowId;
        }
        const createOpts = { url, active: !bg };
        if (typeof targetWindowId === "number") createOpts.windowId = targetWindowId;
        const created = await chrome.tabs.create(createOpts);
        const loaded = created && typeof created.id === "number" ? await waitTabComplete(created.id, 12000) : created;
        scheduleTabSync();
        await postSupAck({
          requestId: reqId,
          ok: !!(created && typeof created.id === "number"),
          tabId: created ? created.id : null,
          url: (loaded && loaded.url) || url,
          title: (loaded && loaded.title) || "",
          status: (loaded && loaded.status) || "loading",
        });
        return;
      }

      if (action === "reload_worker" || action === "close_worker" || action === "focus_worker" || action === "new_session" || action === "new_app") {
        const tabId = Number(cmd.tabId);
        if (!Number.isFinite(tabId) || tabId <= 0) {
          await postSupAck({ requestId: reqId, ok: false, error: "invalid_tab_id" });
          return;
        }
        const allowedTabs = (await collectAiTabs()).filter(isSupervisorTargetTab);
        const tabInfo = allowedTabs.find(t => t.tabId === tabId);
        if (!tabInfo) {
          await postSupAck({ requestId: reqId, ok: false, error: "tab_not_allowed_ai_worker", tabId });
          return;
        }
        if ((action === "close_worker" || action === "new_session" || action === "reload_worker") && isProtectedSupAppletUrl(tabInfo.url)) {
          await postSupAck({ requestId: reqId, ok: false, error: "protected_applet_tab_blocked", tabId });
          return;
        }
        if (action === "new_session") {
          const isBuildApp = /^AI\s*Studio$/i.test(String(tabInfo.site || "")) && /\/(?:app\/)?apps\/[^/?#]+/i.test(String(tabInfo.url || ""));
          if (isBuildApp && !payload.forceNewApp && !payload.url) {
            const resp = await sendTabMsgTimeout(tabId, {
              type: "supervisor:cmd",
              expectResponse: true,
              action: "intervene",
              payload: { interveneAction: "new_chat" },
            }, 14000);
            if (resp && resp.ok) {
              scheduleTabSync();
              await postSupAck({
                requestId: reqId,
                ok: true,
                tabId,
                inPlaceReset: true,
                ...resp,
              });
              return;
            }
            await postSupAck({
              requestId: reqId,
              ok: false,
              tabId,
              error: (resp && resp.error) || "in_app_new_chat_failed",
              hint: "In-app '+' New chat failed; do NOT silently create a new applet. Inspect the tab or call action='new_app' ONLY when starting a brand-new project.",
              detail: resp || null,
            });
            return;
          }
          const rawNextUrl = String(payload.url || "").trim() || (
            tabInfo.site === "Gemini" ? "https://gemini.google.com/app" : "https://aistudio.google.com/apps"
          );
          if (isProtectedSupAppletUrl(rawNextUrl)) {
            await postSupAck({ requestId: reqId, ok: false, error: "protected_applet_url_blocked", tabId });
            return;
          }
          const nextUrl = normalizeSupBuildUrl(rawNextUrl);
          if (!/^https:\/\/(?:gemini\.google\.com|aistudio\.google\.com)(?:\/|$)/i.test(nextUrl)) {
            await postSupAck({ requestId: reqId, ok: false, error: "disallowed_worker_url" });
            return;
          }
          const prevUrl = String(tabInfo.url || "");
          await chrome.tabs.update(tabId, { url: nextUrl });
          const loaded = await waitTabComplete(tabId, 12000);
          let verifiedReset = true;
          let finalUrl = (loaded && loaded.url) || nextUrl;
          let finalTurns = 0;
          if (tabInfo.site === "Gemini") {
            await new Promise((r) => setTimeout(r, 650));
            const chk = await sendTabMsgTimeout(tabId, {
              type: "supervisor:cmd",
              expectResponse: true,
              action: "inspect",
              payload: { summaryOnly: true },
            }, 4000).catch(() => null);
            if (chk && chk.ok) {
              finalUrl = String(chk.url || finalUrl);
              finalTurns = Number(chk.turnCount || 0);
              const bouncedOld = prevUrl && /\/app\/[^/?#]+/i.test(prevUrl) && finalUrl === prevUrl;
              if (bouncedOld || finalTurns > 0) {
                verifiedReset = false;
              }
            }
          }
          scheduleTabSync();
          await postSupAck({
            requestId: reqId,
            ok: true,
            tabId,
            url: finalUrl,
            title: (loaded && loaded.title) || "",
            status: (loaded && loaded.status) || "loading",
            inPlaceReset: verifiedReset,
            verifiedReset,
            turnCountAfter: finalTurns,
          });
          return;
        }
        if (action === "new_app") {
          const rawNextUrl = String(payload.url || "").trim() || (
            tabInfo.site === "Gemini" ? "https://gemini.google.com/app" : "https://aistudio.google.com/apps"
          );
          if (isProtectedSupAppletUrl(rawNextUrl)) {
            await postSupAck({ requestId: reqId, ok: false, error: "protected_applet_url_blocked", tabId });
            return;
          }
          const nextUrl = normalizeSupBuildUrl(rawNextUrl);
          if (!/^https:\/\/(?:gemini\.google\.com|aistudio\.google\.com)(?:\/|$)/i.test(nextUrl)) {
            await postSupAck({ requestId: reqId, ok: false, error: "disallowed_worker_url" });
            return;
          }
          await chrome.tabs.update(tabId, { url: nextUrl });
          const loaded = await waitTabComplete(tabId, 12000);
          scheduleTabSync();
          await postSupAck({
            requestId: reqId,
            ok: true,
            tabId,
            mode: "new_app_landing",
            url: (loaded && loaded.url) || nextUrl,
            title: (loaded && loaded.title) || "",
            status: (loaded && loaded.status) || "loading",
            inPlaceReset: true,
          });
          return;
        }
        if (action === "reload_worker") {
          await chrome.tabs.reload(tabId);
          const loaded = await waitTabComplete(tabId, 12000);
          scheduleTabSync();
          await postSupAck({
            requestId: reqId,
            ok: true,
            tabId,
            url: (loaded && loaded.url) || "",
            title: (loaded && loaded.title) || "",
            status: (loaded && loaded.status) || "reloading",
          });
          return;
        }
        if (action === "close_worker") {
          await chrome.tabs.remove(tabId);
          scheduleTabSync();
          await postSupAck({ requestId: reqId, ok: true, tabId, closed: true });
          return;
        }
        const t = await chrome.tabs.update(tabId, { active: true });
        if (t && typeof t.windowId === "number") {
          try { await chrome.windows.update(t.windowId, { focused: true }); } catch {}
        }
        await postSupAck({ requestId: reqId, ok: true, tabId, focused: true });
        return;
      }

      if (action === "reload_extension") {
        await postSupAck({ requestId: reqId, ok: true, reloading: true });
        setTimeout(() => { try { chrome.runtime.reload(); } catch {} }, 150);
        return;
      }

      if (action === "inspect" || action === "dispatch" || action === "intervene" || action === "custom_instructions" || action === "extract_media" || action === "read_full_reply") {
        const tabId = Number(cmd.tabId);
        if (!Number.isFinite(tabId) || tabId <= 0) {
          await postSupAck({ requestId: reqId, ok: false, error: "invalid_tab_id" });
          return;
        }
        const allowedTabs = (await collectAiTabs()).filter(isSupervisorTargetTab);
        if (!allowedTabs.some(t => t.tabId === tabId)) {
          await postSupAck({ requestId: reqId, ok: false, error: "tab_not_allowed_ai_worker", tabId });
          return;
        }
        const interveneAct = (action === "intervene" && payload && payload.interveneAction) ? String(payload.interveneAction) : "";
        if (action === "dispatch" || interveneAct === "rescue" || interveneAct === "select_model" || interveneAct === "select_gemini_mode" || interveneAct === "new_chat") {
          try {
            const liveTab = await chrome.tabs.get(tabId);
            if (liveTab && !liveTab.active) {
              await chrome.tabs.update(tabId, { active: true });
            }
          } catch {}
        }
        const timeoutMs = action === "extract_media" ? 42000 : (action === "dispatch" ? 34000 : (action === "intervene" ? ((interveneAct === "select_model" || interveneAct === "download_zip" || interveneAct === "rescue") ? 40000 : 22000) : 14000));
        let resp = await sendTabMsgTimeout(tabId, {
          type: "supervisor:cmd",
          expectResponse: true,
          action,
          payload,
        }, timeoutMs);
        if (resp && !resp.ok && resp.error === "tab_timeout") {
          let tabDiagnostics = { tabId };
          try {
            const tInfo = await chrome.tabs.get(tabId);
            const wInfo = tInfo && tInfo.windowId ? await chrome.windows.get(tInfo.windowId) : null;
            tabDiagnostics = {
              tabId,
              active: Boolean(tInfo && tInfo.active),
              discarded: Boolean(tInfo && tInfo.discarded),
              status: tInfo && tInfo.status ? String(tInfo.status) : "",
              windowId: tInfo && tInfo.windowId ? tInfo.windowId : null,
              windowState: wInfo && wInfo.state ? String(wInfo.state) : "",
              windowFocused: Boolean(wInfo && wInfo.focused),
            };
          } catch {}
          resp = {
            ...resp,
            error: "tab_timeout_or_window_occluded",
            hint: "Target tab timed out (Chromium throttles/freezes fully occluded or minimized windows on secondary monitors). Un-minimize or uncover the worker browser window and retry.",
            tabDiagnostics,
          };
        }
        await postSupAck({ requestId: reqId, tabId, ...(resp || { ok: false, error: "no_response" }) });
        return;
      }

      await postSupAck({ requestId: reqId, ok: false, error: "unknown_action:" + action });
    } catch (err) {
      await postSupAck({
        requestId: reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function connectSseLoop() {
    if (sseRunning) return;
    sseRunning = true;
    try {
      await syncTabsNow();
      const res = await fetch(ATP_BASE + "/atp/events", {
        headers: { Accept: "text/event-stream" },
        cache: "no-store",
      });
      if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        for (;;) {
          const lfIdx = buf.indexOf("\n\n");
          const crlfIdx = buf.indexOf("\r\n\r\n");
          if (lfIdx === -1 && crlfIdx === -1) break;
          const useCrlf = crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx);
          const idx = useCrlf ? crlfIdx : lfIdx;
          const sep = useCrlf ? 4 : 2;
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + sep);
          let evt = "message";
          const dataLines = [];
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("event:")) evt = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (evt === "atp_inject" && dataLines.length > 0) {
            try {
              const payload = JSON.parse(dataLines.join("\n"));
              handleInjectEvent(payload);
            } catch {}
          } else if (evt === "supervisor_cmd" && dataLines.length > 0) {
            try {
              const cmd = JSON.parse(dataLines.join("\n"));
              handleSupervisorCmd(cmd);
            } catch {}
          }
        }
      }
    } catch {
      // facade offline or restarting; periodic timer will reconnect cleanly
    } finally {
      sseRunning = false;
    }
  }

  const _netSeqByTab = new Map();
  const _netChainByTab = new Map();
  function enqueueNetEvent(tabId, signal, fullReplyText) {
    const prev = _netChainByTab.get(tabId) || Promise.resolve();
    const nextTask = prev.then(async () => {
      const key = "mcp.netSeq." + tabId;
      let cur = _netSeqByTab.get(tabId);
      if (typeof cur !== "number") {
        try {
          const stored = chrome.storage && chrome.storage.session ? await chrome.storage.session.get(key) : null;
          cur = stored && typeof stored[key] === "number" ? stored[key] : 0;
        } catch {
          cur = 0;
        }
      }
      const seq = cur + 1;
      _netSeqByTab.set(tabId, seq);
      try {
        if (chrome.storage && chrome.storage.session) {
          chrome.storage.session.set({ [key]: seq }).catch(() => {});
        }
      } catch {}
      const origPageSeq = typeof signal.pageSeq === "number" ? signal.pageSeq : (typeof signal.eventSeq === "number" ? signal.eventSeq : 0);
      const sig = { ...signal, pageSeq: origPageSeq, bridgeSeq: seq, eventSeq: seq };
      await fetch(ATP_BASE + "/supervisor/net_event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tabId,
          bridgeSeq: seq,
          eventSeq: seq,
          signal: sig,
          fullReplyText: typeof fullReplyText === "string" ? fullReplyText : "",
        }),
      }).catch(() => {});
    }).catch(() => {});
    _netChainByTab.set(tabId, nextTask);
  }

  async function performTrustedDebuggerClick(tabId, x, y, opts) {
    if (!chrome.debugger || typeof chrome.debugger.attach !== "function") {
      return { ok: false, error: "debugger_api_unavailable" };
    }
    const target = { tabId };
    let attachedByUs = false;
    const mouseClickAt = async (px, py) => {
      const cx = Math.round(Number(px));
      const cy = Math.round(Number(py));
      await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: cx,
        y: cy,
        button: "none",
        buttons: 0,
      });
      await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: cx,
        y: cy,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await new Promise((r) => setTimeout(r, 45));
      await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: cx,
        y: cy,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      return { x: cx, y: cy };
    };
    try {
      try {
        await chrome.debugger.attach(target, "1.3");
        attachedByUs = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/already attached/i.test(msg)) {
          return { ok: false, error: "debugger_attach_failed", detail: msg };
        }
      }
      let composerNudged = false;
      const ix = opts && Number.isFinite(Number(opts.inputX)) ? Number(opts.inputX) : null;
      const iy = opts && Number.isFinite(Number(opts.inputY)) ? Number(opts.inputY) : null;
      if (ix !== null && iy !== null && ix > 0 && iy > 0) {
        await mouseClickAt(ix, iy);
        await new Promise((r) => setTimeout(r, 60));
        await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
          type: "keyDown",
          key: " ",
          code: "Space",
          text: " ",
          unmodifiedText: " ",
          windowsVirtualKeyCode: 32,
          nativeVirtualKeyCode: 32,
        });
        await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
          type: "keyUp",
          key: " ",
          code: "Space",
          windowsVirtualKeyCode: 32,
          nativeVirtualKeyCode: 32,
        });
        await new Promise((r) => setTimeout(r, 50));
        await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "Backspace",
          code: "Backspace",
          windowsVirtualKeyCode: 8,
          nativeVirtualKeyCode: 8,
        });
        await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Backspace",
          code: "Backspace",
          windowsVirtualKeyCode: 8,
          nativeVirtualKeyCode: 8,
        });
        await new Promise((r) => setTimeout(r, 180));
        composerNudged = true;
      }
      const clickedPos = await mouseClickAt(x, y);
      return { ok: true, trustedClick: true, x: clickedPos.x, y: clickedPos.y, composerNudged };
    } catch (err) {
      return { ok: false, error: "debugger_click_failed", detail: err instanceof Error ? err.message : String(err) };
    } finally {
      if (attachedByUs) {
        try { await chrome.debugger.detach(target); } catch {}
      }
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "supervisor:trusted_click") {
      const tid = sender && sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : 0;
      const tabUrl = sender && sender.tab && typeof sender.tab.url === "string" ? sender.tab.url : "";
      const x = Number(msg.x);
      const y = Number(msg.y);
      if (tid <= 0 || !Number.isFinite(x) || !Number.isFinite(y) || !AI_HOST_RE.test((() => { try { return new URL(tabUrl).hostname; } catch { return ""; } })())) {
        try { sendResponse({ ok: false, error: "invalid_trusted_click_target" }); } catch {}
        return false;
      }
      performTrustedDebuggerClick(tid, x, y, { inputX: msg.inputX, inputY: msg.inputY }).then(
        (res) => { try { sendResponse(res); } catch {} },
        (err) => { try { sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }); } catch {} }
      );
      return true;
    }
    if (msg && msg.type === "atp:turn_done") {
      fetch(ATP_BASE + "/atp/turn_done", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ts: Date.now() }),
      }).catch(() => {});
      try { sendResponse({ ok: true }); } catch {}
      return false;
    }
    if (msg && msg.type === "supervisor:net_event") {
      const tid = sender && sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : 0;
      if (tid > 0 && msg.signal && typeof msg.signal === "object") {
        enqueueNetEvent(tid, msg.signal, msg.fullReplyText || "");
      }
      try { sendResponse({ ok: true }); } catch {}
      return false;
    }
    if (msg && msg.type === "supervisor:heartbeat") {
      const tid = sender && sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : 0;
      if (tid > 0 && msg.snapshot && typeof msg.snapshot === "object") {
        fetch(ATP_BASE + "/supervisor/heartbeat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tabId: tid, ...msg.snapshot }),
        }).catch(() => {});
      }
      try { sendResponse({ ok: true }); } catch {}
      return false;
    }
  });
  chrome.tabs.onUpdated.addListener((_id, info) => { if (info.status === "complete" || info.title || info.url) scheduleTabSync(); });
  chrome.tabs.onActivated.addListener(() => scheduleTabSync());
  chrome.tabs.onRemoved.addListener(() => scheduleTabSync());
  if (chrome.windows && chrome.windows.onFocusChanged) {
    chrome.windows.onFocusChanged.addListener(() => scheduleTabSync());
  }
  setInterval(() => {
    if (!sseRunning) connectSseLoop();
    else syncTabsNow();
  }, 10000);
  try {
    chrome.alarms.create("mcp-supervisor-keepalive", { periodInMinutes: 1 });
    chrome.alarms.onAlarm.addListener((al) => {
      if (al && al.name === "mcp-supervisor-keepalive") {
        if (!sseRunning) connectSseLoop();
        else syncTabsNow();
      }
    });
  } catch {}
  connectSseLoop();
})();
