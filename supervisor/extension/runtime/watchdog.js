const __mcpInitWatchdog=()=>{
  if(typeof window<"u"&&window.__mcpWatchdog)return;
  const STOP_RE=/\bstop\b|cancel\s*generat|停止|中止/i;
  const TOOL_NAME_RE=/^(?:ctx_execute|ctx_search|read_lines|edit_file|write_file|codebase_map|locate_symbol|inspect_symbol_and_callers|file_skeleton|ast_search|peer_send|peer_[a-z0-9_]+|web_[a-z0-9_]+|browser_[a-z0-9_]+|webcodex\.[a-z0-9_]+|read_files|edit_project_files|read_code_outline|search_project_texts|search_file_context|run_shell|run_script|run_process|work_on_project|list_projects|get_tool_schema|tool_lookup)$/;
  const SEND_SEL='button.send-button, ms-run-button button, button[aria-label*="Send" i], button[aria-label*="Run" i], button[aria-label*="Build" i], button[aria-label*="Submit" i], button[aria-label*="发送" i], button[aria-label*="提交" i], button[aria-label*="运行" i], button[type="submit"]';
  const TITLE_PREFIX="[⚠ 空闲5m] ";
  const IDLE_ALERT_MS=5*60*1e3;
  const _hasStructuredToolResult=(txt)=>{
    const s=String(txt||"");
    if(!s.includes("<function_result"))return!1;
    if(/<function_result\s+[^>]*call_id\s*=/i.test(s))return!0;
    if(s.includes('"function_call_start"')||s.includes("WEBCODEX RULES")||s.includes("UNIVERSAL_ENGINEERING_RULES")||s.includes("Available tools"))return!1;
    return /<function_result\b[^>]*>[\s\S]{1,}/i.test(s);
  };
  const SS_KEY="mcp_wd_rescued_v3";
  const firstSeen=new WeakMap();
  const firstSeenInsert=new WeakMap();
  const firstSeenMalformed=new WeakMap();
  let lastHref=location.href;
  let lastActivityAt=Date.now();
  let lastEvent="init";
  let hasSessionActivity=!1;
  let idleNotified=!1;
  let origTitle=null;
  let rescuedCards=0;
  let rescuedInserts=0;
  let rescuedSubmits=0;
  let rescuedFormatNudges=0;
  let consecutiveFormatNudges=0;
  let prunedPanels=0;
  let rescueRunning=!1;
  let stuckSig="";
  let stuckSince=0;
  const rescuedSigs=new Set();

  const loadPersistedKeys=()=>{
    try{
      const raw=sessionStorage.getItem(SS_KEY);
      const arr=raw?JSON.parse(raw):[];
      return new Set(Array.isArray(arr)?arr.slice(-100):[]);
    }catch{return new Set()}
  };
  const persistedKeys=loadPersistedKeys();
  const rememberKey=(k)=>{
    persistedKeys.add(k);
    try{sessionStorage.setItem(SS_KEY,JSON.stringify(Array.from(persistedKeys).slice(-100)));}catch{}
  };

  const restoreTitle=()=>{
    try{
      if(origTitle!==null&&document.title.startsWith(TITLE_PREFIX)){
        document.title=document.title.slice(TITLE_PREFIX.length);
      }
      origTitle=null;
    }catch{}
  };

  const removeBanner=()=>{
    try{const el=document.getElementById("mcp-watchdog-idle-banner");el&&el.remove();}catch{}
    restoreTitle();
  };

  const showIdleAlert=()=>{
    idleNotified=!0;
    try{
      if(!document.title.startsWith(TITLE_PREFIX)){origTitle=document.title;document.title=TITLE_PREFIX+document.title;}
    }catch{}
    try{
      if(typeof Notification==="function"&&Notification.permission==="granted"){
        new Notification("MCP 自动运行已停顿",{body:"页面超过 5 分钟无新工具调用或生成活动，请检查 AI 回复或限流提示。"});
      }
    }catch{}
    try{
      if(!document.getElementById("mcp-watchdog-idle-banner")&&document.body){
        const box=document.createElement("div");
        box.id="mcp-watchdog-idle-banner";
        box.style.cssText="position:fixed;top:16px;right:16px;z-index:2147483640;max-width:360px;padding:12px 14px;border-radius:10px;background:#1f2937;color:#f9fafb;border:1px solid #f59e0b;box-shadow:0 8px 24px rgba(0,0,0,0.35);font-family:system-ui,-apple-system,sans-serif;font-size:13px;line-height:1.45;";
        const msg=document.createElement("div");
        msg.textContent="⚠ MCP 自动运行已静默停顿超过 5 分钟（无待执行卡片、无生成中），请检查 AI 回复或错误提示。";
        const row=document.createElement("div");
        row.style.cssText="display:flex;gap:8px;justify-content:flex-end;margin-top:10px;";
        if(typeof Notification==="function"&&Notification.permission==="default"){
          const permBtn=document.createElement("button");
          permBtn.textContent="开启系统通知";
          permBtn.style.cssText="padding:4px 10px;border-radius:6px;border:1px solid #6b7280;background:#374151;color:#f9fafb;cursor:pointer;font-size:12px;";
          permBtn.onclick=()=>{try{Notification.requestPermission();}catch{}permBtn.remove();};
          row.appendChild(permBtn);
        }
        const okBtn=document.createElement("button");
        okBtn.textContent="知道了";
        okBtn.style.cssText="padding:4px 10px;border-radius:6px;border:none;background:#f59e0b;color:#111827;font-weight:600;cursor:pointer;font-size:12px;";
        okBtn.onclick=()=>removeBanner();
        row.appendChild(okBtn);
        box.appendChild(msg);
        box.appendChild(row);
        document.body.appendChild(box);
      }
    }catch{}
    console.warn("[MCP Watchdog] Plan B-4: session idle > 5m with no pending actions; alert shown");
  };

  const resetSession=(reason="new-chat")=>{
    lastActivityAt=Date.now();
    lastEvent=reason;
    hasSessionActivity=!1;
    consecutiveFormatNudges=0;
    stuckSig="";
    stuckSince=0;
    if(idleNotified){idleNotified=!1;removeBanner();}
  };

  const markActivity=(reason="activity")=>{
    const _ts=Date.now();
    lastActivityAt=_ts;
    lastEvent=reason;
    hasSessionActivity=!0;
    if(reason==="user-send"||reason==="supervisor-dispatch"||reason==="auto-send"){
      window.__mcpLastSubmitAt=_ts;
    }
    if(reason==="tool-exec"||reason==="watchdog-exec"||reason==="tool-complete"||reason==="user-send"){
      consecutiveFormatNudges=0;
    }
    if(idleNotified){idleNotified=!1;removeBanner();}
  };

  const isVisible=(el)=>{
    if(!el||!el.isConnected||el.hidden||el.closest("[hidden]"))return!1;
    try{
      const st=window.getComputedStyle(el);
      return st.display!=="none"&&st.visibility!=="hidden"&&st.visibility!=="collapse"&&st.opacity!=="0";
    }catch{return!0}
  };

  const _hasLiveRunningDom=()=>{
    if(document.querySelector(".function-block.exec-running"))return!0;
    const loaders=document.querySelectorAll(".function-results-loading");
    for(const l of loaders)if(isVisible(l))return!0;
    return!1;
  };
  const _reconcileExecCounters=()=>{
    const now=Date.now();
    if(((window.__mcpExecPending||0)>0||(window.__mcpAutoExecScheduled||0)>0)&&!rescueRunning&&!_hasLiveRunningDom()){
      const since=window.__mcpExecPendingSince||0;
      if(!since){window.__mcpExecPendingSince=now;}
      else if(now-since>12e3){
        window.__mcpExecPending=0;
        window.__mcpAutoExecScheduled=0;
        window.__mcpExecPendingSince=0;
      }
    }else if((window.__mcpExecPending||0)<=0&&(window.__mcpAutoExecScheduled||0)<=0){
      window.__mcpExecPendingSince=0;
    }
  };

  const isPageBusy=()=>{
    _reconcileExecCounters();
    if(rescueRunning)return!0;
    if(_hasLiveRunningDom())return!0;
    if((window.__mcpExecPending||0)>0)return!0;
    if((window.__mcpAutoExecScheduled||0)>0)return!0;
    try{
      if(pr())return!!_d();
      if(Ir()){
        const chatRoot=document.querySelector("ms-prompt-box, .prompt-box-container, footer")||document;
        const stops=chatRoot.querySelectorAll('ms-run-button button, button.stop-button, button.stop-generating, button[aria-label*="Stop" i], button[aria-label*="停止" i]');
        for(const s of stops){
          if(!isVisible(s)||s.disabled||s.getAttribute("aria-disabled")==="true")continue;
          const lbl=((s.getAttribute("aria-label")||"")+" "+(s.textContent||"")).trim();
          if(STOP_RE.test(lbl)||s.classList.contains("stop-button")||s.classList.contains("stop-generating"))return!0;
        }
      }
      if($e()){
        const stops=document.querySelectorAll('button.stop-button, button[aria-label*="Stop" i], button[aria-label*="停止" i], [data-test-id*="stop"]');
        for(const s of stops)if(isVisible(s)&&!s.disabled&&s.getAttribute("aria-disabled")!=="true")return!0;
      }
    }catch{}
    return!1;
  };

  const getAutoState=()=>{
    try{
      if(typeof an!=="undefined"&&an&&typeof an.getState==="function"){
        const st=an.getState();
        if(st&&st.mcpEnabled===!1)return null;
        if(window.__mcpAutomationState)return window.__mcpAutomationState;
        if(st&&st.preferences)return st.preferences;
      }
    }catch{}
    return window.__mcpAutomationState||null;
  };

  const getMainChatRoot=()=>{
    try{
      return document.querySelector("ms-code-assistant-chat, ms-autoscroll-container, chat-window")||document;
    }catch{return document}
  };

  // O(N) boundary helper: find the latest submitted result / user-turn element once per tick
  const getBoundaryInfo=(root)=>{
    const boundaries=Array.from(root.querySelectorAll('.function-result-container, [data-turn-role="user"], user-query, .user-prompt-container')).filter(el=>el.isConnected);
    const results=boundaries.filter(el=>el.classList.contains("function-result-container"));
    const lastBoundary=boundaries.length>0?boundaries[boundaries.length-1]:null;
    return {boundaries,results,lastBoundary,resultCount:results.length};
  };

  const isAfterBoundary=(el,lastBoundary)=>{
    if(!lastBoundary)return!0;
    if(el===lastBoundary)return!1;
    return (lastBoundary.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING)!==0;
  };

  const isKnownToolName=(name)=>{
    if(typeof name!=="string")return!1;
    const n=name.trim();
    if(!n)return!1;
    if(TOOL_NAME_RE.test(n))return!0;
    const avail=window.__mcpAvailableToolNames;
    return Array.isArray(avail)&&avail.includes(n);
  };

  // Plan B-5 detector: identify malformed tool call code blocks (e.g. {"tool":"webcodex.read_files","args":{...}} or broken function_call_start)
  const detectMalformedToolCall=(preEl)=>{
    if(!preEl||!preEl.isConnected)return null;
    if(preEl.closest(".function-block, .function-results-panel, .function-result-container, .system-message-container, .monaco-editor, #mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar"))return null;
    const codeNode=preEl.querySelector("code")||preEl;
    const raw=(codeNode.textContent||"").trim();
    if(raw.length<15||raw.length>32000)return null;

    // Signature A: broken/unclosed/unrendered MCP JSONL protocol block or angle-bracket drift (<<<function_call_start>>>)
    if(raw.includes('"function_call_start"')||raw.includes("<<<function_call_start>>>")||raw.includes("<<<call:")){
      let extractedTool="(jsonl)";
      const openIds=new Set(),closeIds=new Set();
      for(const ln of raw.split(/\r?\n/)){
        const t=ln.trim();
        if(!t.startsWith("{")||!t.endsWith("}"))continue;
        try{
          const row=JSON.parse(t);
          if(row&&row.type==="function_call_start"){
            if(typeof row.name==="string"&&/^[a-z][a-z0-9_.]*$/.test(row.name.trim()))extractedTool=row.name.trim();
            openIds.add(String(row.call_id??1));
          }else if(row&&row.type==="function_call_end"){
            closeIds.add(String(row.call_id??1));
          }
        }catch{}
      }
      if(extractedTool==="(jsonl)"){
        const nm=raw.match(/"name"\s*:\s*"([a-z][a-z0-9_.]*)"/);
        if(nm)extractedTool=nm[1];
      }
      const paired=openIds.size>0&&Array.from(openIds).every(id=>closeIds.has(id));
      return {kind:"broken_jsonl",toolName:extractedTool,paired,snippet:raw.slice(0,120)};
    }
    // Signature A2 (v0.3 W6): orphan JSONL tool-call fragment without opening function_call_start
    if(raw.includes('"function_call_end"')||/"type"\s*:\s*"parameter"/.test(raw)){
      return {kind:"orphan_jsonl_block",toolName:"(jsonl)",snippet:raw.slice(0,120)};
    }

    // Signature B: wrong JSON wrapper like {"tool":"webcodex.read_files","args":{...}},
    // {"name":"...","arguments":{...}}, or fenced JSON array [{"name":"...","arguments":{...}}]
    const candidates=[];
    if((raw.startsWith("{")&&raw.endsWith("}"))||(raw.startsWith("[")&&raw.endsWith("]"))){
      candidates.push(raw);
    }
    if(raw.includes("{")&&(candidates.length===0||raw.includes("\n"))){
      for(const line of raw.split(/\r?\n/)){
        const t=line.trim();
        if((t.startsWith("{")&&t.endsWith("}"))||(t.startsWith("[")&&t.endsWith("]")))candidates.push(t);
      }
    }
    for(const cand of candidates.slice(0,8)){
      try{
        const parsed=JSON.parse(cand);
        const objs=Array.isArray(parsed)?parsed.slice(0,6):[parsed];
        for(const obj of objs){
          if(!obj||typeof obj!=="object"||Array.isArray(obj))continue;
          if(obj.type==="function_call_start"||obj.type==="function_call_end"||obj.type==="parameter"||obj.type==="description")continue;
          const toolName=obj.tool||obj.tool_name||obj.function||obj.function_name||obj.name;
          const cleanName=typeof toolName==="string"?toolName.trim():"";
          const hasArgs=("args" in obj)||("arguments" in obj)||("params" in obj)||("parameters" in obj)||("input" in obj)||obj.type==="tool_call"||obj.type==="function_call";
          const isExplicitEnvelope=obj.type==="tool_call"||obj.type==="function_call"||((("tool" in obj)||("tool_name" in obj)||("function_name" in obj))&&(("args" in obj)||("arguments" in obj)||("parameters" in obj)));
          if(hasArgs&&(isKnownToolName(cleanName)||(isExplicitEnvelope&&/^[a-z][a-z0-9_]+(?:\.[a-z0-9_]+)?$/.test(cleanName)))){
            return {kind:"wrong_json_wrapper",toolName:cleanName,snippet:cand.slice(0,120)};
          }
        }
      }catch{}
    }
    return null;
  };

  // Lightweight memory slimming: trim large duplicate .result-pre DOM inside old already-submitted cards (keep latest 3 turns untouched)
  const pruneOldResultPanels=(root,results)=>{
    try{
      if(!results||results.length<=3)return;
      const cutoff=results[results.length-3];
      const panels=root.querySelectorAll(".function-results-panel");
      for(const p of panels){
        if(!p.isConnected||p.getAttribute("data-mcp-wd-pruned")==="1")continue;
        if((p.compareDocumentPosition(cutoff)&Node.DOCUMENT_POSITION_FOLLOWING)===0)continue;
        const pre=p.querySelector(".result-pre");
        if(pre&&pre.textContent&&pre.textContent.length>400){
          pre.textContent="[Archived by Watchdog - already submitted to chat]";
          p.setAttribute("data-mcp-wd-pruned","1");
          prunedPanels++;
        }
      }
    }catch{}
  };

  let lastHudCheckAt=0,dismissedHudSig="";
  const updatePassiveHealthHud=(now)=>{
    if(now-lastHudCheckAt<15e3)return;
    lastHudCheckAt=now;
    try{
      const warns=[];
      const mem=typeof performance<"u"&&performance&&performance.memory?performance.memory:null;
      const heapMB=mem&&typeof mem.usedJSHeapSize==="number"?Math.round(mem.usedJSHeapSize/1048576):0;
      const domCnt=document.getElementsByTagName("*").length;
      if(heapMB>=1100||domCnt>=30000){
        warns.push("内存/DOM 偏高 ("+heapMB+"MB / "+domCnt+" 节点)，建议适时新开会话防卡死");
      }
      if(location.hostname==="aistudio.google.com"&&/\/(?:app\/)?apps\/[^/?#]+/i.test(location.pathname)&&/[?&]showPreview=true\b/i.test(location.search||"")){
        warns.push("实时 Preview 已开启，重度编码建议改用 ?showAssistant=true&showCode=true");
      }
      const netRaw=document.documentElement&&document.documentElement.dataset?document.documentElement.dataset.mcpNetSignal:"";
      if(netRaw&&/hydrogen/i.test(netRaw)){
        warns.push("检测到网络模型信号含 Hydrogen (轻量降级档)，请留意模型档位");
      }
      const existing=document.getElementById("mcp-passive-health-hud");
      if(warns.length===0){
        if(existing)existing.remove();
        return;
      }
      const sig=warns.join(" | ");
      if(sig===dismissedHudSig)return;
      let hud=existing;
      if(!hud){
        hud=document.createElement("div");
        hud.id="mcp-passive-health-hud";
        hud.tabIndex=-1;
        hud.style.cssText="position:fixed;right:14px;bottom:14px;max-width:360px;padding:8px 12px;border-radius:8px;background:rgba(28,25,23,0.92);color:#fef3c7;border:1px solid rgba(245,158,11,0.55);font:12px/1.45 system-ui,-apple-system,sans-serif;z-index:2147483646;box-shadow:0 6px 18px rgba(0,0,0,0.28);pointer-events:auto;display:flex;align-items:flex-start;gap:8px;";
        const body=document.createElement("div");
        body.className="mcp-hud-body";
        body.style.cssText="flex:1;word-break:break-word;";
        const closeBtn=document.createElement("button");
        closeBtn.type="button";
        closeBtn.tabIndex=-1;
        closeBtn.textContent="×";
        closeBtn.title="忽略此提示";
        closeBtn.style.cssText="background:transparent;border:0;color:#fcd34d;font-size:15px;line-height:1;cursor:pointer;padding:0 2px;";
        closeBtn.onclick=(ev)=>{ev.preventDefault();ev.stopPropagation();dismissedHudSig=hud.getAttribute("data-hud-sig")||"";hud.remove();};
        hud.appendChild(body);
        hud.appendChild(closeBtn);
        (document.body||document.documentElement).appendChild(hud);
      }
      hud.setAttribute("data-hud-sig",sig);
      const bEl=hud.querySelector(".mcp-hud-body");
      if(bEl)bEl.textContent="[护航提示] "+sig;
    }catch{}
  };

  const cardFingerprint=(block,resultCount,idxInTurn)=>{
    const txt=(block.textContent||"").replace(/\s+/g," ").trim().slice(0,120);
    return location.pathname+"::r"+resultCount+"::i"+idxInTurn+"::"+txt;
  };

  const waitCardDone=(block,timeoutMs=125e3)=>new Promise(resolve=>{
    const start=Date.now();
    const timer=setInterval(()=>{
      if(!block.isConnected||block.classList.contains("exec-success")||block.classList.contains("exec-error")||Date.now()-start>=timeoutMs){
        clearInterval(timer);
        resolve();
      }
    },180);
  });

  const readComposerInfo=()=>{
    try{
      let input=null;
      if(pr())input=xa();
      else if(Ir())input=yo();
      else if($e())input=document.querySelector('rich-textarea .ql-editor, [role="textbox"][contenteditable="true"], textarea');
      if(!input||!input.isConnected)return{input:null,text:"",hasToolResultChip:!1,chipCount:0};
      const text=(input instanceof HTMLTextAreaElement||input instanceof HTMLInputElement?input.value:input.innerText||input.textContent||"")||"";
      let hasToolResultChip=!1,chipCount=0;
      try{
        if(ve&&typeof ve.hasPendingChips==="function"&&ve.hasPendingChips()){
          const srcs=typeof ve.pendingChipSources==="function"?ve.pendingChipSources():[];
          chipCount=srcs.length;
          hasToolResultChip=srcs.includes("tool-result");
        }
      }catch{}
      return{input,text,hasToolResultChip,chipCount};
    }catch{return{input:null,text:"",hasToolResultChip:!1,chipCount:0}}
  };

  const tick=async()=>{
    try{
      if(!Gw())return;
      if(location.href!==lastHref){
        const prev=lastHref;
        lastHref=location.href;
        const _sameAppsFlow=prev.includes("/apps")&&lastHref.includes("/apps");
        const _sameGeminiFlow=prev.includes("/app")&&lastHref.includes("/app/");
        const _recentDispatch=(Date.now()-lastActivityAt<180000)&&(lastEvent==="supervisor-dispatch"||lastEvent==="user-send"||lastEvent==="submit");
        if(!_sameAppsFlow&&!_sameGeminiFlow&&!_recentDispatch){
          hasSessionActivity=!1;
          idleNotified=!1;
          consecutiveFormatNudges=0;
          stuckSig="";
          stuckSince=0;
          removeBanner();
        }
      }
      const chatRoot=getMainChatRoot();
      const {results,lastBoundary,resultCount}=getBoundaryInfo(chatRoot);
      const blocks=Array.from(chatRoot.querySelectorAll(".function-block")).filter(b=>b.isConnected);
      const now=Date.now();
      for(const b of blocks){
        if(!firstSeen.has(b))firstSeen.set(b,now);
      }
      pruneOldResultPanels(chatRoot,results);
      updatePassiveHealthHud(now);

      const autoState=getAutoState();
      if(!autoState)return;
      if(isPageBusy()){
        lastActivityAt=now;
        stuckSig="";stuckSince=0;
        return;
      }

      const tailBlocks=blocks.filter(b=>isAfterBoundary(b,lastBoundary));
      const canResumeTail=hasSessionActivity||resultCount>0;

      // Plan B-1: Rescue orphaned unexecuted .function-block(s) in the latest turn (O(N) + post-F5 mid-loop resume)
      if(autoState.autoExecute&&tailBlocks.length>0&&canResumeTail){
        const dwellMs=Math.max(12e3,((autoState.autoExecuteDelay||2)*1e3)+1e4);
        const eligible=[];
        let idxInTurn=0;
        for(const b of tailBlocks){
          if(b.getAttribute("data-mcp-watchdog-rescued")==="1")continue;
          if(b.getAttribute("data-mcp-manual-executed")==="1")continue;
          if(b.classList.contains("exec-running")||b.classList.contains("exec-success")||b.classList.contains("exec-error"))continue;
          const seenAt=firstSeen.get(b)||now;
          if(now-seenAt<dwellMs)continue;
          const btn=b.querySelector(".execute-button");
          if(!btn||btn.disabled||!isVisible(btn))continue;
          const fp=cardFingerprint(b,resultCount,idxInTurn++);
          if(persistedKeys.has(fp))continue;
          eligible.push({block:b,btn,fp});
        }
        if(eligible.length>0){
          rescueRunning=!0;
          hasSessionActivity=!0;
          lastActivityAt=now;
          lastEvent="plan-b1-rescue";
          console.warn("[MCP Watchdog] Plan B-1: rescuing "+eligible.length+" stalled tail card(s)",eligible.map(x=>x.block.getAttribute("data-block-id")||x.fp.slice(-40)));
          try{
            for(const item of eligible){
              if(!item.block.isConnected||item.block.classList.contains("exec-success")||item.block.classList.contains("exec-error")||item.btn.disabled){
                continue;
              }
              window.__mcpExecPending=(window.__mcpExecPending||0)+1;
              window.__mcpExecPendingSince=Date.now();
              try{
                item.block.setAttribute("data-mcp-watchdog-rescued","1");
                rememberKey(item.fp);
                item.btn.setAttribute("data-mcp-watchdog-exec","1");
                rescuedCards++;
                lastActivityAt=Date.now();
                item.btn.click();
                await waitCardDone(item.block);
              }finally{
                window.__mcpExecPending=Math.max(0,(window.__mcpExecPending||1)-1);
              }
            }
          }finally{
            rescueRunning=!1;
          }
          return;
        }
      }

      // Plan B-1.5: Batch-insert un-inserted tool results ([直接插入]) together into ONE combined message
      if(autoState.autoInsert){
        const insBtns=Array.from(chatRoot.querySelectorAll(".insert-result-button")).filter(b=>b.isConnected&&isAfterBoundary(b,lastBoundary));
        for(const ib of insBtns){
          if(!firstSeenInsert.has(ib))firstSeenInsert.set(ib,now);
        }
        const insertDwellMs=Math.max(4500,((autoState.autoInsertDelay||0)*1e3)+4500);
        const pendingIns=[];
        for(const ib of insBtns){
          if(ib.disabled||ib.classList.contains("insert-success")||ib.getAttribute("data-mcp-wd-inserted")==="1")continue;
          if(!isVisible(ib))continue;
          const seenAt=firstSeenInsert.get(ib)||now;
          if(now-seenAt<insertDwellMs)continue;
          pendingIns.push(ib);
        }
        if(pendingIns.length>0){
          rescueRunning=!0;
          hasSessionActivity=!0;
          lastActivityAt=now;
          lastEvent="plan-b1.5-insert";
          window.__mcpExecPending=(window.__mcpExecPending||0)+1;
          console.warn("[MCP Watchdog] Plan B-1.5: batch-inserting "+pendingIns.length+" un-inserted result(s) into ONE message");
          try{
            for(const ib of pendingIns){
              if(!ib.isConnected||ib.disabled||ib.classList.contains("insert-success"))continue;
              ib.setAttribute("data-mcp-wd-inserted","1");
              ib.setAttribute("data-mcp-wd-batch-insert","1");
              rescuedInserts++;
              ib.click();
              await new Promise(r=>setTimeout(r,260));
            }
            if(autoState.autoSubmit){
              await new Promise(r=>setTimeout(r,300));
              const st=Ye&&typeof Ye.getCurrentAdapterState==="function"?await Ye.getCurrentAdapterState():null;
              const adapter=st&&st.plugin;
              if(adapter&&typeof adapter.submitForm==="function"){
                if(Qn())try{od();}catch{}
                const ok=await adapter.submitForm({submissionKind:"auto",canProceed:()=>!0});
                if(ok){rescuedSubmits++;lastActivityAt=Date.now();}
              }
            }
          }finally{
            window.__mcpExecPending=Math.max(0,(window.__mcpExecPending||1)-1);
            rescueRunning=!1;
          }
          return;
        }
      }

      // Plan B-3: Rescue <function_result> stuck in composer / chip bar (exclude MCP instructions text/chips)
      const comp=readComposerInfo();
      if(autoState.autoSubmit){
        const hasResult=comp.hasToolResultChip||_hasStructuredToolResult(comp.text);
        if(hasResult&&comp.input){
          const root=typeof __mcpGetAIStudioComposerRoot==="function"&&Ir()?__mcpGetAIStudioComposerRoot(comp.input):document;
          const uploading=typeof __mcpHasAIStudioUploadSpinner==="function"&&Ir()?__mcpHasAIStudioUploadSpinner(root):!1;
          if(!uploading){
            const sig=comp.text.slice(0,120)+":"+comp.text.length+":"+comp.chipCount;
            if(sig!==stuckSig){stuckSig=sig;stuckSince=now;}
            const submitDwellMs=Math.max(5500,((autoState.autoSubmitDelay||0)*1e3)+5500);
            if(now-stuckSince>=submitDwellMs&&!rescuedSigs.has(sig)){
              rescuedSigs.add(sig);
              if(rescuedSigs.size>30){rescuedSigs.clear();rescuedSigs.add(sig);}
              const st=Ye&&typeof Ye.getCurrentAdapterState==="function"?await Ye.getCurrentAdapterState():null;
              const adapter=st&&st.plugin;
              if(adapter&&typeof adapter.submitForm==="function"){
                rescuedSubmits++;
                hasSessionActivity=!0;
                lastActivityAt=now;
                lastEvent="plan-b3-submit";
                console.warn("[MCP Watchdog] Plan B-3: rescuing stuck <function_result> in composer");
                if(Qn())try{od();}catch{}
                await adapter.submitForm({submissionKind:"auto",canProceed:()=>!0});
                stuckSig="";stuckSince=0;
                return;
              }
            }
          }
        }else{stuckSig="";stuckSince=0;}
      }

      // Plan B-5: Auto-correct malformed tool calls (e.g. {"tool":"webcodex.read_files","args":{...}} or broken function_call_start)
      if(autoState.autoExecute&&autoState.autoSubmit&&canResumeTail&&tailBlocks.length===0&&consecutiveFormatNudges<2&&!comp.hasToolResultChip&&comp.text.trim().length===0){
        const pres=Array.from(chatRoot.querySelectorAll("pre")).filter(p=>p.isConnected&&isAfterBoundary(p,lastBoundary));
        const dwellMs=Math.max(12e3,((autoState.autoExecuteDelay||2)*1e3)+1e4);
        for(const p of pres){
          if(p.getAttribute("data-mcp-wd-fmt-nudged")==="1")continue;
          const bad=detectMalformedToolCall(p);
          if(!bad)continue;
          if(!firstSeenMalformed.has(p))firstSeenMalformed.set(p,now);
          const seenAt=firstSeenMalformed.get(p)||now;
          if(now-seenAt<dwellMs)continue;
          const fp=location.pathname+"::fmt::r"+resultCount+"::"+bad.toolName+"::"+bad.snippet;
          if(persistedKeys.has(fp))continue;
          const preComp=readComposerInfo();
          if(!window.__mcpAgentManagedTab&&preComp.text.trim().length>0&&!preComp.hasToolResultChip)continue;
          const st=Ye&&typeof Ye.getCurrentAdapterState==="function"?await Ye.getCurrentAdapterState():null;
          const adapter=st&&st.plugin;
          if(adapter&&typeof adapter.insertText==="function"&&typeof adapter.submitForm==="function"){
            rescueRunning=!0;
            p.setAttribute("data-mcp-wd-fmt-nudged","1");
            rememberKey(fp);
            rescuedFormatNudges++;
            consecutiveFormatNudges++;
            hasSessionActivity=!0;
            lastActivityAt=now;
            lastEvent="plan-b5-format-nudge";
            console.warn("[MCP Watchdog] Plan B-5: detected malformed tool call ("+bad.kind+": "+bad.toolName+"), sending format correction nudge");
            const nudgeMsg='[MCP 格式自动纠偏] 上一条工具调用格式错误（扩展不识别 {"tool":...,"args":...} 或未闭合的 JSONL）。请立即严格按以下 JSONL 协议重新发出刚才的 '+bad.toolName+' 调用，不要改任务逻辑：\n```jsonl\n{"type": "function_call_start", "name": "TOOL_NAME", "call_id": 1}\n{"type": "description", "text": "one line reason"}\n{"type": "parameter", "key": "PARAM", "value": "VALUE"}\n{"type": "function_call_end", "call_id": 1}\n```';
            try{
              const insOk=await adapter.insertText(nudgeMsg);
              if(insOk){
                await new Promise(r=>setTimeout(r,250));
                if(Qn())try{od();}catch{}
                await adapter.submitForm({submissionKind:"auto",canProceed:()=>!0});
                lastActivityAt=Date.now();
              }
            }finally{
              rescueRunning=!1;
            }
            return;
          }
        }
      }

      // Plan B-4: True stall alert after 5 minutes of inactivity in an active autonomous session (never fire on fresh 0-turn tab)
      if(hasSessionActivity&&(resultCount>0||blocks.length>0)&&autoState.autoExecute&&!idleNotified&&now-lastActivityAt>=IDLE_ALERT_MS){
        showIdleAlert();
      }
    }catch(err){console.warn("[MCP Watchdog] tick error:",err);}
  };

  document.addEventListener("mcp:tool-execution-complete",()=>markActivity("tool-complete"));
  window.addEventListener("keydown",ev=>{
    if(ev.key!=="Enter"||ev.shiftKey||ev.altKey||ev.isComposing||ev.keyCode===229)return;
    const t=ev.target instanceof Element?ev.target:null;
    if(!t||t.closest(".monaco-editor"))return;
    if(t.closest('textarea, [role="textbox"][contenteditable], rich-textarea, ms-code-assistant-chat, ms-applet-generator-form'))markActivity("user-send");
  },!0);
  window.addEventListener("click",ev=>{
    const t=ev.target instanceof Element?ev.target:null;
    const btn=t&&t.closest(SEND_SEL);
    if(btn&&!btn.disabled&&btn.getAttribute("aria-disabled")!=="true"){
      const lbl=((btn.getAttribute("aria-label")||"")+" "+(btn.textContent||"")).trim();
      if(!STOP_RE.test(lbl))markActivity("user-send");
    }
  },!0);

  setInterval(()=>{tick();},5e3);
  window.__mcpWatchdog={
    version:"plan-b-v3",
    markActivity,
    resetSession,
    hasStructuredToolResult:_hasStructuredToolResult,
    tick,
    dismissAlert:removeBanner,
    getStatus:()=>({version:"plan-b-v3",hasSessionActivity,lastActivityAt,idleMs:Date.now()-lastActivityAt,lastEvent,rescuedCards,rescuedInserts,rescuedSubmits,rescuedFormatNudges,consecutiveFormatNudges,prunedPanels,idleNotified,busy:isPageBusy(),persistedCount:persistedKeys.size})
  };
  console.info("[MCP Watchdog] Plan B v3 active (B1=12s card rescue, B1.5=10s multi-result batch insert, B2=turn-gate sync, B3=15s stuck-submit, B4=5m idle alert, B5=12s malformed-JSONL auto-correction + O(N) & old-panel slimming)");
};