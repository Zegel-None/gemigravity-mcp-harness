const __mcpSupervisorHandleCmd=async(action,payload)=>{
  const pl=payload&&typeof payload==="object"?payload:{};
  const isSilentBridgeOnly=()=>!!(typeof window<"u"&&window&&window.__mcpSilentBridgeOnly===!0);
  const getExtChips=()=>{if(isSilentBridgeOnly())return [];try{return typeof ve<"u"&&ve&&Array.isArray(ve.chips)?ve.chips:[];}catch{return [];}};
  const clearExtChips=()=>{if(isSilentBridgeOnly())return;try{if(typeof ve<"u"&&ve){if(typeof ve.clear==="function")ve.clear();else if(Array.isArray(ve.chips))ve.chips.length=0;}}catch{}};
  const withExtFlushing=async(fn)=>{if(isSilentBridgeOnly()||typeof ve>"u"||!ve)return await fn();const prev=ve.flushing;ve.flushing=!0;try{return await fn();}finally{ve.flushing=prev;}};
  const getLegacyInstructionsText=()=>{if(isSilentBridgeOnly())return "";try{return typeof yw==="function"?String(yw()||"").trim():"";}catch{return "";}};
  const getInstructionsChipLabel=()=>{if(isSilentBridgeOnly())return "MCP Instructions";try{return typeof Ve==="function"?Ve("chips.mcpInstructions"):"MCP Instructions";}catch{return "MCP Instructions";}};
  const getAdapterOnce=async()=>{
    try{
      if(typeof window<"u"&&window&&window.__mcpSilentAdapter)return window.__mcpSilentAdapter;
      if(typeof globalThis<"u"&&globalThis&&globalThis.__mcpSilentAdapter)return globalThis.__mcpSilentAdapter;
    }catch{}
    if(isSilentBridgeOnly())return null;
    try{
      const ad=typeof Rn<"u"&&Rn&&Rn.getState?Rn.getState().getActiveAdapter():null;
      const p=ad&&(ad.plugin||ad.instance);
      if(p)return p;
    }catch{}
    try{
      if(typeof Ye<"u"&&Ye&&typeof Ye.getCurrentAdapterState==="function"){
        const st=await Ye.getCurrentAdapterState();
        if(st&&st.plugin)return st.plugin;
      }
    }catch{}
    return null;
  };
  const getAdapter=async(waitMs)=>{
    let p=await getAdapterOnce();
    if(p)return p;
    const budget=typeof waitMs==="number"?waitMs:((action==="dispatch"||action==="intervene")?1800:0);
    if(budget<=0)return null;
    const end=Date.now()+budget;
    while(Date.now()<end){
      await new Promise(r=>setTimeout(r,120));
      p=await getAdapterOnce();
      if(p)return p;
    }
    return null;
  };
  const getChannelMode=()=>{
    try{
      let host="",p="";
      if(typeof location<"u"&&location){
        host=String(location.hostname||"").toLowerCase();
        p=String(location.pathname||"");
        if((!host||!p)&&location.href){try{const u=new URL(String(location.href));if(!host)host=u.hostname.toLowerCase();if(!p)p=u.pathname;}catch{}}
      }
      if(host==="gemini.google.com"||host.endsWith(".gemini.google.com"))return "gemini";
      if(host==="aistudio.google.com"||host.endsWith(".aistudio.google.com")){
        if(/^\/(?:app\/)?apps\/?$/i.test(p))return "aistudio_build_landing";
        if(/^\/(?:app\/)?apps(?:\/|$)/i.test(p))return "aistudio_build_app";
        return "aistudio_prompts";
      }
      if(!isSilentBridgeOnly()){
        if(typeof $e==="function"&&$e())return "gemini";
        if(typeof pr==="function"&&pr())return /^\/(?:app\/)?apps\/?$/i.test(p)?"aistudio_build_landing":"aistudio_build_app";
        if(typeof Ir==="function"&&Ir())return "aistudio_prompts";
      }
    }catch{}
    return "other";
  };
  const closestDeep=(el,sel)=>{
    let cur=el;
    for(let d=0;cur&&d<32;d++){
      if(cur.nodeType===1&&typeof cur.closest==="function"){
        try{const m=cur.closest(sel);if(m)return m;}catch{}
      }
      let nextHost=null;
      try{
        const rn=typeof cur.getRootNode==="function"?cur.getRootNode():null;
        if(rn&&(rn.host||rn.__mcpShadowHost))nextHost=rn.host||rn.__mcpShadowHost;
      }catch{}
      if(!nextHost){
        let p=cur;
        for(let k=0;p&&k<64;k++){
          if(p!==cur&&(p.host||p.__mcpShadowHost)){nextHost=p.host||p.__mcpShadowHost;break;}
          const up=p.parentNode||p.parent||null;
          if(!up){if(p.host||p.__mcpShadowHost)nextHost=p.host||p.__mcpShadowHost;break;}
          p=up;
        }
      }
      if(!nextHost||nextHost===cur)break;
      cur=nextHost;
    }
    return null;
  };
  const collectDeepNodes=(rootNode,pred,maxNodes=25000,skipSubtree=null)=>{
    const out=[];
    if(!rootNode)return out;
    const stack=[rootNode];
    const visited=new Set();
    if(!(rootNode.children||rootNode.childNodes)&&typeof rootNode.querySelectorAll==="function"){
      try{
        const seeds=rootNode.querySelectorAll('button, mat-button-toggle, mat-chip, mat-chip-row, [role="button"], [role="tab"], [role="radio"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [data-test-id], [aria-label], div, span');
        for(let i=seeds.length-1;i>=0;i--)stack.push(seeds[i]);
      }catch{}
    }
    let seen=0;
    while(stack.length>0&&seen<maxNodes){
      const cur=stack.pop();
      if(!cur||visited.has(cur))continue;
      visited.add(cur);
      if(cur!==rootNode&&cur.nodeType===1&&typeof skipSubtree==="function"){
        let pruned=!1;
        try{pruned=!!skipSubtree(cur);}catch{}
        if(pruned)continue;
      }
      seen++;
      if(cur!==rootNode&&cur.nodeType===1){
        try{if(pred(cur))out.push(cur);}catch{}
      }
      try{
        if(cur.shadowRoot){
          try{if(!cur.shadowRoot.host)cur.shadowRoot.__mcpShadowHost=cur;}catch{}
          stack.push(cur.shadowRoot);
        }
        const ch=cur.children||cur.childNodes;
        if(ch&&ch.length){for(let i=ch.length-1;i>=0;i--)stack.push(ch[i]);}
      }catch{}
    }
    return out;
  };
  const ICON_BADGE_SEL="mat-icon, svg, .material-symbols-outlined, .material-icons, .google-symbols, .badge, .beta-badge";
  const cleanNodeLabel=(el)=>{
    if(!el)return "";
    try{
      if(typeof el.querySelectorAll==="function"&&el.querySelectorAll(ICON_BADGE_SEL).length>0&&typeof el.cloneNode==="function"){
        const c=el.cloneNode(!0);
        if(c&&typeof c.querySelectorAll==="function"){
          c.querySelectorAll(ICON_BADGE_SEL).forEach(n=>{try{n.remove();}catch{}});
          return String(c.textContent||"").replace(/\s+/g," ").trim();
        }
      }
    }catch{}
    return String(el.textContent||"").replace(/\s+/g," ").trim();
  };
  const detectNativeStreamableMcp=(mode)=>{
    if(typeof window<"u"&&window.__mcpNativeStreamableMounted===!0)return !0;
    if(mode!=="gemini")return !1;
    try{
      const ds=document.documentElement&&document.documentElement.dataset;
      if(ds&&ds.mcpNativeStreamable==="1")return !0;
      const EXT_SCOPE_SEL='#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block, #harness-mcp-v6-badge, [id^="harness-mcp"]';
      const TURN_OR_NAV_SEL='user-query, model-response, nav, [role="navigation"], side-navigation-content, bard-sidenav, .gem-menu, .submenu-gem-menu, [role="menu"], [role="listbox"], .mat-mdc-menu-panel, .cdk-overlay-pane, .cdk-overlay-container';
      const isExt=(el)=>!!closestDeep(el,EXT_SCOPE_SEL);
      const isTurnOrNav=(el)=>!!closestDeep(el,TURN_OR_NAV_SEL);
      const chips=document.querySelectorAll('[data-test-id*="mcp-server"], [data-test-id*="streamable-mcp"], [aria-label*="streamable-mcp" i], [aria-label*="127.0.0.1:3008" i]');
      for(const c of chips){if(c&&c.isConnected&&!isExt(c)&&!isTurnOrNav(c))return !0;}
      const MCP_ID_RE=/mcp-server|streamable[-_ ]?(?:mcp|3008)|connected-app|mcp-chip|connector-chip/i;
      const MCP_NAME_RE=/\b(?:gemigravity|streamable[-_ ]?(?:mcp|3008)|omniroute(?:-[a-z0-9]+)?|tailebbb35|127\.0\.0\.1:3008|harness[-_ ]?mcp)\b/i;
      const hits=collectDeepNodes(document.body||document,(el)=>{
        if(!el.isConnected||isExt(el)||isTurnOrNav(el))return !1;
        const dtid=String((el.getAttribute&&el.getAttribute("data-test-id"))||"");
        const aria=String((el.getAttribute&&el.getAttribute("aria-label"))||"");
        const cls=String(el.className||"");
        if(/mcp-server|streamable-mcp/i.test(dtid)||/streamable-mcp|127\.0\.0\.1:3008/i.test(aria))return !0;
        const tag=String(el.tagName||"").toUpperCase();
        const isChipLike=MCP_ID_RE.test(dtid+" "+cls)||tag==="BUTTON"||tag==="MAT-CHIP"||tag==="MAT-CHIP-ROW"||(el.getAttribute&&/^(?:button|option|listitem)$/i.test(String(el.getAttribute("role")||"")));
        if(!isChipLike||!isVis(el))return !1;
        const lbl=cleanNodeLabel(el);
        if(lbl.length>96)return !1;
        return MCP_NAME_RE.test(dtid+" "+aria+" "+lbl);
      },25000,(el)=>isExt(el)||isTurnOrNav(el));
      if(hits.length>0)return !0;
    }catch{}
    return !1;
  };
  const isVis=(el)=>{
    if(!el||!el.isConnected||el.hidden||el.closest("[hidden]"))return!1;
    try{
      const st=window.getComputedStyle(el);
      return st.display!=="none"&&st.visibility!=="hidden"&&st.visibility!=="collapse"&&st.opacity!=="0";
    }catch{return!0}
  };
  const findStopBtn=(adapter)=>{
    const isValidStop=(b)=>!!(b&&typeof b==="object"&&b.nodeType===1&&isVis(b)&&!b.closest('#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar, mat-dialog-container, [role="dialog"], .cdk-overlay-container, header, .chat-header, [class*="chat-header"], [class*="toolbar"]'));
    try{
      if(adapter&&typeof adapter.findVisibleStopControl==="function"){
        const ctx=typeof adapter.resolveComposerContext==="function"?adapter.resolveComposerContext():null;
        const b=adapter.findVisibleStopControl((ctx&&ctx.root)||document);
        if(isValidStop(b))return b;
      }
    }catch{}
    try{
      const STOP_RE=/\bstop(?:\s+(?:generating|response|answer|research))?\b|\bcancel\s+(?:generating|response|answer|research)\b|停止(?:生成|回答|研究)?|取消生成/i;
      const cands=document.querySelectorAll('button.stop-button, button.stop-generating, button[aria-label*="Stop" i], button[aria-label*="停止" i], button[aria-label*="Cancel generating" i], button[aria-label*="取消生成" i], [data-test-id*="stop"]');
      for(const b of cands){
        if(!isValidStop(b))continue;
        const lbl=((b.getAttribute("aria-label")||"")+" "+(b.textContent||"")).trim();
        if(STOP_RE.test(lbl)||b.classList.contains("stop-button")||b.classList.contains("stop-generating"))return b;
      }
    }catch{}
    return null;
  };
  const extractImmersivePanel=(mode)=>{
    if(mode!=="gemini")return {hasImmersivePanel:!1,immersiveTitle:"",immersiveText:"",isCode:!1};
    const isExt=(el)=>!!(el&&el.closest('#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, mat-dialog-container, [role="dialog"]'));
    const readCleanPanel=(el)=>{
      try{
        const body=el.querySelector('message-content, .markdown-main-panel, .markdown, [class*="markdown"], .ProseMirror, .cm-content, article')||el;
        const clone=body.cloneNode(!0);
        clone.querySelectorAll('.cdk-visually-hidden, .visually-hidden, .sr-only, [aria-hidden="true"], button, mat-icon, svg, script, style, nav, [class*="toolbar"], [class*="action-bar"], #mcp-button-wrapper, #mcp-popover-container').forEach(n=>n.remove());
        clone.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr,pre,blockquote,br,div').forEach(n=>{
          if(n.tagName==="BR")n.replaceWith(document.createTextNode("\n"));
          else if(/^(?:H[1-6]|P|LI|TR|PRE|BLOCKQUOTE)$/.test(n.tagName)){
            n.appendChild(document.createTextNode("\n"));
          }
        });
        return String(clone.textContent||"").replace(/\r\n/g,"\n").replace(/[ \t]+\n/g,"\n").replace(/\n{3,}/g,"\n\n").trim();
      }catch{
        return String(el.innerText||el.textContent||"").trim();
      }
    };
    const sels=[
      'deep-research-immersive-panel',
      'immersive-panel',
      'extended-response-panel',
      'code-immersive-panel',
      '.immersive-editor',
      '.canvas-container',
      '[data-test-id*="immersive-panel"]',
      '[data-test-id*="deep-research-panel"]',
      '[data-test-id*="canvas"]',
      '[class*="immersive-panel"]',
      '[class*="deep-research-panel"]',
      '.cm-content'
    ];
    let bestEl=null,bestTxt="",bestIsCode=!1;
    for(const sel of sels){
      let list=[];
      try{list=Array.from(document.querySelectorAll(sel));}catch{}
      for(const el of list){
        if(!isVis(el)||isExt(el))continue;
        const txt=readCleanPanel(el);
        if(txt.length>bestTxt.length&&txt.length>=20){
          bestEl=el;bestTxt=txt;
          bestIsCode=sel==='code-immersive-panel'||sel==='.cm-content'||!!el.querySelector('.cm-content, code-editor');
        }
      }
    }
    if(!bestEl&&typeof window!=="undefined"&&window.innerWidth>0){
      try{
        const cands=Array.from(document.querySelectorAll('article, section, [role="complementary"], [class*="immersive"], [class*="panel"], [class*="report"], [class*="document"]'));
        for(const el of cands){
          if(!isVis(el)||isExt(el)||el.closest('chat-window, user-query, model-response, ms-code-assistant-chat'))continue;
          const r=typeof el.getBoundingClientRect==="function"?el.getBoundingClientRect():null;
          if(!r||r.width<240||r.height<240||r.left<window.innerWidth*0.30)continue;
          const txt=readCleanPanel(el);
          if(txt.length>=400&&txt.length>bestTxt.length){
            bestEl=el;bestTxt=txt;bestIsCode=!1;
          }
        }
      }catch{}
    }
    if(!bestEl||!bestTxt)return {hasImmersivePanel:!1,immersiveTitle:"",immersiveText:"",isCode:!1};
    let title="";
    try{
      const h=bestEl.querySelector('h1, h2, [class*="title"], header');
      if(h)title=String(h.textContent||"").replace(/\s+/g," ").trim().slice(0,120);
    }catch{}
    if(!title)title=bestTxt.split("\n")[0].slice(0,120);
    return {hasImmersivePanel:!0,immersiveTitle:title,immersiveText:bestTxt,isCode:bestIsCode};
  };
  const getChatRoot=()=>{
    try{
      return document.querySelector("ms-code-assistant-chat, ms-autoscroll-container, chat-window, main")||document;
    }catch{return document}
  };
  const getLastBoundary=(root)=>{
    const boundaries=Array.from(root.querySelectorAll('.function-result-container, [data-turn-role="user"], user-query, .user-prompt-container')).filter(el=>el.isConnected);
    const results=boundaries.filter(el=>el.classList.contains("function-result-container"));
    return {lastBoundary:boundaries.length?boundaries[boundaries.length-1]:null,resultCount:results.length};
  };
  const isAfter=(el,lb)=>{
    if(!lb)return!0;
    if(el===lb)return!1;
    return (lb.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING)!==0;
  };
  const CLEAN_SKIP_SELECTOR='.cdk-visually-hidden, .visually-hidden, .sr-only, [aria-hidden="true"], model-thoughts, .model-thoughts, .thought-container, .thoughts-container, .thinking-container, .response-footer, .follow-up-suggestions, .suggested-prompts, .suggestions-container, [data-test-id*="follow-up"], [data-test-id*="suggestion"], [class*="suggestion-"], [class*="follow-up"], [class*="next-step"], .function-block, .function-results-panel, .function-result-container, #mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, script, style, mat-icon, svg, button';
  const CLEAN_SKIP_TAGS=new Set(["SCRIPT","STYLE","MAT-ICON","SVG","BUTTON","MODEL-THOUGHTS"]);
  const CLEAN_BLOCK_TAGS=new Set(["P","DIV","LI","TR","PRE","BLOCKQUOTE","H1","H2","H3","H4","H5","H6","SECTION","ARTICLE"]);
  const extractCleanTextWindowed=(root,hardCap)=>{
    if(!root)return {text:"",totalLen:0};
    // P0-3: Zero-cloneNode streaming DFS with bounded head + sliding tail ring buffer.
    // Traverses the ENTIRE turn subtree (up to 2.4M chars / 60K nodes safety ceiling) so >64KB replies NEVER lose
    // their true tail or terminal [[SUPERVISOR_DONE]] sentinel, while keeping allocated string memory <= hardCap.
    const cap=Math.max(4096,hardCap||64000);
    const headCap=Math.ceil(cap*0.4);
    const tailCap=Math.max(2048,cap-headCap);
    const headOut=[];
    let headLen=0;
    const tailQ=[];
    let tailStart=0;
    let tailLen=0;
    let totalLen=0;
    let visitedNodes=0;
    let lastEndedNewline=!0;
    const MAX_SCAN_CHARS=2400000;
    const MAX_SCAN_NODES=60000;
    const pushChunk=(s)=>{
      if(!s)return;
      const sl=s.length;
      totalLen+=sl;
      lastEndedNewline=s.charCodeAt(sl-1)===10;
      if(headLen<headCap){
        const rem=headCap-headLen;
        if(sl<=rem){
          headOut.push(s);
          headLen+=sl;
          return;
        }
        headOut.push(s.slice(0,rem));
        headLen+=rem;
        const rest=s.slice(rem);
        tailQ.push(rest);
        tailLen+=rest.length;
      }else{
        tailQ.push(s);
        tailLen+=sl;
      }
      while(tailLen>tailCap&&tailStart<tailQ.length){
        const first=tailQ[tailStart];
        if(tailLen-first.length>=tailCap){
          tailLen-=first.length;
          tailQ[tailStart]="";
          tailStart++;
        }else{
          const drop=tailLen-tailCap;
          tailQ[tailStart]=first.slice(drop);
          tailLen-=drop;
          break;
        }
      }
      if(tailStart>256&&tailStart*2>=tailQ.length){
        tailQ.splice(0,tailStart);
        tailStart=0;
      }
    };
    const walk=(el)=>{
      if(!el||totalLen>=MAX_SCAN_CHARS||visitedNodes>=MAX_SCAN_NODES)return;
      visitedNodes++;
      const nt=el.nodeType;
      if(nt===3){
        if(el.nodeValue)pushChunk(el.nodeValue);
        return;
      }
      if(nt===1){
        const tag=String(el.tagName||"").toUpperCase();
        if(el!==root){
          if(CLEAN_SKIP_TAGS.has(tag))return;
          try{if(typeof el.matches==="function"&&el.matches(CLEAN_SKIP_SELECTOR))return;}catch{}
        }
        if(tag==="BR"){
          pushChunk("\n");
          return;
        }
        const kids=el.childNodes;
        if(kids&&kids.length){
          for(let i=0;i<kids.length&&totalLen<MAX_SCAN_CHARS&&visitedNodes<MAX_SCAN_NODES;i++)walk(kids[i]);
          if(el!==root&&CLEAN_BLOCK_TAGS.has(tag)&&!lastEndedNewline)pushChunk("\n");
          return;
        }
      }
      if(el===root&&typeof el.textContent==="string"){
        pushChunk(el.textContent);
      }
    };
    walk(root);
    const headStr=headOut.join("");
    const tailStr=tailStart>0?tailQ.slice(tailStart).join(""):tailQ.join("");
    if(totalLen<=headStr.length+tailStr.length){
      return {text:headStr+tailStr,totalLen};
    }
    return {text:headStr+"\n"+tailStr,totalLen};
  };
  const extractCleanTextNoClone=(root,hardCap)=>extractCleanTextWindowed(root,hardCap).text;
  const cleanNodeText=(node,maxLen,mode)=>{
    try{
      const effMax=Math.max(256,Number(maxLen)||1800);
      const hasRealTree=node&&node.childNodes&&typeof node.childNodes.length==="number"&&node.childNodes.length>0;
      let rawText="";
      let origTotalLen=0;
      if(hasRealTree){
        const winRes=extractCleanTextWindowed(node,Math.max(effMax*4,64000));
        rawText=winRes.text;
        origTotalLen=winRes.totalLen;
      }else if(node&&typeof node.cloneNode==="function"){
        const clone=node.cloneNode(!0);
        if(typeof clone.querySelectorAll==="function"){
          clone.querySelectorAll(CLEAN_SKIP_SELECTOR).forEach(n=>n.remove());
        }
        rawText=String(clone.textContent||"");
        origTotalLen=rawText.length;
      }else{
        rawText=String((node&&node.textContent)||"");
        origTotalLen=rawText.length;
      }
      let raw=String(rawText.replace(/<function_result\b[\s\S]*?<\/function_result>/gi,"").replace(/<function_result\b[\s\S]*$/gi,"").replace(/\r\n/g,"\n").replace(/[ \t]+\n/g,"\n").replace(/\n{3,}/g,"\n\n")).trim();
      if(mode==="gemini"){
        raw=raw.replace(/^(?:Gemini\s*(?:说|said)\s*)+/i,"").replace(/(?:\s*[^\n。！？.!?]{0,24}(?:您可以继续|您还可以|接下来您可以)[：:]\s*|\s*[^\n.!?]{0,30}You can continue[：:]\s*)$/i,"").trim();
      }
      const trueLen=Math.max(raw.length,origTotalLen>rawText.length?(origTotalLen-(rawText.length-raw.length)):raw.length);
      if(raw.length<=effMax&&trueLen<=effMax)return raw;
      return raw.slice(0,Math.floor(effMax*0.35))+"\n...[truncated "+Math.max(1,trueLen-effMax)+" chars]...\n"+raw.slice(-Math.floor(effMax*0.6));
    }catch{return ""}
  };
  const getParentOrShadowHost=(node)=>{
    if(!node)return null;
    if(node.parentElement)return node.parentElement;
    if(node.parentNode)return node.parentNode.host||node.parentNode;
    if(typeof node.getRootNode==="function"){
      try{const r=node.getRootNode();if(r&&r!==node&&r.host)return r.host;}catch{}
    }
    return null;
  };
  const collectTurns=(root,mode,maxTurns,lastAssistantMaxLen)=>{
    let rawNodes=[];
    try{
      if(mode==="gemini"){
        rawNodes=Array.from(root.querySelectorAll("user-query, model-response"));
      }else if(mode.startsWith("aistudio_build")){
        rawNodes=Array.from(root.querySelectorAll(".bubble"));
        if(rawNodes.length===0)rawNodes=Array.from(root.querySelectorAll("[data-turn-role]"));
        if(rawNodes.length===0)rawNodes=Array.from(root.querySelectorAll("ms-chat-turn, ms-turn"));
        if(rawNodes.length===0)rawNodes=Array.from(root.querySelectorAll('ms-prompt-chunk, .chat-turn-container, .turn-container, [class*="user-turn"], [class*="model-turn"]'));
      }else{
        rawNodes=Array.from(root.querySelectorAll("[data-turn-role]"));
        if(rawNodes.length===0)rawNodes=Array.from(root.querySelectorAll("ms-chat-turn, ms-turn"));
        if(rawNodes.length===0)rawNodes=Array.from(root.querySelectorAll('ms-prompt-chunk, .chat-turn-container, .turn-container, [class*="user-turn"], [class*="model-turn"]'));
      }
    }catch{}
    // W4-1 + P2-3: O(N) ancestor-set de-nesting across ShadowRoot `.host` with per-node `.contains()` fallback
    const rawSet=new Set(rawNodes);
    const nodes=[];
    for(const n of rawNodes){
      if(!n||!n.isConnected)continue;
      if(n.closest&&n.closest("#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar"))continue;
      const firstAnc=getParentOrShadowHost(n);
      if(firstAnc){
        let nested=!1,cur=firstAnc;
        while(cur){
          if(rawSet.has(cur)){nested=!0;break;}
          cur=getParentOrShadowHost(cur);
        }
        if(nested)continue;
      }else if(rawNodes.some(p=>p!==n&&typeof p.contains==="function"&&p.contains(n))){
        continue;
      }
      nodes.push(n);
    }
    const turns=[];
    let lastAssistantNode=null;
    const slice=nodes.slice(-Math.max(1,maxTurns||3));
    const finalMaxLen=Math.max(12000,Number(lastAssistantMaxLen)||12000);
    for(let i=0;i<slice.length;i++){
      const n=slice[i];
      const tag=(n.tagName||"").toLowerCase();
      const roleAttr=(n.getAttribute("data-turn-role")||"").toLowerCase();
      const cls=String(n.className||"").toLowerCase();
      const isBubble=n.classList&&n.classList.contains("bubble");
      const rawTurnTxt=String(n.textContent||"").trim();
      const probeClean=cleanNodeText(n,1800,mode);
      const isPureToolResultTurn=probeClean.length===0&&(!!(n.querySelector&&n.querySelector(".function-result-container, .function-result-success"))||/^<function_result\b/i.test(rawTurnTxt));
      const isUser=(isBubble
        ? n.classList.contains("user")
        : (tag==="user-query"||roleAttr==="user"||cls.includes("user-turn")||cls.includes("user-prompt")||n.classList.contains("function-result-container")))||isPureToolResultTurn;
      const role=isUser?"user":"assistant";
      if(role==="assistant")lastAssistantNode=n;
      const isLast=i===slice.length-1;
      const text=role==="assistant"&&isLast?cleanNodeText(n,finalMaxLen,mode):probeClean;
      const blocks=Array.from(n.querySelectorAll(".function-block")).filter(b=>!b.closest(".function-results-panel")).map(b=>{
        const fn=(b.querySelector(".function-name, .function-block-title")?.textContent||"").trim().slice(0,80);
        const st=b.classList.contains("exec-running")?"running":b.classList.contains("exec-success")?"success":b.classList.contains("exec-error")?"error":"pending";
        return {name:fn||"tool",status:st};
      });
      turns.push({role,text,toolBlocks:blocks});
    }
    return {totalTurnNodes:nodes.length,recentTurns:turns,allTurnNodes:nodes,lastAssistantNode};
  };
  const readServerTokenUsage=(mode,turnCount)=>{
    if(!mode||(!mode.startsWith("aistudio_build")&&mode!=="gemini")||turnCount<=0)return null;
    try{
      const raw=document.documentElement&&document.documentElement.dataset?document.documentElement.dataset.mcpTokenUsage:"";
      if(!raw)return null;
      const obj=JSON.parse(raw);
      if(!obj||typeof obj.promptTokens!=="number"||!Number.isFinite(obj.promptTokens)||obj.promptTokens<=0)return null;
      const m=String(location.pathname||"").match(/\/(?:app\/)?apps\/([^/?#]+)/i);
      const curApp=m?m[1]:"";
      if(obj.appletId&&curApp&&obj.appletId!==curApp)return null;
      return {
        contextTokens:Math.round(obj.promptTokens),
        contextUncachedTokens:typeof obj.uncachedInputTokens==="number"?Math.round(obj.uncachedInputTokens):null,
        contextCachedTokens:typeof obj.cachedInputTokens==="number"?Math.round(obj.cachedInputTokens):null,
        contextOutputTokens:typeof obj.outputTokens==="number"?Math.round(obj.outputTokens):null,
        contextModel:String(obj.model||""),
        contextTokenSource:"aistudio_server_rpc",
        contextTokenRpc:String(obj.rpc||""),
        contextTokenTs:Number(obj.ts||0),
        contextRpcStale:!!obj.stale
      };
    }catch{return null;}
  };
  const readUiSelectedModel=(mode)=>{
    try{
      const ds=document.documentElement&&document.documentElement.dataset;
      if(!ds)return {uiSelectedModel:"",uiSelectedModelTs:0,liveDomModelLabel:"",modelDowngraded:!1};
      const m=String(location.pathname||"").match(/\/(?:app\/)?apps\/([^/?#]+)/i);
      const curApp=m?m[1]:"";
      const sel=String(ds.mcpSelectedModel||"").trim();
      const selTs=Number(ds.mcpSelectedModelTs||0);
      const selApp=String(ds.mcpSelectedModelApp||"").trim();
      const selValid=!!(sel&&(!selApp||!curApp||selApp===curApp));
      let stm="";
      let stmTs=0;
      const rawStm=String(ds.mcpStreamModel||"").trim();
      if(rawStm){
        if(rawStm.startsWith("{")){
          try{
            const parsed=JSON.parse(rawStm);
            if(parsed&&parsed.model&&(!parsed.appletId||!curApp||parsed.appletId===curApp)){
              stm=String(parsed.model||"").trim();
              stmTs=Number(parsed.ts||0);
            }
          }catch{}
        }else{
          stm=rawStm;
          stmTs=Number(ds.mcpStreamModelTs||0);
        }
      }
      let liveDomModelLabel="";
      let modelDowngraded=!1;
      if(mode==="gemini"){
        try{
          const isExt=(el)=>!!closestDeep(el,'#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block, #harness-mcp-v6-badge, [id^="harness-mcp"]');
          const isModePickerBtn=(b)=>{
            if(!isVis(b)||isExt(b))return !1;
            const s=(((b.getAttribute&&b.getAttribute("aria-label"))||"")+" "+(b.textContent||"")).replace(/\s+/g," ").trim().toLowerCase();
            return s.includes("打开模式选择器")||s.includes("模式选择器")||s.includes("model selector")||s.includes("mode picker")||s.includes("select model");
          };
          let btn=Array.from(document.querySelectorAll("button, [role=button]")).find(isModePickerBtn)||null;
          if(!btn){
            const deepHits=collectDeepNodes(document.body||document,(el)=>{
              const tag=String(el.tagName||"").toUpperCase();
              const role=String((el.getAttribute&&el.getAttribute("role"))||"");
              return (tag==="BUTTON"||/^button$/i.test(role))&&isModePickerBtn(el);
            },25000,isExt);
            btn=deepHits[0]||null;
          }
          if(btn){
            const cleanedLbl=cleanNodeLabel(btn);
            liveDomModelLabel=String(cleanedLbl||btn.textContent||"").replace(/\s+/g," ").trim().slice(0,80);
            const low=liveDomModelLabel.toLowerCase();
            const isStrongDom=/(?:carbon|neon|pro|thinking|代码和复杂工作|更深入的分析)/i.test(low);
            if(isStrongDom)ds.mcpObservedStrongDomModel=liveDomModelLabel;
            const isAutoOrWeak=/(?:^|[^a-z])(?:auto|fast|flash|hydrogen|helium|lite)(?:[^a-z]|$)|自动|日常帮助|快速|轻量|基础/.test(low)&&!isStrongDom;
            const prevStrong=/(?:carbon|neon|pro|thinking|代码和复杂工作|更深入的分析)/i.test(sel||stm||String(ds.mcpObservedStrongDomModel||""));
            if(isAutoOrWeak&&prevStrong){
              modelDowngraded=!0;
            }
          }
        }catch{}
      }
      if(modelDowngraded){
        return {uiSelectedModel:"gemini-auto-downgraded",uiSelectedModelTs:Date.now(),liveDomModelLabel,modelDowngraded:!0};
      }
      if(stm&&(!selValid||stmTs>=selTs))return {uiSelectedModel:stm,uiSelectedModelTs:stmTs,liveDomModelLabel,modelDowngraded:!1};
      if(selValid)return {uiSelectedModel:sel,uiSelectedModelTs:selTs,liveDomModelLabel,modelDowngraded:!1};
      return {uiSelectedModel:"",uiSelectedModelTs:0,liveDomModelLabel,modelDowngraded:!1};
    }catch{return {uiSelectedModel:"",uiSelectedModelTs:0,liveDomModelLabel:"",modelDowngraded:!1};}
  };
  const GEMINI_CHAT_MODE_RE=/^(?:对话|Chat)(?:\s*(?:模式|mode))?$/i;
  const GEMINI_TASK_MODE_RE=/^(?:任务|Tasks?|Agent|Spark)(?:\s*(?:Beta|实验|Labs|模式|mode))?$/i;
  const collectGeminiWorkModeCandidates=()=>{
    const isExt=(el)=>!!closestDeep(el,'#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block, #harness-mcp-v6-badge, [id^="harness-mcp"]');
    const isIgnoredScope=(el)=>!!closestDeep(el,'user-query, model-response, nav, [role="navigation"], side-navigation-content, bard-sidenav');
    const ROLE_RE=/^(?:button|tab|radio)$/i;
    return collectDeepNodes(document.body||document,(el)=>{
      if(!isVis(el)||isExt(el)||isIgnoredScope(el))return !1;
      const tag=String(el.tagName||"").toUpperCase();
      if(tag==="BUTTON"||tag==="MAT-BUTTON-TOGGLE")return !0;
      const role=String((el.getAttribute&&el.getAttribute("role"))||"");
      return ROLE_RE.test(role);
    },25000,(el)=>isExt(el)||isIgnoredScope(el));
  };
  const findGeminiWorkModePair=()=>{
    try{
      if(getChannelMode()!=="gemini")return null;
      const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
      const cands=collectGeminiWorkModeCandidates();
      const chatBtns=[];
      const taskBtns=[];
      for(const el of cands){
        const cleanTxt=cleanNodeLabel(el);
        const aria=norm((el.getAttribute&&el.getAttribute("aria-label"))||"");
        if((!cleanTxt||cleanTxt.length>32)&&(!aria||aria.length>40))continue;
        if((cleanTxt.length<=32&&GEMINI_CHAT_MODE_RE.test(cleanTxt))||(aria.length<=40&&GEMINI_CHAT_MODE_RE.test(aria)))chatBtns.push(el);
        else if((cleanTxt.length<=32&&GEMINI_TASK_MODE_RE.test(cleanTxt))||(aria.length<=40&&GEMINI_TASK_MODE_RE.test(aria)))taskBtns.push(el);
      }
      if(!chatBtns.length||!taskBtns.length)return null;
      const ancestors=(el)=>{
        const arr=[];
        let cur=el;
        for(let i=0;cur&&i<8;i++){arr.push(cur);cur=cur.parentElement||cur.parent||cur.host||cur.__mcpShadowHost||(cur.getRootNode&&cur.getRootNode().host)||null;}
        return arr;
      };
      const inComposer=(el)=>!!closestDeep(el,"input-area-v2, input-container, .input-area-container, .input-area, fieldset, form, .bottom-container");
      let best=null;
      for(const cb of chatBtns){
        const ca=ancestors(cb);
        for(const tb of taskBtns){
          if(cb===tb||(cb.contains&&cb.contains(tb))||(tb.contains&&tb.contains(cb)))continue;
          const ta=ancestors(tb);
          let dist=99;
          for(let i=0;i<ca.length;i++){
            const j=ta.indexOf(ca[i]);
            if(j!==-1){dist=i+j;break;}
          }
          if(dist>12)continue;
          const score=dist-((inComposer(cb)||inComposer(tb))?3:0);
          if(!best||score<best.score)best={chatBtn:cb,taskBtn:tb,score};
        }
      }
      return best?{chatBtn:best.chatBtn,taskBtn:best.taskBtn}:null;
    }catch{return null;}
  };
  const findGeminiWorkModeDropdown=()=>{
    try{
      if(getChannelMode()!=="gemini")return null;
      const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
      const MODEL_RE=/Gemini\s*\d|\b(?:Carbon|Neon|Hydrogen|Flash|Pro|Ultra|Thinking|Fast)\b|model\s*selector/i;
      const cands=collectGeminiWorkModeCandidates();
      for(const el of cands){
        const cleanTxt=cleanNodeLabel(el);
        const aria=norm((el.getAttribute&&el.getAttribute("aria-label"))||"");
        const dtid=norm((el.getAttribute&&el.getAttribute("data-test-id"))||"");
        if(MODEL_RE.test(cleanTxt+" "+aria))continue;
        const hasPopup=!!((el.getAttribute&&(el.getAttribute("aria-haspopup")||el.getAttribute("aria-expanded")!==null))||/work-mode|mode-switch|task-mode/i.test(dtid+" "+String(el.className||"")));
        if(!hasPopup)continue;
        if(GEMINI_TASK_MODE_RE.test(cleanTxt)||/(?:当前|current).*?(?:任务|Tasks?|Agent|Spark)/i.test(aria))return {trigger:el,currentMode:"task"};
        if(GEMINI_CHAT_MODE_RE.test(cleanTxt)||/(?:当前|current).*?(?:对话|Chat)/i.test(aria))return {trigger:el,currentMode:"chat"};
      }
    }catch{}
    return null;
  };
  const isWorkModeBtnSelected=(btn)=>{
    if(!btn)return null;
    const hosts=[btn];
    try{
      const wrap=closestDeep(btn,'mat-button-toggle, gem-segmented-button, [role="tab"], [role="radio"]');
      if(wrap&&wrap!==btn)hosts.push(wrap);
    }catch{}
    for(const h of hosts){
      for(const attr of ["aria-pressed","aria-selected","aria-checked","data-selected","data-active"]){
        const v=h.getAttribute&&h.getAttribute(attr);
        if(v==="true")return !0;
        if(v==="false")return !1;
      }
    }
    try{
      const inp=btn.querySelector&&btn.querySelector('input[type="radio"], input[type="checkbox"]');
      if(inp&&typeof inp.checked==="boolean")return inp.checked;
    }catch{}
    const cls=String(btn.className||"")+" "+String((hosts[1]&&hosts[1].className)||"");
    if(/(?:^|[\s_-])(?:selected|is-selected|active|checked|mat-button-toggle-checked|mdc-tab--active|gem-segmented-button-selected)(?:$|[\s_-])/i.test(cls))return !0;
    return null;
  };
  const readGeminiWorkMode=(mode)=>{
    if(mode!=="gemini")return "";
    try{
      const pair=findGeminiWorkModePair();
      if(pair){
        const tSel=isWorkModeBtnSelected(pair.taskBtn);
        const cSel=isWorkModeBtnSelected(pair.chatBtn);
        if(tSel===!0&&cSel!==!0)return "task";
        if(cSel===!0&&tSel!==!0)return "chat";
        if(tSel===!1&&cSel===!0)return "chat";
        if(cSel===!1&&tSel===!0)return "task";
      }
      const dd=findGeminiWorkModeDropdown();
      if(dd&&dd.currentMode)return dd.currentMode;
      const ed=document.querySelector('rich-textarea .ql-editor[contenteditable="true"], rich-textarea [contenteditable="true"], div[role="textbox"][contenteditable="true"], textarea');
      const rt=(ed&&ed.closest&&ed.closest("rich-textarea"))||document.querySelector("rich-textarea");
      const ph=[
        ed&&ed.getAttribute&&ed.getAttribute("data-placeholder"),
        ed&&ed.getAttribute&&ed.getAttribute("aria-placeholder"),
        ed&&ed.getAttribute&&ed.getAttribute("placeholder"),
        ed&&ed.getAttribute&&ed.getAttribute("aria-label"),
        rt&&rt.getAttribute&&rt.getAttribute("data-placeholder"),
        rt&&rt.getAttribute&&rt.getAttribute("placeholder")
      ].filter(Boolean).join(" ");
      if(/描述任务|Describe\s+(?:a\s+)?task/i.test(ph))return "task";
      if(/问问\s*Gemini|Ask\s+Gemini/i.test(ph))return "chat";
    }catch{}
    return "";
  };
  const selectGeminiWorkMode=async(wantedRaw,opts)=>{
    const wanted=String(wantedRaw||"").trim().toLowerCase();
    if(wanted==="keep"||wanted==="none"||!wanted){
      return {ok:!0,skipped:!0,found:!1,mode:readGeminiWorkMode(getChannelMode()),changed:!1,reason:"kept_current",warning:""};
    }
    if(wanted!=="task"&&wanted!=="chat"){
      return {ok:!1,skipped:!1,found:!1,mode:readGeminiWorkMode(getChannelMode()),changed:!1,error:"invalid_gemini_mode",warning:"invalid_gemini_mode:"+wanted};
    }
    if(getChannelMode()!=="gemini"){
      return {ok:!0,skipped:!0,found:!1,mode:"",changed:!1,reason:"not_gemini_channel",warning:""};
    }
    const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
    const isExistingConv=(opts&&Number(opts.turnCount||0)>0)||/\/app\/[a-z0-9_-]{6,}/i.test(String(location.pathname||""));
    let pair=findGeminiWorkModePair();
    let dd=pair?null:findGeminiWorkModeDropdown();
    if(!pair&&!dd&&!isExistingConv&&opts&&opts.waitForMount){
      const waitMs=Math.max(200,Number(opts.waitMs||3500));
      const end=Date.now()+waitMs;
      const maxPolls=Math.ceil(waitMs/100);
      let polls=0;
      while(!pair&&!dd&&Date.now()<end&&polls++<maxPolls){
        await sleep(100);
        pair=findGeminiWorkModePair();
        dd=pair?null:findGeminiWorkModeDropdown();
      }
    }
    if(!pair&&dd){
      const beforeDd=readGeminiWorkMode("gemini")||dd.currentMode||"";
      if(beforeDd===wanted){
        return {ok:!0,skipped:!1,found:!0,mode:wanted,before:beforeDd,after:beforeDd,changed:!1,warning:""};
      }
      const isExtOverlay=(el)=>!!closestDeep(el,'#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block, #harness-mcp-v6-badge, [id^="harness-mcp"]');
      const MODE_MENU_SEL='.gem-menu, .submenu-gem-menu, [role="menu"], [role="listbox"], .mat-mdc-menu-panel, .cdk-overlay-pane';
      const getOpenModeMenus=()=>collectDeepNodes(document.body||document,(el)=>isVis(el)&&!isExtOverlay(el)&&(typeof el.matches==="function"?el.matches(MODE_MENU_SEL):!!(el.closest&&el.closest(MODE_MENU_SEL)===el)),25000,isExtOverlay);
      const dismissModeMenus=async()=>{
        for(let i=0;i<2;i++){
          const openMenus=getOpenModeMenus();
          if(!openMenus.length)break;
          for(const m of openMenus){try{m.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:!0,cancelable:!0}));}catch{}}
          try{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:!0,cancelable:!0}));}catch{}
          const bd=document.querySelector&&document.querySelector('.cdk-overlay-container .cdk-overlay-backdrop, .cdk-overlay-backdrop');
          if(bd&&isVis(bd)){try{bd.click();}catch{}}
          else if(i===1&&dd.trigger.getAttribute&&dd.trigger.getAttribute("aria-expanded")==="true"){try{dd.trigger.click();}catch{}}
          await sleep(60);
        }
      };
      const extractPrimaryModeLabel=(el)=>{
        try{
          const c=typeof el.cloneNode==="function"?el.cloneNode(!0):null;
          if(c&&typeof c.querySelectorAll==="function"){
            c.querySelectorAll('mat-icon, svg, .material-symbols-outlined, .material-icons, .google-symbols, .badge, .beta-badge, .description, .subtitle, .sublabel, .subtext, .mdc-list-item__secondary-text, [class*="description"], [class*="subtitle"], small').forEach(n=>{try{n.remove();}catch{}});
            return String(c.textContent||"").replace(/\s+/g," ").trim();
          }
        }catch{}
        return cleanNodeLabel(el);
      };
      try{dd.trigger.click();}catch{}
      const optRe=wanted==="task"?GEMINI_TASK_MODE_RE:GEMINI_CHAT_MODE_RE;
      const scanDropdownItems=()=>collectDeepNodes(document.body||document,(el)=>{
        if(el===dd.trigger||!isVis(el)||isExtOverlay(el)||el.disabled||(el.getAttribute&&el.getAttribute("aria-disabled")==="true"))return !1;
        const role=String((el.getAttribute&&el.getAttribute("role"))||"");
        const tag=String(el.tagName||"").toUpperCase();
        if(!/^(?:menuitem|menuitemradio|menuitemcheckbox|option|radio)$/i.test(role)&&tag!=="MAT-OPTION"&&!(tag==="BUTTON"&&closestDeep(el,'.gem-menu, [role="menu"], [role="listbox"], .mat-mdc-menu-panel, .cdk-overlay-pane')))return !1;
        if(el.querySelector&&el.querySelector('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], mat-option'))return !1;
        const lbl=cleanNodeLabel(el);
        const primaryLbl=extractPrimaryModeLabel(el);
        const firstLine=String(el.innerText||el.textContent||"").split(/\r?\n/).map(s=>s.trim()).find(Boolean)||"";
        const aria=String((el.getAttribute&&el.getAttribute("aria-label"))||"").replace(/\s+/g," ").trim();
        return (lbl&&optRe.test(lbl))||(primaryLbl&&optRe.test(primaryLbl))||(firstLine&&firstLine.length<=32&&optRe.test(firstLine))||(aria&&optRe.test(aria));
      },25000,isExtOverlay);
      await sleep(140);
      let menuItems=scanDropdownItems();
      for(let p=0;!menuItems.length&&p<4;p++){await sleep(80);menuItems=scanDropdownItems();}
      if(menuItems.length>0){
        try{menuItems[0].click();}catch{}
        await sleep(160);
        let afterDd=readGeminiWorkMode("gemini");
        for(let p=0;afterDd!==wanted&&p<6;p++){await sleep(80);afterDd=readGeminiWorkMode("gemini");}
        if(afterDd===wanted){
          await dismissModeMenus();
          return {ok:!0,skipped:!1,found:!0,mode:wanted,before:beforeDd,after:afterDd,changed:!0,warning:""};
        }
      }
      await dismissModeMenus();
      const afterFail=readGeminiWorkMode("gemini");
      return {ok:!1,skipped:!1,found:!0,mode:afterFail,before:beforeDd,after:afterFail,changed:!1,error:"gemini_work_mode_switch_failed",warning:"gemini_work_mode_switch_failed"};
    }
    if(!pair){
      const cur=readGeminiWorkMode("gemini");
      if(isExistingConv){
        return {ok:!0,skipped:!0,found:!1,mode:cur,before:cur,after:cur,changed:!1,reason:"conversation_already_started",warning:""};
      }
      if(cur===wanted){
        return {ok:!0,skipped:!1,found:!0,mode:wanted,before:cur,after:cur,changed:!1,warning:""};
      }
      const diagHits=[];
      try{
        const allNodes=collectDeepNodes(document.body||document,(el)=>{
          const raw=String((el.textContent||"")+" "+((el.getAttribute&&el.getAttribute("aria-label"))||"")).replace(/\s+/g," ").trim();
          return raw.length>0&&raw.length<=60&&/(?:对话|任务|\bChat\b|\bTasks?\b)/i.test(raw);
        },25000,null);
        for(const el of allNodes.slice(0,25)){
          const chain=[];
          let p=el;
          for(let k=0;p&&k<6;k++){
            chain.push(String(p.tagName||p.nodeName||"")+(p.getAttribute&&p.getAttribute("role")?("[role="+p.getAttribute("role")+"]"):"")+(p.className&&typeof p.className==="string"?("."+p.className.trim().split(/\s+/).slice(0,2).join(".")):""));
            p=p.parentElement||p.parent||p.host||(p.getRootNode&&p.getRootNode().host)||null;
          }
          diagHits.push({
            tag:String(el.tagName||""),
            role:String((el.getAttribute&&el.getAttribute("role"))||""),
            aria:String((el.getAttribute&&el.getAttribute("aria-label"))||""),
            raw:String(el.textContent||"").replace(/\s+/g," ").trim().slice(0,50),
            clean:cleanNodeLabel(el).slice(0,50),
            vis:isVis(el),
            ignored:!!closestDeep(el,'user-query, model-response, nav, [role="navigation"], side-navigation-content, bard-sidenav'),
            chain:chain.join(" < ")
          });
        }
      }catch{}
      return {ok:!1,skipped:!1,found:!1,mode:cur,before:cur,after:cur,changed:!1,error:"gemini_work_mode_toggle_not_found",warning:"gemini_work_mode_toggle_not_found",workModeDiagnostics:{totalNodes:document.getElementsByTagName("*").length,hits:diagHits}};
    }
    const before=readGeminiWorkMode("gemini");
    if(before===wanted){
      return {ok:!0,skipped:!1,found:!0,mode:wanted,before,after:before,changed:!1,warning:""};
    }
    const targetBtn=wanted==="task"?pair.taskBtn:pair.chatBtn;
    if(targetBtn.disabled||(targetBtn.getAttribute&&targetBtn.getAttribute("aria-disabled")==="true")){
      return {ok:!1,skipped:!1,found:!0,mode:before,before,after:before,changed:!1,error:"gemini_work_mode_button_disabled",warning:"gemini_work_mode_button_disabled"};
    }
    const fireClick=(el)=>{
      try{if(typeof el.focus==="function")el.focus();}catch{}
      try{if(typeof PointerEvent==="function")el.dispatchEvent(new PointerEvent("pointerdown",{bubbles:!0,cancelable:!0,composed:!0,button:0}));}catch{}
      try{if(typeof MouseEvent==="function"){el.dispatchEvent(new MouseEvent("mousedown",{bubbles:!0,cancelable:!0,composed:!0,button:0}));el.dispatchEvent(new MouseEvent("mouseup",{bubbles:!0,cancelable:!0,composed:!0,button:0}));}}catch{}
      try{el.click();}catch{}
    };
    try{targetBtn.click();}catch{}
    await sleep(180);
    let after=readGeminiWorkMode("gemini");
    if(after!==wanted){
      fireClick(targetBtn);
      const end=Date.now()+2000;
      let verifyPolls=0;
      while(Date.now()<end&&verifyPolls++<20){
        after=readGeminiWorkMode("gemini");
        if(after===wanted)break;
        await sleep(100);
      }
    }
    if(after===wanted){
      await sleep(120);
      return {ok:!0,skipped:!1,found:!0,mode:wanted,before,after,changed:!0,warning:""};
    }
    return {ok:!1,skipped:!1,found:!0,mode:after,before,after,changed:!1,error:"gemini_work_mode_switch_failed",warning:"gemini_work_mode_switch_failed"};
  };
  const collectContextStats=(nodes,includeText)=>{
    let totalChars=0;
    let hash=2166136261;
    const parts=[];
    const maxChars=1500000;
    for(const n of (nodes||[])){
      let t="";
      try{t=String(n.textContent||n.innerText||"");}catch{}
      if(!t)continue;
      totalChars+=t.length;
      const step=t.length>4000?Math.ceil(t.length/4000):1;
      for(let i=0;i<t.length;i+=step){
        hash^=t.charCodeAt(i);
        hash=Math.imul(hash,16777619)>>>0;
      }
      if(includeText&&parts.length<2000){
        const rem=maxChars-parts.reduce((a,b)=>a+b.length,0);
        if(rem>0)parts.push(t.length<=rem?t:t.slice(0,rem));
      }
    }
    hash^=totalChars;
    hash=Math.imul(hash,16777619)>>>0;
    const out={contextTextChars:totalChars,contextTextHash:totalChars>0?(totalChars.toString(16)+"-"+hash.toString(16)):""};
    if(includeText)out.contextText=parts.join("\n\n");
    return out;
  };
  const parseSentinel=(text)=>{
    const _isObj=!!(text&&typeof text==="object"),rawNode=_isObj?text.rawNode:null,mode=_isObj?text.mode:"",_txt=_isObj?text.text:text;
  const extractRawSentinelText=(node,mode)=>{
    if(!node||typeof node.cloneNode!=="function")return "";
    try{
      const clone=node.cloneNode(!0);
      if(typeof clone.querySelectorAll==="function")clone.querySelectorAll('.cdk-visually-hidden, .visually-hidden, .sr-only, [aria-hidden="true"], [hidden], model-thoughts, .model-thoughts, .thought-container, .thoughts-container, .thinking-container, .response-footer, .follow-up-suggestions, .suggested-prompts, .suggestions-container, [data-test-id*="follow-up"], [data-test-id*="suggestion"], [class*="suggestion-"], [class*="follow-up"], [class*="next-step"], .function-block, .function-results-panel, .function-result-container, #mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, script, style, mat-icon, svg, button').forEach(n=>n.remove());
      let raw=String((clone.textContent||"").replace(/<function_result\b[\s\S]*?<\/function_result>/gi," ").replace(/<function_result\b[\s\S]*$/gi," ").replace(/\r\n/g,"\n"));
      if(mode==="gemini")raw=raw.replace(/(?:\s*[^\n。！？.!?]{0,24}(?:您可以继续|您还可以|接下来您可以)[：:]\s*|\s*[^\n.!?]{0,30}You can continue[：:]\s*)$/i,"");
      return raw.trim();
    }catch{return "";}
  };

    const rawDom=rawNode?extractRawSentinelText(rawNode,mode):"";
    const raw=rawDom||String(_txt||"");
    if(!raw)return {sentinel:null,sentinelReason:""};
    let cleaned=raw.replace(/<function_result\b[\s\S]*?<\/function_result>/gi," ");
    cleaned=cleaned.replace(/\n\s*(?:后续可用操作|Suggested\s+follow-?ups?)[\s\S]{0,400}$/i,"");
    cleaned=cleaned.replace(/```[\s\S]*?```/g," ").replace(/`[^`\n]+`/g," ");
    const tail=cleaned.slice(-2048);
    // Match standalone-line sentinels OR tail-anchored inline sentinels (e.g. "...完成。[[SUPERVISOR_DONE]]")
    const bm=tail.match(/(?:^|\r?\n)\s*\[\[SUPERVISOR_BLOCKED(?::\s*([^\]]+))?\]\]\s*(?:\r?\n|$)/)||tail.match(/(?:[。！？.!?；;：:\)）\s])\[\[SUPERVISOR_BLOCKED(?::\s*([^\]]+))?\]\]\s*$/);
    if(bm)return {sentinel:"BLOCKED",sentinelReason:(bm[1]||"").trim()};
    if(/(?:^|\r?\n)\s*\[\[SUPERVISOR_DONE\]\]\s*(?:\r?\n|$)/.test(tail)||/(?:[。！？.!?；;：:\)）\s])\[\[SUPERVISOR_DONE\]\]\s*$/.test(tail))return {sentinel:"DONE",sentinelReason:""};
    return {sentinel:null,sentinelReason:""};
  };
  const readDraft=(adapter)=>{
    try{
      if(!isSilentBridgeOnly()&&(getChannelMode().startsWith("aistudio_build")||(typeof pr==="function"&&pr()))&&typeof xa==="function"){
        const ae=xa();
        if(ae){
          const av=String("value" in ae?ae.value:(ae.innerText||ae.textContent||""));
          if(av)return av;
        }
      }
    }catch{}
    try{
      if(adapter&&typeof adapter.captureComposerSnapshot==="function"){
        const snap=adapter.captureComposerSnapshot();
        if(snap&&typeof snap.draft==="string"&&snap.draft)return snap.draft;
      }
    }catch{}
    try{
      const el=document.querySelector('ms-applet-generator-form ms-autocomplete-textarea [role="textbox"][contenteditable], ms-applet-generator-form [role="textbox"][contenteditable], ms-code-assistant-chat [role="textbox"][contenteditable], ms-code-assistant-chat textarea, ms-applet-generator-form textarea, rich-textarea [contenteditable="true"], [role="textbox"][contenteditable="true"], textarea');
      if(el)return String("value" in el?el.value:(el.innerText||el.textContent||""));
    }catch{}
    return "";
  };
  const parseGeminiUsagePage=(mode)=>{
    if(mode!=="gemini")return null;
    try{
      const pn=String(location.pathname||"").toLowerCase();
      if(!/^\/(?:usage|settings)(?:\/|$)/.test(pn))return null;
      const bodyTxt=String((document.body&&(document.body.innerText||document.body.textContent))||"").replace(/\r\n/g,"\n");
      if(!bodyTxt||bodyTxt.length<12)return null;
      // v1.4.13: real /usage DOM has no "5 小时" label and puts a newline between "每周限额" and "已使用 35%" —
      // old regexes missed both and fell back to "first two % on the page" (wrong, e.g. 100/100).
      // New order: label -> first % within a window; then "已使用 X%" order; then any % (last resort).
      const norm=bodyTxt.replace(/\u00a0/g," ");
      const pctFromSeg=(seg)=>{
        const m=seg.match(/(\d{1,3})\s*%/); if(!m)return null;
        const v=Number(m[1]); return Number.isFinite(v)&&v>=0&&v<=100?v:null;
      };
      const pctAfterLabel=(re,span)=>{
        const m=norm.match(re); if(!m)return null;
        return pctFromSeg(norm.slice(m.index,m.index+(span||260)));
      };
      const resetAfterLabel=(re,span)=>{
        const m=norm.match(re); if(!m)return "";
        const seg=norm.slice(m.index,m.index+(span||260));
        const r=seg.match(/(?:重置(?:时间)?\s*[：:]|resets?\s*(?:at|in|on)?\s*[:：]?)\s*([^\n]{2,32})/i);
        return r?String(r[1]||"").trim():"";
      };
      const L5=/(?:当前用量|5\s*(?:小时|h(?:our)?s?)|短期|short[- ]?term)/i;
      const LW=/(?:每\s*周|周\s*(?:上限|限额|用量)|weekly)/i;
      let fiveHourPct=pctAfterLabel(L5,260);
      let weeklyPct=pctAfterLabel(LW,260);
      if(fiveHourPct===null||weeklyPct===null){
        const usedPcts=Array.from(norm.matchAll(/已使用\s*(\d{1,3})\s*%/g)).map(m=>Number(m[1])).filter(v=>Number.isFinite(v)&&v>=0&&v<=100);
        if(fiveHourPct===null&&usedPcts.length>=1)fiveHourPct=usedPcts[0];
        if(weeklyPct===null&&usedPcts.length>=2)weeklyPct=usedPcts[1];
      }
      if(fiveHourPct===null||weeklyPct===null){
        const allPcts=Array.from(norm.matchAll(/(\d{1,3})\s*%/g)).map(m=>Number(m[1])).filter(v=>Number.isFinite(v)&&v>=0&&v<=100);
        if(fiveHourPct===null&&allPcts.length>=1)fiveHourPct=allPcts[0];
        if(weeklyPct===null&&allPcts.length>=2)weeklyPct=allPcts[1];
      }
      if(fiveHourPct===null&&weeklyPct===null)return null;
      return {
        fiveHourPct,
        weeklyPct,
        fiveHourResetText:resetAfterLabel(L5,260),
        weeklyResetText:resetAfterLabel(LW,260),
        url:location.href,
        capturedAt:Date.now(),
        debugText:norm.replace(/\s+/g," ").trim().slice(0,300),
      };
    }catch{return null;}
  };
  const inspectNow=async(opts)=>{
    const adapter=await getAdapter();
    const mode=getChannelMode();
    const root=getChatRoot();
    const {lastBoundary,resultCount}=getLastBoundary(root);
    const wd=window.__mcpWatchdog&&typeof window.__mcpWatchdog.getStatus==="function"?window.__mcpWatchdog.getStatus():null;
    const stopBtn=findStopBtn(adapter);
    const stopVisible=!!stopBtn;
    const runningExecCards=Array.from(root.querySelectorAll(".function-block.exec-running")).filter(b=>b.isConnected).length;
    const loadingPanels=Array.from(root.querySelectorAll(".function-results-loading")).filter(isVis).length;
    const pendingExecCards=Array.from(root.querySelectorAll(".function-block")).filter(b=>{
      if(!b.isConnected||!isAfter(b,lastBoundary))return!1;
      if(b.classList.contains("exec-running")||b.classList.contains("exec-success")||b.classList.contains("exec-error"))return!1;
      const btn=b.querySelector(".execute-button");
      return!!(btn&&!btn.disabled&&isVis(btn));
    }).length;
    const pendingInsertButtons=Array.from(root.querySelectorAll(".insert-result-button")).filter(b=>{
      return b.isConnected&&isAfter(b,lastBoundary)&&!b.disabled&&!b.classList.contains("insert-success")&&isVis(b);
    }).length;
    const draft=readDraft(adapter);
    const chipList=getExtChips();
    const _isRealToolResultText=(txt)=>{
      if(typeof window<"u"&&window.__mcpWatchdog&&typeof window.__mcpWatchdog.hasStructuredToolResult==="function"){
        return window.__mcpWatchdog.hasStructuredToolResult(txt);
      }
      const s=String(txt||"");
      return /<function_result\s+[^>]*call_id\s*=/i.test(s);
    };
    const composerHasResult=_isRealToolResultText(draft)||chipList.some(c=>c&&(c.source==="tool-result"||(c.source!=="instructions"&&_isRealToolResultText(c.text))));
    const hasInstructionsChip=chipList.some(c=>c&&c.source==="instructions");
    const busy=!!(stopVisible||(wd&&wd.busy)||runningExecCards>0||loadingPanels>0||(window.__mcpExecPending||0)>0);
    let envVarRequired=!1;
    let envVarNames=[];
    if(mode.startsWith("aistudio_build")){
      try{
        const envInputs=Array.from(document.querySelectorAll('input[placeholder*="Secret value" i], input[placeholder*="secret" i], input[type="password"]')).filter(el=>isVis(el)&&!el.closest("#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar"));
        let envCard=null;
        for(const inp of envInputs){
          const card=inp.closest("form, section, mat-card, .env-var-prompt, div");
          if(card){
            const ct=String(card.textContent||"");
            if(/Enter\s+your\s+environment\s+variable|输入(?:您的)?环境变量|Apply|应用/i.test(ct)){envCard=card;break;}
          }
        }
        if(!envCard){
          const cands=Array.from((root||document).querySelectorAll("div, section, form, mat-card")).filter(el=>isVis(el)&&!el.closest("#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar"));
          for(const el of cands){
            const ct=String(el.textContent||"");
            if(ct.length<=600&&/Enter\s+your\s+environment\s+variable\s+to\s+continue|输入(?:您的)?环境变量以继续/i.test(ct)){envCard=el;break;}
          }
        }
        if(envCard){
          envVarRequired=!0;
          const rawParts=[String(envCard.textContent||"")];
          try{envCard.querySelectorAll("input, textarea").forEach(inp=>{if(inp.value)rawParts.push(String(inp.value));});}catch{}
          const matches=rawParts.join(" ").match(/\b[A-Z][A-Z0-9_]{3,63}\b/g)||[];
          const stopWords=new Set(["ENTER","VALUE","SECRET","APPLY","CLOSE","CANCEL","CONTINUE","VARIABLE","ENVIRONMENT","NAME"]);
          const preferUnder=matches.filter(w=>w.includes("_")&&!stopWords.has(w));
          const fallback=matches.filter(w=>!stopWords.has(w)&&w!=="MCP");
          envVarNames=Array.from(new Set(preferUnder.length?preferUnder:fallback)).slice(0,8);
        }
      }catch{}
    }
    let quotaExhausted=!1;
    let quotaMessage="";
    let regionBlocked=!1;
    let regionMessage="";
    let hasRetryButton=!1;
    try{
      const QUOTA_CARD_RE=/reached\s+your\s+daily|daily\s+(?:google\s+ai\s+ultra\s+)?limit|link\s+(?:an?\s+)?api\s+key\s+to\s+continue|quota\s+exceeded|rate\s+limit\s+exceeded|usage\s+limit\s+resets?|limit\s+resets?\s+at|每日限额|已达到.{0,24}(?:每日)?限额|关联\s*API\s*密钥即可继续|配额已用完|额度已用完|达到使用上限|用量限额重置时间/i;
      const REGION_BLOCK_RE=/您所在的地区目前不支持|所在地区(?:目前)?不支持|当前地区不可用|暂不支持您所在的地区|not\s+(?:currently\s+)?(?:supported|available)\s+in\s+your\s+(?:region|country)|user\s+location\s+is\s+not\s+supported|available-regions/i;
      const TOOL_NOISE_RE=/<function_result|stdout_tail|stopReason|exit_code|工具结果/i;
      if(/\/docs\/available-regions(?:[/?#]|$)/i.test(String(location.pathname||""))){
        regionBlocked=!0;
        regionMessage="Redirected to /docs/available-regions";
      }
      const qScope=root||document;
      const CHAT_OR_CODE_EXCLUDE="#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar, .function-block, .function-results-panel, .function-result-container, ms-chat-turn, ms-turn, .chat-turn-container, .turn-container, .bubble, user-query, model-response, message-content, .model-response-text, pre, code";
      const sysQuotaCands=Array.from(qScope.querySelectorAll('[role="alert"], mat-snack-bar-container, .mat-mdc-snack-bar-container, [class*="quota-banner"], [class*="quota-alert"], [class*="rate-limit"], [class*="limit-banner"], [class*="upsell-banner"], [class*="api-key-banner"], .quota-exceeded-banner, .error-banner')).filter(el=>isVis(el)&&!el.closest(CHAT_OR_CODE_EXCLUDE));
      for(let i=sysQuotaCands.length-1;i>=0;i--){
        const el=sysQuotaCands[i];
        const ct=String(el.textContent||"").replace(/\s+/g," ").trim();
        if(ct.length>=12&&ct.length<=420&&!TOOL_NOISE_RE.test(ct)&&QUOTA_CARD_RE.test(ct)){
          quotaExhausted=!0;
          quotaMessage=ct.slice(0,220);
          break;
        }
      }
      let regionEl=null;
      if(!regionBlocked){
        const rCands=Array.from(qScope.querySelectorAll('[role="alert"], mat-snack-bar-container, [class*="banner"], [class*="error"], mat-card')).filter(el=>isVis(el)&&!el.closest("#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar, .function-block, .function-results-panel, .function-result-container, pre, code"));
        for(let i=rCands.length-1;i>=0;i--){
          const el=rCands[i];
          const ct=String(el.textContent||"").replace(/\s+/g," ").trim();
          if(ct.length>=8&&ct.length<=420&&!TOOL_NOISE_RE.test(ct)&&REGION_BLOCK_RE.test(ct)){
            if(!lastBoundary||isAfter(el,lastBoundary)||!!el.closest('[role="alert"], [class*="banner"], [class*="error"]')){
              regionBlocked=!0;
              regionEl=el;
              regionMessage=ct.slice(0,220);
              break;
            }
          }
        }
      }
      const retryBtns=Array.from(qScope.querySelectorAll("button, [role=button]")).filter(b=>{
        if(!isVis(b)||b.disabled||b.closest("#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar, .function-block, .function-results-panel"))return!1;
        if(lastBoundary&&!isAfter(b,lastBoundary))return!1;
        const lbl=String((b.getAttribute&&b.getAttribute("aria-label"))||b.textContent||"").replace(/\s+/g," ").trim();
        return /^(?:retry|try\s+again|重试|再试一次)$/i.test(lbl);
      });
      hasRetryButton=retryBtns.length>0;
      // Ignore historical region-block cards from earlier turns once a newer turn exists after them
      if(regionBlocked&&regionEl&&!hasRetryButton&&!/\/docs\/available-regions(?:[/?#]|$)/i.test(String(location.pathname||""))){
        const allT=collectTurns(root,mode,2).allTurnNodes||[];
        const lastTN=allT.length?allT[allT.length-1]:null;
        if(lastTN&&lastTN!==regionEl&&!lastTN.contains(regionEl)&&isAfter(lastTN,regionEl)){
          regionBlocked=!1;
          regionMessage="";
        }
      }
    }catch{}
    if(!stopVisible&&pendingInsertButtons>0&&runningExecCards===0){
      if(!window.__mcpPendingInsertSince)window.__mcpPendingInsertSince=Date.now();
    }else{
      window.__mcpPendingInsertSince=0;
    }
    const pendingInsertStuck8s=!stopVisible&&pendingInsertButtons>0&&runningExecCards===0&&window.__mcpPendingInsertSince>0&&(Date.now()-window.__mcpPendingInsertSince>8000);
    const liveExecPending=(runningExecCards>0||loadingPanels>0)?((window.__mcpExecPending||0)>0):((window.__mcpExecPending||0)>0&&pendingInsertButtons===0&&!composerHasResult);
    let state="idle";
    if(runningExecCards>0||loadingPanels>0||liveExecPending)state="tool_running";
    else if(pendingInsertStuck8s)state="idle_pending_insert";
    else if(!stopVisible&&(pendingInsertButtons>0||composerHasResult))state="waiting_insert";
    else if(busy)state="generating";
    else if(regionBlocked)state="region_blocked";
    else if(quotaExhausted)state="quota_exhausted";
    else if(envVarRequired)state="env_var_required";
    else if(pendingExecCards>0)state="plan_b_recovering";
    else if(wd&&wd.consecutiveFormatNudges>=2)state="circuit_breaker";
    else if(wd&&wd.idleNotified)state="stalled";
    const mcpProxyRequired=!isSilentBridgeOnly()&&mode!=="gemini";
    let mcpStatus=mcpProxyRequired?"unknown":"not_applicable";
    if(mcpProxyRequired){
      try{if(typeof _n<"u"&&_n&&typeof _n.getState==="function")mcpStatus=_n.getState().status||"unknown";}catch{}
    }
    let autoSettings=null;
    try{
      const st=typeof an<"u"&&an&&typeof an.getState==="function"?an.getState():null;
      const prefs=window.__mcpAutomationState||(st&&st.preferences)||null;
      autoSettings={mcpEnabled:st?st.mcpEnabled!==!1:!0,autoExecute:!!(prefs&&prefs.autoExecute),autoInsert:!!(prefs&&prefs.autoInsert),autoSubmit:!!(prefs&&prefs.autoSubmit)};
    }catch{}
    const maxTurns=opts&&opts.summaryOnly?2:Math.max(1,Math.min(12,Number(opts&&opts.recentTurns)||3));
    const fullReplyCap=opts&&opts.fullReplyMaxLen?Number(opts.fullReplyMaxLen):12000;
    const {totalTurnNodes,recentTurns,allTurnNodes,lastAssistantNode}=collectTurns(root,mode,maxTurns,fullReplyCap);
    const turnCount=Math.max(totalTurnNodes,resultCount);
    const serverTok=readServerTokenUsage(mode,turnCount);
    const uiModelInfo=readUiSelectedModel(mode);
    const ctxStats=collectContextStats(allTurnNodes,!!(opts&&opts.includeContextText));
    // P2-2: Watermarks aligned with config/harness-policy.json (enforced by test_monorepo_ssot_invariants.py)
    const SSOT_PRE_DISPATCH_TOKENS=180000;
    const CONTEXT_LIMIT_TOKENS=400000;
    const SSOT_DOM_PRE_DISPATCH=30000;
    const SSOT_DOM_MID_SOFT=45000;
    const SSOT_DOM_HARD_ROTATE=60000;
    const SSOT_HEAP_PRE_MB=850;
    const SSOT_HEAP_MID_MB=1200;
    const SSOT_HEAP_HARD_MB=1500;
    const SSOT_MANAGED_MAX_TURNS=65;
    const SSOT_BUILD_OOM_MEDIUM_TURNS=90;
    const SSOT_BUILD_OOM_HIGH_TURNS=120;
    const contextTokens=serverTok?serverTok.contextTokens:null;
    const contextHighRisk=typeof contextTokens==="number"&&contextTokens>=CONTEXT_LIMIT_TOKENS;
    const domNodes=document.getElementsByTagName("*").length;
    const jsHeapUsedMB=(typeof performance!=="undefined"&&performance&&performance.memory&&typeof performance.memory.usedJSHeapSize==="number")?Math.round(performance.memory.usedJSHeapSize/1048576):null;
    const oomRisk=((jsHeapUsedMB!==null&&jsHeapUsedMB>=SSOT_HEAP_HARD_MB)||(mode.startsWith("aistudio_build")&&(turnCount>=SSOT_BUILD_OOM_HIGH_TURNS||domNodes>=SSOT_DOM_HARD_ROTATE)))?"high":((jsHeapUsedMB!==null&&jsHeapUsedMB>=SSOT_HEAP_PRE_MB)||(mode.startsWith("aistudio_build")&&(turnCount>=SSOT_BUILD_OOM_MEDIUM_TURNS||domNodes>=SSOT_DOM_MID_SOFT||domNodes>=SSOT_DOM_PRE_DISPATCH)))?"medium":"low";
    const lastTurn=recentTurns.length?recentTurns[recentTurns.length-1]:null;
    const lastTurnRole=lastTurn?lastTurn.role:null;
    const lastAsst=[...recentTurns].reverse().find(t=>t.role==="assistant")||null;
    const lastAssistantReply=lastAsst?lastAsst.text:"";
    const {sentinel,sentinelReason}=parseSentinel({text:lastAssistantReply,rawNode:lastAssistantNode,mode});
    const imm=extractImmersivePanel(mode);
    const geminiUsageQuota=parseGeminiUsagePage(mode);
    const effStopVisible=(mode==="gemini"&&turnCount===0&&!(wd&&wd.hasSessionActivity))?!1:stopVisible;
    const effBusy=!!(effStopVisible||(wd&&wd.busy&&!(mode==="gemini"&&turnCount===0&&!wd.hasSessionActivity))||runningExecCards>0||loadingPanels>0||(window.__mcpExecPending||0)>0);
    const effState=(mode==="gemini"&&turnCount===0&&!(wd&&wd.hasSessionActivity)&&state==="generating")?"idle":state;
    if(lastTurnRole==="assistant"&&lastAssistantReply.trim().length>0){
      window.__mcpLastSubmitAt=0;
    }
    const lastSubAt=typeof window.__mcpLastSubmitAt==="number"?window.__mcpLastSubmitAt:0;
    const awaitingReplyAfterSubmit=!effBusy&&!quotaExhausted&&((turnCount>0&&lastTurnRole==="user")||(lastSubAt>0&&Date.now()-lastSubAt>=3000&&!lastAssistantReply.trim()));
    const isManagedTab=!!window.__mcpAgentManagedTab;
    const humanHighCtxAdvisory=!isManagedTab&&((typeof contextTokens==="number"&&contextTokens>=SSOT_PRE_DISPATCH_TOKENS)||turnCount>=SSOT_MANAGED_MAX_TURNS);
    const out={
      agentManaged:isManagedTab,
      human_chat_high_ctx_advisory:humanHighCtxAdvisory,
      tabEpoch:Number(window.__mcpTabEpoch||0),
      tabTurnSeq:Number(window.__mcpTabTurnSeq||0),
      nativeStreamableMcpMounted:detectNativeStreamableMcp(mode),
      awaitingReplyAfterSubmit,
      lastSubmitAt:lastSubAt,
      ok:!0,
      site:mode==="gemini"?"Gemini":(mode.startsWith("aistudio")?"AI Studio":mode),
      adapterName:(adapter&&adapter.name)||mode,
      channelMode:mode,
      url:location.href,
      title:document.title,
      ts:Date.now(),
      state:effState,
      busy:effBusy,
      stopVisible:effStopVisible,
      mcpProxyRequired,
      mcpConnected:mcpProxyRequired?(mcpStatus==="connected"):!0,
      mcpStatus,
      autoSettings,
      pendingExecCards,
      runningExecCards,
      pendingInsertButtons,
      composerHasResult,
      composerHasPeerMsg:/\[PEER_MSG\b/.test(draft),
      composerDraftLen:draft.trim().length,
      composerDraftPreview:draft.trim().slice(0,256),
      hasInstructionsChip,
      turnCount,
      toolResultCount:resultCount,
      domNodes,
      jsHeapUsedMB,
      oomRisk,
      contextTokens,
      contextUncachedTokens:serverTok?serverTok.contextUncachedTokens:null,
      contextCachedTokens:serverTok?serverTok.contextCachedTokens:null,
      contextOutputTokens:serverTok?serverTok.contextOutputTokens:null,
      contextModel:serverTok?serverTok.contextModel:(uiModelInfo.uiSelectedModel||""),
      contextTokenSource:serverTok?serverTok.contextTokenSource:null,
      contextTokenRpc:serverTok?serverTok.contextTokenRpc:"",
      contextTokenTs:serverTok?serverTok.contextTokenTs:0,
      contextRpcStale:serverTok?!!serverTok.contextRpcStale:!1,
      uiSelectedModel:uiModelInfo.uiSelectedModel,
      uiSelectedModelTs:uiModelInfo.uiSelectedModelTs,
      liveDomModelLabel:uiModelInfo.liveDomModelLabel||"",
      geminiWorkMode:readGeminiWorkMode(mode),
      modelDowngraded:!!uiModelInfo.modelDowngraded,
      regionBlocked,
      regionMessage,
      hasRetryButton,
      contextLimitTokens:CONTEXT_LIMIT_TOKENS,
      contextHighRisk,
      contextTextChars:ctxStats.contextTextChars,
      contextTextHash:ctxStats.contextTextHash,
      watchdog:wd,
      sentinel,
      sentinelReason,
      envVarRequired,
      envVarNames,
      quotaExhausted,
      quotaMessage,
      lastTurnRole,
      hasImmersivePanel:imm.hasImmersivePanel,
      immersiveTitle:imm.immersiveTitle,
      immersiveLen:imm.immersiveText.length,
      lastReplyLen:quotaExhausted?(quotaMessage.length+14):lastAssistantReply.length,
      lastReplyTail:quotaExhausted?(quotaMessage+" [daily limit]"):lastAssistantReply.slice(-300),
      fullReplyAvailable:!!(lastAssistantReply&&lastAssistantReply.length>0),
      geminiUsageQuota,
      network:(()=>{try{const r=document.documentElement&&document.documentElement.dataset&&document.documentElement.dataset.mcpNetSignal;if(!r)return null;const o=JSON.parse(r);return o&&typeof o==="object"?o:null;}catch{return null;}})()
    };
    if(!(opts&&opts.summaryOnly)||!!(opts&&opts.includeFullReply)){
      out.recentTurns=recentTurns;
      out.lastAssistantReply=lastAssistantReply;
      if(imm.hasImmersivePanel){
        out.immersiveReportText=imm.immersiveText.length<=48000?imm.immersiveText:(imm.immersiveText.slice(0,48000)+"\n...[truncated "+(imm.immersiveText.length-48000)+" chars; use web_download_media for full file]...");
      }
    }
    if(opts&&opts.includeContextText){
      out.contextText=ctxStats.contextText||"";
    }
    return out;
  };
  if(action==="inspect"){
    return await inspectNow(pl);
  }
  if(action==="read_full_reply"||action==="extract"){
    const snap=await inspectNow({recentTurns:1,includeFullReply:!0,fullReplyMaxLen:262144});
    const txt=String(snap.lastAssistantReply||"");
    return {ok:!0,source:"extension_dom_full",text:txt,length:txt.length,sentinel:snap.sentinel,network:snap.network||null};
  }
  const fireMainComposerSync=()=>{
    try{
      if(typeof window<"u"&&typeof window.dispatchEvent==="function"&&typeof CustomEvent==="function"){
        window.dispatchEvent(new CustomEvent("mcp-main-sync-composer"));
      }
    }catch{}
  };
  const collectSubmitDiagnostics=(adapter,modeHint)=>{
    const mode=modeHint||getChannelMode();
    const normS=(s)=>String(s||"").replace(/\s+/g," ").trim();
    const isExtNode=(el)=>!!(el&&el.closest&&el.closest("#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar"));
    const STOP_RE=/\b(stop|cancel)\b|停止|取消生成/i;
    let sendBtn=null;
    try{
      const q=Array.from(document.querySelectorAll('button.send-button, ms-run-button button, button[data-test-id="send-button"], button[data-testid="send-button"], button[aria-label*="Send" i], button[aria-label*="Run" i], button[aria-label*="发送"], button[type="submit"]'));
      for(const b of q){
        if(!b||!isVis(b)||isExtNode(b))continue;
        const lbl=normS(((b.getAttribute&&b.getAttribute("aria-label"))||"")+" "+(b.textContent||""));
        if(STOP_RE.test(lbl)||(b.classList&&(b.classList.contains("stop-button")||b.classList.contains("stop-generating"))))continue;
        sendBtn=b;
        break;
      }
    }catch{}
    const ariaDis=sendBtn&&sendBtn.getAttribute?String(sendBtn.getAttribute("aria-disabled")||""):"";
    const classDis=Boolean(sendBtn&&sendBtn.classList&&typeof sendBtn.classList.contains==="function"&&sendBtn.classList.contains("disabled"));
    const sendBtnEnabled=Boolean(sendBtn&&!sendBtn.disabled&&ariaDis!=="true"&&!classDis);
    let liveAnnouncerText="";
    try{
      const alerts=Array.from(document.querySelectorAll('#cdk-live-announcer-0, [id^="cdk-live-announcer"], [role="alert"], .error-message, .error-banner, .mat-mdc-snack-bar-container'));
      const parts=[];
      for(const a of alerts){
        const t=normS(a&&a.textContent);
        if(t&&!parts.includes(t))parts.push(t);
      }
      liveAnnouncerText=parts.join(" | ").slice(0,260);
    }catch{}
    let visibleModelSelect="";
    try{
      const ms=document.querySelector&&document.querySelector("#mat-select-1");
      if(ms){
        const mv=ms.querySelector&&ms.querySelector(".mat-mdc-select-value-text, .mat-mdc-select-value");
        visibleModelSelect=normS((mv&&mv.textContent)||ms.textContent||"");
      }
    }catch{}
    const uiMod=readUiSelectedModel(mode);
    return {
      channelMode:mode,
      sendButtonFound:Boolean(sendBtn),
      sendButtonEnabled:sendBtnEnabled,
      sendButtonDisabledAttr:Boolean(sendBtn&&sendBtn.disabled),
      sendButtonAriaDisabled:ariaDis,
      sendButtonLabel:sendBtn?normS(((sendBtn.getAttribute&&sendBtn.getAttribute("aria-label"))||"")+" "+(sendBtn.textContent||"")).slice(0,80):"",
      stopVisible:Boolean(findStopBtn(adapter)),
      draftLen:readDraft(adapter).trim().length,
      liveAnnouncerText,
      agentTerminatedError:/agent execution terminated due to error/i.test(liveAnnouncerText),
      visibleModelSelect,
      uiSelectedModel:(uiMod&&uiMod.uiSelectedModel)||"",
      liveDomModelLabel:(uiMod&&uiMod.liveDomModelLabel)||"",
      documentHidden:Boolean(typeof document<"u"&&document.hidden),
      visibilityState:String((typeof document<"u"&&document.visibilityState)||"visible"),
      insertDiagnostics:(adapter&&adapter._lastInsertDiagnostics)||null,
      _sendBtnRef:sendBtn
    };
  };
  const stripDiagInternal=(d)=>{
    if(!d||typeof d!=="object")return d;
    const copy={...d};
    delete copy._sendBtnRef;
    return copy;
  };
  const readLiveNetSignalSafe=()=>{
    try{
      const r=document.documentElement&&document.documentElement.dataset&&document.documentElement.dataset.mcpNetSignal;
      if(!r)return null;
      const o=JSON.parse(r);
      return o&&typeof o==="object"?o:null;
    }catch{return null;}
  };
  const evaluateBuildQuotaTripleCheck=(diag,payload)=>{
    const net=readLiveNetSignalSafe();
    const rpcMethod=String((net&&net.rpcMethod)||"");
    const isNewAppLimit=/createapplet/i.test(rpcMethod);
    const httpStatus=(net&&typeof net.httpStatus==="number")?net.httpStatus:null;
    const quotaKind=String((net&&net.quotaKind)||"").trim().toLowerCase();
    const quotaKindHit=!isNewAppLimit&&["daily","minute","plan","short","zero_limit"].includes(quotaKind);
    const http429=Boolean((!isNewAppLimit&&httpStatus===429)||quotaKindHit||(payload&&payload.backendHas429));
    const backendQuotaExhausted=Boolean(payload&&payload.backendBuildQuotaExhausted);
    const sendButtonGrey=Boolean(diag&&diag.sendButtonFound&&!diag.sendButtonEnabled);
    const confirmedExhausted=Boolean(http429&&backendQuotaExhausted&&sendButtonGrey);
    return {
      http429,
      backendQuotaExhausted,
      sendButtonGrey,
      confirmedExhausted,
      shouldForceClick:Boolean(sendButtonGrey&&!confirmedExhausted),
      httpStatus,
      quotaKind,
      backendReason:String((payload&&payload.backendBuildQuotaReason)||"")
    };
  };
  const mechanicalForceClickSendButton=async(btn,adapter,modeHint,maxClicks)=>{
    const tries=Math.max(1,Math.min(3,Number(maxClicks||2)));
    const isSubmittedNow=()=>readDraft(adapter).trim().length===0||Boolean(findStopBtn(adapter));
    let clicks=0;
    let curBtn=btn;
    const fireDirectClick=(target)=>{
      if(!target)return !1;
      try{if(typeof target.focus==="function")target.focus();}catch{}
      try{
        if(typeof PointerEvent==="function"&&typeof target.dispatchEvent==="function"){
          target.dispatchEvent(new PointerEvent("pointerdown",{bubbles:!0,cancelable:!0,composed:!0,button:0,buttons:1}));
        }
      }catch{}
      try{
        if(typeof MouseEvent==="function"&&typeof target.dispatchEvent==="function"){
          target.dispatchEvent(new MouseEvent("mousedown",{bubbles:!0,cancelable:!0,composed:!0,button:0,buttons:1}));
        }
      }catch{}
      try{
        if(typeof PointerEvent==="function"&&typeof target.dispatchEvent==="function"){
          target.dispatchEvent(new PointerEvent("pointerup",{bubbles:!0,cancelable:!0,composed:!0,button:0,buttons:0}));
        }
      }catch{}
      try{
        if(typeof MouseEvent==="function"&&typeof target.dispatchEvent==="function"){
          target.dispatchEvent(new MouseEvent("mouseup",{bubbles:!0,cancelable:!0,composed:!0,button:0,buttons:0}));
        }
      }catch{}
      try{
        if(typeof target.click==="function"){
          target.click();
          return !0;
        }
      }catch{}
      return !1;
    };
    const sendTrustedClickToBtn=async(target)=>{
      if(!target||typeof chrome>"u"||!chrome||!chrome.runtime||typeof chrome.runtime.sendMessage!=="function")return null;
      try{
        if(typeof target.scrollIntoView==="function")target.scrollIntoView({block:"nearest",inline:"nearest"});
      }catch{}
      let r=null;
      try{r=typeof target.getBoundingClientRect==="function"?target.getBoundingClientRect():null;}catch{}
      if(!r||!(r.width>0&&r.height>0))return null;
      const cx=Math.round(r.left+r.width/2);
      const cy=Math.round(r.top+r.height/2);
      let inputX=null,inputY=null;
      try{
        const inp=document.querySelector('ms-code-assistant-chat [role="textbox"][contenteditable], ms-code-assistant-chat textarea, ms-applet-generator-form [role="textbox"][contenteditable], ms-autocomplete-textarea [role="textbox"][contenteditable]');
        const ir=inp&&typeof inp.getBoundingClientRect==="function"?inp.getBoundingClientRect():null;
        if(ir&&ir.width>0&&ir.height>0){
          inputX=Math.round(ir.left+Math.min(ir.width*0.5,120));
          inputY=Math.round(ir.top+Math.min(ir.height*0.5,40));
        }
      }catch{}
      try{
        return await new Promise((resolve)=>{
          let done=!1;
          const finish=(val)=>{
            if(done)return;
            done=!0;
            try{if(typeof clearTimeout==="function")clearTimeout(timer);}catch{}
            resolve(val);
          };
          const timer=setTimeout(()=>finish({ok:!1,error:"trusted_click_timeout"}),5000);
          try{
            const msgPayload={type:"supervisor:trusted_click",x:cx,y:cy,...(inputX&&inputY?{inputX,inputY}:{})};
            const ret=chrome.runtime.sendMessage(msgPayload,(resp)=>{
              finish(resp||{ok:!1,error:"empty_resp"});
            });
            if(ret&&typeof ret.then==="function"){
              ret.then((resp)=>finish(resp||{ok:!1,error:"empty_resp"})).catch((err)=>finish({ok:!1,error:String(err)}));
            }
          }catch(err){
            finish({ok:!1,error:String(err)});
          }
        });
      }catch(err){
        return {ok:!1,error:String(err)};
      }
    };
    let lastTrustedRes=null;
    for(let i=0;i<tries;i++){
      if(i>0){
        fireMainComposerSync();
        await new Promise(r=>setTimeout(r,100));
        const fresh=collectSubmitDiagnostics(adapter,modeHint);
        if(fresh&&fresh._sendBtnRef)curBtn=fresh._sendBtnRef;
      }
      if(!curBtn)break;
      try{
        if(typeof window<"u"&&typeof window.dispatchEvent==="function"&&typeof CustomEvent==="function"){
          window.dispatchEvent(new CustomEvent("mcp-main-force-click-send"));
        }
      }catch{}
      await new Promise(r=>setTimeout(r,80));
      if(isSubmittedNow()){
        return {attempted:!0,clicks:clicks+1,succeeded:!0,via:"main_world"};
      }
      fireDirectClick(curBtn);
      clicks++;
      await new Promise(r=>setTimeout(r,180));
      if(isSubmittedNow()){
        return {attempted:!0,clicks,succeeded:!0,via:"isolated_world"};
      }
      const tcRes=await sendTrustedClickToBtn(curBtn);
      if(tcRes){
        lastTrustedRes=tcRes;
        if(tcRes.ok){
          clicks++;
          await new Promise(r=>setTimeout(r,420));
          if(isSubmittedNow()){
            return {attempted:!0,clicks,succeeded:!0,via:"chrome_debugger_trusted_click",trustedClick:tcRes};
          }
        }
      }
    }
    let mainDiag=null;
    try{
      const raw=document.documentElement&&document.documentElement.dataset&&document.documentElement.dataset.mcpForceClickDiag;
      if(raw)mainDiag=JSON.parse(raw);
    }catch{}
    return {attempted:clicks>0,clicks,succeeded:isSubmittedNow(),...(lastTrustedRes?{trustedClick:lastTrustedRes}:{}),...(mainDiag?{mainDiag}:{})};
  };
  const healBuildModelIfDisabled=async(wantedRaw,adapter,savedDraft)=>{
    const site=getChannelMode();
    if(site!=="aistudio_build_app"&&site!=="aistudio_build_landing"){return {attempted:!1,healed:!1,reason:"not_build_channel"};}
    const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
    const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
    const isExtUi=(el)=>!!(el&&el.closest&&el.closest("#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar"));
    const isActionable=(el)=>!!(el&&isVis(el)&&!el.disabled&&!isExtUi(el));
    const labelOf=(el)=>{
      if(!el)return "";
      let t=String((el.getAttribute&&el.getAttribute("aria-label"))||"");
      try{
        const ids=String((el.getAttribute&&el.getAttribute("aria-labelledby"))||"");
        if(ids&&typeof document.getElementById==="function"){
          t+=" "+ids.split(/\s+/).map(id=>{const n=document.getElementById(id);return n&&n.textContent?n.textContent:"";}).join(" ");
        }
      }catch{}
      t+=" "+String(el.textContent||"");
      return norm(t);
    };
    const clickEl=(el)=>{try{el.click();return !0;}catch{return !1;}};
    const waitFor=async(fn,ms,step)=>{
      const end=Date.now()+ms;
      let v=null;
      while(Date.now()<end){try{v=fn();}catch{}if(v)return v;await sleep(step||100);}
      try{v=fn();}catch{}
      return v||null;
    };
    const panel=()=>Array.from(document.querySelectorAll('mat-dialog-container, [role="dialog"], .mat-mdc-dialog-container, .cdk-overlay-pane, [id^="mat-mdc-dialog"], aside')).filter(isVis).find(d=>{
      const s=String(d.textContent||"").toLowerCase();
      if((s.includes("select")&&s.includes("model")&&s.includes("chat"))||s.includes("custom instructions")||s.includes("自定义指令")||s.includes("integrations"))return !0;
      return !!(d.querySelector&&d.querySelector("#mat-select-1"));
    })||null;
    const selectIn=(p)=>{
      if(p&&p.querySelectorAll){
        const sels=Array.from(p.querySelectorAll('mat-select, [role="combobox"]')).filter(isVis);
        const hit=sels.find(x=>{const s=labelOf(x).toLowerCase();return s.includes("select")&&s.includes("model")&&s.includes("chat");});
        if(hit)return hit;
        const byId=p.querySelector&&p.querySelector("#mat-select-1");
        if(byId&&isVis(byId))return byId;
      }
      const globalHit=Array.from(document.querySelectorAll('mat-select, [role="combobox"]')).filter(isVis).find(x=>{const s=labelOf(x).toLowerCase();return s.includes("select")&&s.includes("model")&&s.includes("chat");});
      if(globalHit)return globalHit;
      const byId=document.querySelector&&document.querySelector("#mat-select-1");
      if(byId&&isVis(byId))return byId;
      return null;
    };
    const findSettingsBtn=()=>Array.from(document.querySelectorAll("button, [role=button]")).filter(isActionable).find(b=>{
      const s=labelOf(b).toLowerCase();
      return s==="设置"||s==="settings"||s.indexOf("设置 ")===0||s.indexOf("settings ")===0;
    })||null;
    const readSelect=(el)=>{
      if(!el)return "";
      const v=el.querySelector&&el.querySelector(".mat-mdc-select-value-text, .mat-mdc-select-value");
      return norm((v&&v.textContent)||el.textContent||"");
    };
    const closeSettings=(selEl)=>{
      let closed=!1;
      try{
        let panelEl=panel();
        if(!panelEl&&selEl&&selEl.closest)panelEl=selEl.closest('mat-dialog-container, [role="dialog"], .mat-mdc-dialog-container, .cdk-overlay-pane, [id^="mat-mdc-dialog"], aside');
        if(panelEl&&panelEl.querySelectorAll){
          const closeBtn=Array.from(panelEl.querySelectorAll("button")).filter(b=>isVis(b)&&/关闭|close/i.test(labelOf(b)))[0]||null;
          if(closeBtn){clickEl(closeBtn);closed=!0;}
        }
        if(!closed&&typeof KeyboardEvent==="function"&&document.dispatchEvent){
          try{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:!0}));closed=!0;}catch{}
        }
      }catch{}
      return closed;
    };
    const isUnsetLabel=(txt)=>!txt||/^(?:none|无|未选择|select\b|choose\b|--)/i.test(norm(txt));
    const wantedNorm=["carbon","neon","hydrogen"].includes(String(wantedRaw||"").toLowerCase())?String(wantedRaw).toLowerCase():"carbon";
    const tierOrder=[wantedNorm,...["carbon","neon","hydrogen"].filter(x=>x!==wantedNorm)];
    const matchTierOption=(opts,tier)=>opts.find(o=>{const s=labelOf(o).toLowerCase();return s.includes(tier)&&(s.includes("gemini")||s.includes(" 4 ")||s.includes("4 "+tier)||s.includes("4"+tier));})||null;
    let p=panel();
    let sel=selectIn(p);
    let openedByUs=!1;
    let closed=!1;
    if(!sel){
      const sb=findSettingsBtn();
      if(!sb)return {attempted:!0,healed:!1,wasUnset:!1,reason:"build_settings_button_not_found"};
      clickEl(sb);
      openedByUs=!0;
      await waitFor(()=>panel()||selectIn(null),2500,100);
      p=panel();
      sel=selectIn(p);
      if(!sel&&p&&p.querySelectorAll){
        const chatTab=Array.from(p.querySelectorAll('button, [role="tab"], a, li')).filter(isActionable).find(el=>/^(?:chat|对话|聊天)$/i.test(labelOf(el)))||null;
        if(chatTab){clickEl(chatTab);sel=await waitFor(()=>selectIn(panel()),2500,100);}
      }
      if(!sel)sel=await waitFor(()=>selectIn(panel()),1500,100);
    }
    try{
      if(!sel)return {attempted:!0,healed:!1,wasUnset:!1,reason:"build_model_selector_not_found"};
      const before=readSelect(sel);
      const wasUnset=isUnsetLabel(before);
      const trigger=(sel.querySelector&&sel.querySelector(".mat-mdc-select-trigger"))||sel;
      clickEl(trigger);
      let visOpts=await waitFor(()=>{const arr=Array.from(document.querySelectorAll('mat-option, .mat-mdc-option, [role="option"]')).filter(isVis);return arr.length>0?arr:null;},2200,90);
      if(!visOpts){clickEl(sel);visOpts=await waitFor(()=>{const arr=Array.from(document.querySelectorAll('mat-option, .mat-mdc-option, [role="option"]')).filter(isVis);return arr.length>0?arr:null;},2200,90);}
      if(!visOpts||visOpts.length===0)return {attempted:!0,healed:!1,wasUnset,before,reason:"model_options_empty"};
      let chosenOpt=null;
      let chosenTier="";
      for(const t of tierOrder){
        const hit=matchTierOption(visOpts,t);
        if(hit){chosenOpt=hit;chosenTier=t;break;}
      }
      if(!chosenOpt){
        chosenOpt=visOpts.find(o=>{const l=labelOf(o);return !isUnsetLabel(l)&&/gemini/i.test(l);})||visOpts.find(o=>!isUnsetLabel(labelOf(o)))||null;
        chosenTier=chosenOpt?labelOf(chosenOpt):"";
      }
      if(!chosenOpt)return {attempted:!0,healed:!1,wasUnset,before,reason:"no_valid_model_option"};
      clickEl(chosenOpt);
      await sleep(300);
      const after=readSelect(sel);
      const healed=!isUnsetLabel(after);
      if(healed&&chosenTier){
        try{
          if(document.documentElement&&document.documentElement.dataset){
            const m=String(location.pathname||"").match(/\/(?:app\/)?apps\/([^/?#]+)/i);
            document.documentElement.dataset.mcpSelectedModel=["carbon","neon","hydrogen"].includes(chosenTier)?"models/gemini-4-"+chosenTier:chosenTier;
            document.documentElement.dataset.mcpSelectedModelTs=String(Date.now());
            document.documentElement.dataset.mcpSelectedModelApp=m?m[1]:"";
          }
        }catch{}
      }
      closed=closeSettings(sel);
      await sleep(220);
      if(savedDraft&&String(savedDraft).trim().length>0&&readDraft(adapter).trim().length===0&&adapter&&typeof adapter.insertText==="function"){
        try{await adapter.insertText(savedDraft,{source:"supervisor-restore",forceOverwriteDraft:!0});}catch{}
      }
      fireMainComposerSync();
      await sleep(120);
      return {attempted:!0,healed,wasUnset,before,after,selectedModel:chosenTier,settingsClosed:closed};
    }finally{
      if((openedByUs||panel())&&!closed){closeSettings(sel);await sleep(120);}
    }
  };
  const classifySubmitFailure=(diag,healInfo,tripleCheck)=>{
    if(diag&&diag.insertDiagnostics&&diag.insertDiagnostics.prematureSubmit){
      return {error:"multiline_premature_submit_detected",hint:"Composer triggered premature Enter-submit during multiline insertion before full prompt was written."};
    }
    if(diag&&(diag.documentHidden||diag.visibilityState==="hidden")){
      return {error:"window_hidden_or_occluded",hint:"Target browser tab/window is hidden or occluded (Chromium freezes rendering on minimized or occluded secondary-monitor windows). Uncover or focus the window and retry."};
    }
    if(tripleCheck&&tripleCheck.confirmedExhausted){
      return {error:"build_quota_exhausted_confirmed",hint:"AI Studio Build quota confirmed exhausted by all 3 signals (HTTP 429 + backend quota record + grey Send button)."};
    }
    if(diag&&diag.sendButtonFound&&!diag.sendButtonEnabled){
      if(healInfo&&healInfo.wasUnset&&!healInfo.healed){
        return {error:"send_button_disabled_model_unset",hint:"AI Studio Build Send button is disabled because Settings -> Chat -> Model Selection is unset (None) and automatic selection failed. Open Settings -> Chat and select a model (e.g. Gemini 4 Carbon)."};
      }
      if(diag.agentTerminatedError){
        return {error:"send_button_disabled_after_agent_error",hint:"AI Studio Build Send button remains disabled after 'Agent execution terminated due to error.' Verify Settings -> Chat -> Model Selection is set (not None) via web_intervene(action='select_model', model='carbon') or start a clean session."};
      }
      return {error:"send_button_disabled",hint:"Send button is present in DOM but disabled (enabled=false). Inspect submitDiagnostics (Settings -> Chat -> Model Selection, required env vars, or active modal blocker)."};
    }
    return {error:"submit_not_accepted",hint:"submitForm() completed without clearing composer draft or starting generation. Inspect submitDiagnostics for UI blockers."};
  };
  if(action==="dispatch"){
    const adapter=await getAdapter();
    if(!adapter||typeof adapter.insertText!=="function")return {ok:!1,error:"no_active_adapter"};
    const prompt=String(pl.prompt||"").trim();
    if(!prompt)return {ok:!1,error:"empty_prompt"};
    const pre=await inspectNow({summaryOnly:!0});
    if(pre.composerDraftLen>0&&!pl.forceOverwriteDraft){
      return {ok:!1,error:"composer_has_user_draft",draftLen:pre.composerDraftLen,draftPreview:readDraft(adapter).trim().slice(0,120)};
    }
    window.__mcpAgentManagedTab=!0;
    window.__mcpLastTabActivityTs=Date.now();
    if(typeof pl.missionEpoch==="number"&&pl.missionEpoch>0)window.__mcpTabEpoch=Math.max(Number(window.__mcpTabEpoch||0),Math.floor(pl.missionEpoch));
    if(typeof pl.turnSeq==="number"&&pl.turnSeq>=0)window.__mcpTabTurnSeq=Math.max(Number(window.__mcpTabTurnSeq||0),Math.floor(pl.turnSeq));
    if(pl.nativeMcpMounted===!0)window.__mcpNativeStreamableMounted=!0;
    let nativeMcpMounted=detectNativeStreamableMcp(pre.channelMode)||pl.nativeMcpMounted===!0;
    const reqFirstPartyGeminiTool=String(pl.geminiTool||"none").trim().toLowerCase();
    const hasFirstPartyGeminiTool=!!(reqFirstPartyGeminiTool&&reqFirstPartyGeminiTool!=="none");
    const ensureGeminiMcpFromPlusMenu=async()=>{
      if(pre.channelMode!=="gemini"||!isSilentBridgeOnly()||hasFirstPartyGeminiTool||nativeMcpMounted||pre.turnCount>0||pl.autoEnableMcp===!1)return !1;
      const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
      let plusBtn=null;
      let plusClicked=!1;
      const isExtNode=(el)=>!!closestDeep(el,'#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block, #harness-mcp-v6-badge, [id^="harness-mcp"]');
      const PLUS_MENU_SEL='.gem-menu, .submenu-gem-menu, [role="menu"], .mat-mdc-menu-panel, .cdk-overlay-pane';
      const getVisibleMenus=()=>collectDeepNodes(document.body||document,(el)=>isVis(el)&&!isExtNode(el)&&(typeof el.matches==="function"?el.matches(PLUS_MENU_SEL):!!(el.closest&&el.closest(PLUS_MENU_SEL)===el)),25000,isExtNode);
      const dismissPlusMenus=async()=>{
        for(let attempt=0;attempt<3;attempt++){
          const openMenus=getVisibleMenus();
          if(!openMenus.length)break;
          for(const m of openMenus){
            try{m.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:!0,cancelable:!0}));}catch{}
          }
          try{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:!0,cancelable:!0}));}catch{}
          try{if(document.body&&typeof document.body.dispatchEvent==="function")document.body.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:!0,cancelable:!0}));}catch{}
          const bd=document.querySelector&&document.querySelector('.cdk-overlay-container .cdk-overlay-backdrop, .cdk-overlay-backdrop');
          if(bd&&isVis(bd)){try{bd.click();}catch{}}
          else if(attempt===1&&plusBtn&&(plusBtn.getAttribute&&plusBtn.getAttribute("aria-expanded")==="true")){try{plusBtn.click();}catch{}}
          await sleep(60);
        }
      };
      try{
        const isIgnoredPlusScope=(n)=>isExtNode(n)||!!closestDeep(n,'nav, [role="navigation"], side-navigation-content, bard-sidenav, user-query, model-response');
        const isPlusBtn=(b)=>{
          if(!b||!isVis(b)||isIgnoredPlusScope(b)||b.disabled||(b.getAttribute&&b.getAttribute("aria-disabled")==="true"))return !1;
          const aria=String((b.getAttribute&&b.getAttribute("aria-label"))||"").trim();
          const tip=String((b.getAttribute&&b.getAttribute("mattooltip"))||"").trim();
          const rawTxt=String(b.textContent||"").replace(/\s+/g," ").trim();
          const combined=aria+" "+tip+" "+rawTxt;
          if(/主菜单|Main\s*menu|关闭菜单|收起|侧边栏|navigation|发起新对话|新对话|新建对话|New\s*chat|New\s*conversation/i.test(combined))return !1;
          const iconEl=b.querySelector&&b.querySelector("mat-icon, .material-symbols-outlined, .material-icons, .google-symbols");
          const icon=String((iconEl&&((iconEl.getAttribute&&iconEl.getAttribute("fonticon"))||iconEl.textContent))||"").trim().toLowerCase();
          return icon==="add"||icon==="add_circle"||icon==="add_2"||rawTxt==="+"||/上传和工具|Upload\s*and\s*tools|打开上传文件菜单|Plus\s*menu|工具菜单|Tools\s*menu|连接的应用|Connected\s*apps/i.test(combined);
        };
        const plusCandidates=collectDeepNodes(document.body||document,(el)=>String(el.tagName||"").toUpperCase()==="BUTTON"&&isPlusBtn(el),25000,isIgnoredPlusScope);
        if(!plusCandidates.length)return !1;
        plusBtn=plusCandidates.find(b=>!!closestDeep(b,".leading-actions-wrapper"))||plusCandidates.find(b=>!!closestDeep(b,"input-area-v2, input-container, .input-area-container, .input-area, rich-textarea, form, fieldset, .bottom-container"))||null;
        if(!plusBtn)return !1;
        try{plusBtn.click();plusClicked=!0;}catch{return !1;}
        let menus=getVisibleMenus();
        for(let i=0;!menus.length&&i<6;i++){await sleep(80);menus=getVisibleMenus();}
        if(!menus.length){plusClicked=!1;return !1;}
        const DENY_MENU_ITEM_RE=/管理|设置|添加|新建|创建|删除|移除|断开|卸载|编辑|配置|授权|注销|上传|文件|图片|照片|云端硬盘|导入|代码库|Manage|Settings?|Configure|Edit|Add\b|Create|New\b|Delete|Remove|Disconnect|Uninstall|Revoke|Unlink|Upload|Files?|Images?|Photos?|Drive|Import|GitHub/i;
        const MCP_ITEM_RE=/\b(?:gemigravity|streamable[-_ ]?(?:mcp|3008)|omniroute(?:-[a-z0-9]+)?|tailebbb35|harness[-_ ]?mcp)\b/i;
        const SUBMENU_RE=/^(?:连接的应用|已连接的应用|Connected\s*apps|MCP(?:\s*(?:servers?|tools?|connectors?|应用|服务|工具))?|扩展程序|Extensions|更多工具|More\s*tools)(?:\s*(?:\(\d+\)|>|›|»))?$/i;
        const itemTextOf=(it)=>{
          const aria=String((it.getAttribute&&it.getAttribute("aria-label"))||"").replace(/\s+/g," ").trim();
          const lbl=cleanNodeLabel(it);
          return [aria,lbl].filter(Boolean).join(" ").replace(/\s+/g," ").trim();
        };
        const MENU_ITEM_SEL='button, [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], .gem-menu-item, li';
        const ACTIONABLE_ITEM_SEL='button, [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"]';
        const matchesSel=(el,sel)=>!!(el&&(typeof el.matches==="function"?el.matches(sel):(el.closest&&el.closest(sel)===el)));
        const scanMenuFor=(re,forSubmenu=!1)=>{
          for(const m of getVisibleMenus()){
            const items=collectDeepNodes(m,(el)=>el!==m&&matchesSel(el,MENU_ITEM_SEL)&&isVis(el)&&!isExtNode(el)&&!el.disabled&&(el.getAttribute&&el.getAttribute("aria-disabled")!=="true"),2500,isExtNode);
            for(const it of items){
              if(String(it.tagName||"").toUpperCase()==="A"&&it.getAttribute&&it.getAttribute("href"))continue;
              const childActionables=collectDeepNodes(it,(el)=>el!==it&&matchesSel(el,ACTIONABLE_ITEM_SEL),16,isExtNode);
              if(childActionables.length>1)continue;
              const aria=String((it.getAttribute&&it.getAttribute("aria-label"))||"").replace(/\s+/g," ").trim();
              const lbl=cleanNodeLabel(it);
              const txt=itemTextOf(it);
              if(!txt||txt.length>120||DENY_MENU_ITEM_RE.test(txt))continue;
              if(forSubmenu?(re.test(lbl)||re.test(aria)):re.test(txt)){
                const inner=childActionables[0]||null;
                if(inner&&!inner.disabled&&(inner.getAttribute&&inner.getAttribute("aria-disabled")!=="true")&&!DENY_MENU_ITEM_RE.test(itemTextOf(inner)))return inner;
                return it;
              }
            }
          }
          return null;
        };
        const isMcpItemChecked=(el)=>!!(el&&((el.getAttribute&&(el.getAttribute("aria-checked")==="true"||el.getAttribute("aria-selected")==="true"||el.getAttribute("aria-pressed")==="true"||el.getAttribute("data-checked")==="true"))||/(?:^|\s)(?:selected|checked|active|is-selected)(?:\s|$)/i.test(String(el.className||""))||!!(el.querySelector&&el.querySelector('input[type="checkbox"]:checked, [aria-checked="true"], .mat-pseudo-checkbox-checked'))));
        let mcpItem=scanMenuFor(MCP_ITEM_RE,!1);
        if(!mcpItem){
          const sub=scanMenuFor(SUBMENU_RE,!0);
          if(sub){
            try{if(typeof PointerEvent==="function"){sub.dispatchEvent(new PointerEvent("pointerenter",{bubbles:!0}));sub.dispatchEvent(new PointerEvent("pointerover",{bubbles:!0}));}}catch{}
            try{if(typeof MouseEvent==="function"){sub.dispatchEvent(new MouseEvent("mouseenter",{bubbles:!0}));sub.dispatchEvent(new MouseEvent("mouseover",{bubbles:!0}));}}catch{}
            for(let i=0;!mcpItem&&i<4;i++){await sleep(80);mcpItem=scanMenuFor(MCP_ITEM_RE,!1);}
            if(!mcpItem){
              try{sub.click();}catch{}
              for(let i=0;!mcpItem&&i<6;i++){await sleep(80);mcpItem=scanMenuFor(MCP_ITEM_RE,!1);}
            }
          }
        }
        let mountedNow=!1;
        if(mcpItem){
          const alreadyOn=isMcpItemChecked(mcpItem);
          if(!alreadyOn){try{mcpItem.click();}catch{}await sleep(140);}
          let postOn=alreadyOn||isMcpItemChecked(mcpItem)||detectNativeStreamableMcp("gemini");
          for(let i=0;!postOn&&i<3;i++){await sleep(80);postOn=isMcpItemChecked(mcpItem)||detectNativeStreamableMcp("gemini");}
          if(postOn){
            window.__mcpNativeStreamableMounted=!0;
            mountedNow=!0;
          }
        }
        if(plusClicked){plusClicked=!1;try{await dismissPlusMenus();}catch{}}
        return mountedNow||detectNativeStreamableMcp("gemini");
      }catch{return !1;}finally{
        if(plusClicked){try{await dismissPlusMenus();}catch{}}
      }
    };
    if(pre.channelMode==="gemini"&&!nativeMcpMounted&&pre.turnCount===0){
      if(await ensureGeminiMcpFromPlusMenu())nativeMcpMounted=!0;
    }
    let geminiWorkMode=pre.channelMode==="gemini"?readGeminiWorkMode("gemini"):"";
    let geminiWorkModeChanged=!1;
    let geminiWorkModeWarning="";
    if(pre.channelMode==="gemini"){
      const rawReqWorkMode=String(pl.geminiMode||pl.geminiWorkMode||"task").trim().toLowerCase();
      const reqWorkMode=rawReqWorkMode==="auto"?"task":rawReqWorkMode;
      if(reqWorkMode==="task"||reqWorkMode==="chat"){
        const wmRes=await selectGeminiWorkMode(reqWorkMode,{turnCount:pre.turnCount,waitForMount:pre.turnCount===0,waitMs:10000});
        geminiWorkMode=wmRes.after||wmRes.mode||readGeminiWorkMode("gemini");
        geminiWorkModeChanged=!!wmRes.changed;
        geminiWorkModeWarning=wmRes.warning||"";
        if(!nativeMcpMounted)nativeMcpMounted=detectNativeStreamableMcp("gemini");
        if(wmRes.found&&!wmRes.ok){
          return {
            ok:!1,
            error:wmRes.error||"gemini_work_mode_switch_failed",
            hint:"Found Gemini Chat/Task toggle buttons but mechanical DOM click failed to switch mode; refusing to submit in the wrong mode.",
            inserted:!1,
            submitted:!1,
            nativeStreamableMcpMounted:nativeMcpMounted,
            geminiWorkMode,
            geminiWorkModeChanged:!1,
            geminiWorkModeWarning,
            channelMode:pre.channelMode,
            beforeTurnCount:pre.turnCount,
            beforeResultCount:pre.toolResultCount,
            beforeReplyLen:pre.lastReplyLen
          };
        }
        if(!wmRes.ok&&reqWorkMode==="task"&&isSilentBridgeOnly()&&!hasFirstPartyGeminiTool){
          return {
            ok:!1,
            error:nativeMcpMounted?"gemini_work_mode_toggle_not_found":"gemini_task_mode_and_mcp_unready",
            hint:nativeMcpMounted
              ?"Gemini Task-mode toggle ('任务 / Task') not found on fresh tab; refusing to silently submit into Chat ('对话') mode. Pass gemini_mode='chat' explicitly if Chat mode is intended."
              :"Gemini Task-mode toggle not found on fresh tab and native :3008 Streamable MCP connector is not mounted; refusing to submit into tool-less Chat mode.",
            inserted:!1,
            submitted:!1,
            nativeStreamableMcpMounted:nativeMcpMounted,
            geminiWorkMode,
            geminiWorkModeChanged:!1,
            geminiWorkModeWarning,
            ...(wmRes.workModeDiagnostics?{workModeDiagnostics:wmRes.workModeDiagnostics}:{}),
            channelMode:pre.channelMode,
            beforeTurnCount:pre.turnCount,
            beforeResultCount:pre.toolResultCount,
            beforeReplyLen:pre.lastReplyLen
          };
        }
      }
    }
    const injMode=String(pl.injectInstructions||"auto").toLowerCase();
    const toolLossBlocked=!pre.hasInstructionsChip&&pre.sentinel==="BLOCKED"&&/(?:webcodex|web-supervisor|mcp|superassistant|tool|工具)[\s\S]{0,140}(?:compaction|stripped|not\s+available|unavailable|missing|lost|re-?inject|未挂载|未提供|没有注入|缺失|丢失|剥离|不可用)/i.test(String(pre.sentinelReason||"")+" "+String(pre.lastReplyTail||""));
    const shouldInject=!isSilentBridgeOnly()&&!nativeMcpMounted&&(injMode==="always"||(injMode==="auto"&&((pre.turnCount===0&&!pre.hasInstructionsChip)||toolLossBlocked)));
    let instructionsInjected=!1;
    let effectivePrompt=prompt;
    if(shouldInject){
      try{
        const insText=getLegacyInstructionsText();
        if(insText){
          if(pre.channelMode.startsWith("aistudio_build")){
            effectivePrompt=insText+"\n\n"+prompt;
            instructionsInjected=!0;
          }else{
            const lbl=getInstructionsChipLabel();
            const okIns=await adapter.insertText(insText,{source:"instructions",label:lbl,chipKey:"mcp-instructions"});
            instructionsInjected=okIns!==!1;
            await new Promise(r=>setTimeout(r,120));
          }
        }
      }catch{}
    }
    let reqThink=String(pl.thinkingLevel||"auto").toLowerCase();
    let thinkingLevelChanged=!1;
    let thinkingLevelWarning="";
    let thinkingLevelCurrent="";
    if(reqThink&&reqThink!=="auto"&&reqThink!=="none"){
      const isExtN=(el)=>!!closestDeep(el,'#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block, #harness-mcp-v6-badge, [id^="harness-mcp"]');
      const waitPick=async(fn,ms=1000)=>{
        const end=Date.now()+ms;
        while(Date.now()<end){const v=fn();if(v)return v;await new Promise(r=>setTimeout(r,80));}
        return fn();
      };
      const findOverlayOpt=(re)=>{
        const roots=Array.from(document.querySelectorAll('.gem-menu, .mat-mdc-menu-panel, .cdk-overlay-pane, [role="menu"], [role="listbox"]')).filter(el=>isVis(el)&&!isExtN(el));
        const pool=[];
        for(const r of roots){
          r.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], [role="option"], li, .gem-menu-item, .mat-mdc-option').forEach(el=>{
            if(isVis(el)&&!isExtN(el)&&!el.disabled&&el.getAttribute("aria-disabled")!=="true")pool.push(el);
          });
        }
        const hits=[];
        for(const it of pool){
          const t=((it.getAttribute("aria-label")||"")+" "+(it.textContent||"")).replace(/\s+/g," ").trim();
          if(t&&t.length<=260&&re.test(t))hits.push({el:it,len:t.length});
        }
        if(hits.length===0)return null;
        const leaves=hits.filter(m=>!hits.some(o=>o.el!==m.el&&m.el.contains(o.el)));
        return (leaves.length?leaves:hits).sort((a,b)=>a.len-b.len)[0].el;
      };
      const cleanBtnLabel=(b)=>{
        try{
          const c=b.cloneNode(!0);
          c.querySelectorAll("mat-icon, svg, .material-symbols-outlined, .material-icons, .google-symbols").forEach(n=>n.remove());
          return String(c.textContent||"").replace(/\s+/g," ").trim();
        }catch{return String(b.textContent||"").replace(/\s+/g," ").trim();}
      };
      if(pre.channelMode.startsWith("aistudio_build")){
        const BUILD_LEVELS={default:{idx:0,re:/默认|Default|标准/i},plan:{idx:1,re:/\bPlan\b|规划|计划/i},max:{idx:2,re:/\bMax\b|Maximum|最高|最大|极限/i}};
        const spec=BUILD_LEVELS[reqThink];
        if(spec){
          const allBtns=Array.from(document.querySelectorAll("button")).filter(b=>isVis(b)&&!isExtN(b)&&!b.disabled);
          const lvlBtn=document.querySelector("button.mode-selector-button, button.mode-trigger")||allBtns.find(b=>{
            const t=cleanBtnLabel(b);
            const a=String(b.getAttribute("aria-label")||"").trim();
            return /^(?:默认|Default|Plan|PLAN|规划|计划|Max|MAX|Maximum|标准|最高|最大|极限)(?:\s*(?:mode|模式))?$/i.test(t)||/generation\s*mode|生成模式|thinking|思考/i.test(a);
          });
          if(lvlBtn){
            const cur=cleanBtnLabel(lvlBtn)||String(lvlBtn.getAttribute("aria-label")||"").trim();
            thinkingLevelCurrent=cur;
            if(spec.re.test(cur)){
              thinkingLevelChanged=!1;
            }else{
              lvlBtn.click();
              const findModePopup=()=>{
                const cands=Array.from(document.querySelectorAll('.cdk-overlay-pane, [role="dialog"], [role="menu"], .mat-mdc-menu-panel')).filter(el=>isVis(el)&&!isExtN(el));
                return cands.find(el=>el.querySelector('button.mode-stop, input[type="range"], [role="slider"], .mode-callout')||/Default\s*mode|Plan\s*mode|Max\s*mode|Generation\s*mode|默认模式|计划模式|规划模式|最大模式|生成模式/i.test(el.textContent||""))||null;
              };
              const closePopup=(pop)=>{
                try{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:!0}));}catch{}
                try{
                  const bd=document.querySelector(".cdk-overlay-backdrop");
                  if(bd&&isVis(bd))bd.click();
                  else if(pop&&isVis(pop)&&lvlBtn&&isVis(lvlBtn))lvlBtn.click();
                }catch{}
              };
              const popup=await waitPick(findModePopup,1000);
              if(popup){
                const callout=popup.querySelector(".mode-callout");
                const calloutTxt=String((callout&&callout.textContent)||popup.textContent||"");
                const modeStops=Array.from(popup.querySelectorAll("button.mode-stop")).filter(isVis);
                const maxStopDisabled=modeStops.length>=3&&(modeStops[2].disabled||modeStops[2].getAttribute("aria-disabled")==="true");
                if(reqThink==="max"&&(maxStopDisabled||!!callout||/Max\s*mode\s*is\s*only\s*available\s*in\s*new\s*apps|Remix\s*this\s*app|仅(?:适用于|在)新应用|复制应用以启用/i.test(calloutTxt))){
                  thinkingLevelWarning="max_mode_requires_new_app_or_remix";
                  closePopup(popup);
                }else{
                  let switched=!1;
                  const directBtn=Array.from(popup.querySelectorAll("button.mode-stop, button")).filter(el=>isVis(el)&&!el.disabled&&el.getAttribute("aria-disabled")!=="true").find(el=>{const t=cleanBtnLabel(el);return t.length<=24&&spec.re.test(t);})
                    ||(modeStops.length===3&&modeStops[spec.idx]&&!modeStops[spec.idx].disabled&&modeStops[spec.idx].getAttribute("aria-disabled")!=="true"?modeStops[spec.idx]:null);
                  if(directBtn){
                    directBtn.click();
                    switched=!0;
                  }
                  if(!switched){
                    const slider=popup.querySelector('input[type="range"]');
                    if(slider&&!slider.disabled){
                      const minV=Number(slider.min||0),maxV=Number(slider.max||2);
                      const targetV=Math.max(minV,Math.min(maxV,spec.idx));
                      const setter=typeof HTMLInputElement<"u"&&HTMLInputElement.prototype?Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set:null;
                      if(setter)setter.call(slider,String(targetV));else slider.value=String(targetV);
                      slider.dispatchEvent(new Event("input",{bubbles:!0}));
                      slider.dispatchEvent(new Event("change",{bubbles:!0}));
                      switched=!0;
                    }
                  }
                  if(!switched){
                    const opt=findOverlayOpt(spec.re)||Array.from(popup.querySelectorAll("span, div, label")).filter(el=>isVis(el)&&!el.disabled).find(el=>{const t=cleanBtnLabel(el);return t.length<=24&&spec.re.test(t);});
                    if(opt){opt.click();switched=!0;}
                  }
                  if(switched){
                    await new Promise(r=>setTimeout(r,200));
                    thinkingLevelChanged=!0;
                    thinkingLevelCurrent=cleanBtnLabel(lvlBtn)||reqThink;
                    closePopup(popup);
                  }else{
                    thinkingLevelWarning="build_thinking_option_not_found:"+reqThink;
                    closePopup(popup);
                  }
                }
              }else{
                thinkingLevelWarning="build_generation_mode_popup_not_found";
                try{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:!0}));}catch{}
              }
            }
          }else{
            thinkingLevelWarning="build_thinking_button_not_found";
          }
        }
      }else if(pre.channelMode==="gemini"){
        const GEM_MODES={deep_think:/Deep\s*Think|深度思考/i,thinking:/Thinking|思考/i,pro:/\bPro\b/i,flash:/Flash|Fast|快速/i,fast:/Fast|Flash|快速/i,neon:/Neon/i,default:/Neon|Pro|Fast|Flash/i};
        const pat=GEM_MODES[reqThink];
        if(pat){
          const modeBtn=Array.from(document.querySelectorAll('button, [role="button"]')).filter(b=>isVis(b)&&!isExtN(b)&&!b.disabled).find(b=>{
            const a=String(b.getAttribute("aria-label")||"").trim();
            const tid=String(b.getAttribute("data-test-id")||"").toLowerCase();
            return /打开模式选择器|模式选择器|model\s*selector|mode\s*picker|Select\s*model/i.test(a)||tid.includes("mode-menu")||tid.includes("model-selector");
          });
          if(modeBtn){
            const cur=((modeBtn.getAttribute("aria-label")||"")+" "+(modeBtn.textContent||"")).replace(/\s+/g," ").trim();
            thinkingLevelCurrent=cur;
            if(pat.test(cur)){
              thinkingLevelChanged=!1;
            }else{
              modeBtn.click();
              const opt=await waitPick(()=>findOverlayOpt(pat),1100);
              if(opt){
                opt.click();
                thinkingLevelChanged=!0;
                thinkingLevelCurrent=String(opt.textContent||opt.getAttribute("aria-label")||"").replace(/\s+/g," ").trim();
                await new Promise(r=>setTimeout(r,220));
              }else{
                thinkingLevelWarning="gemini_mode_option_not_found:"+reqThink;
                try{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:!0}));}catch{}
              }
            }
          }else{
            thinkingLevelWarning="gemini_mode_button_not_found";
          }
        }
      }
    }
    const reqTool=String(pl.geminiTool||"none").toLowerCase();
    let geminiToolSelected=!1;
    let geminiToolWarning="";
    if(reqTool&&reqTool!=="none"&&pre.channelMode==="gemini"){
      const TOOL_PATTERNS={
        search:/在\s*Google\s*上搜索|Google\s*Search|Search\s*with\s*Google/i,
        image:/制作图片|Create\s*image|Generate\s*image|Imagen/i,
        canvas:/\bCanvas\b/i,
        deep_research:/Deep\s*Research|深度研究/i,
        video:/制作视频|Create\s*video|Generate\s*video/i,
        music:/制作音乐|Create\s*music|Generate\s*music/i
      };
      const pat=TOOL_PATTERNS[reqTool];
      if(pat){
        const isExtNode=(el)=>!!(el&&el.closest("#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block"));
        const waitMenu=async(fn,ms=1800)=>{
          const end=Date.now()+ms;
          while(Date.now()<end){
            const v=fn();
            if(v)return v;
            await new Promise(r=>setTimeout(r,80));
          }
          return fn();
        };
        const getMenuRoots=()=>{
          const roots=Array.from(document.querySelectorAll('.gem-menu, .submenu-gem-menu, [role="menu"], .mat-mdc-menu-panel, .cdk-overlay-pane')).filter(el=>isVis(el)&&!isExtNode(el));
          return roots;
        };
        const findMenuItem=(re)=>{
          const roots=getMenuRoots();
          const pool=[];
          const seen=new Set();
          const addNode=(el)=>{if(el&&!seen.has(el)&&isVis(el)&&!isExtNode(el)&&!el.disabled&&el.getAttribute("aria-disabled")!=="true"){seen.add(el);pool.push(el);}};
          for(const r of roots){
            r.querySelectorAll('button, [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="button"], a, li, .gem-menu-item').forEach(addNode);
          }
          if(pool.length===0){
            document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], button.mat-mdc-menu-item, .gem-menu button, .submenu-gem-menu button').forEach(addNode);
          }
          const matches=[];
          for(const it of pool){
            const txt=((it.getAttribute("aria-label")||"")+" "+(it.textContent||"")).replace(/\s+/g," ").trim();
            if(txt&&txt.length<=120&&re.test(txt))matches.push({el:it,len:txt.length});
          }
          if(matches.length>0){
            const leafMatches=matches.filter(m=>!matches.some(o=>o.el!==m.el&&m.el.contains(o.el)));
            const list=leafMatches.length>0?leafMatches:matches;
            list.sort((a,b)=>a.len-b.len);
            return list[0].el;
          }
          const leafFallback=[];
          for(const r of roots){
            if(!r.matches||(!r.matches('.gem-menu, .submenu-gem-menu, [role="menu"]')&&!String(r.id||"").startsWith("ng-menu-")))continue;
            const els=Array.from(r.querySelectorAll("div, span, p")).filter(el=>isVis(el)&&!isExtNode(el));
            for(const el of els){
              const txt=String(el.textContent||"").replace(/\s+/g," ").trim();
              if(txt&&txt.length<=64&&re.test(txt))leafFallback.push({el,len:txt.length});
            }
          }
          if(leafFallback.length>0){
            const deepest=leafFallback.filter(m=>!leafFallback.some(o=>o.el!==m.el&&m.el.contains(o.el)));
            const pick=(deepest.length>0?deepest:leafFallback).sort((a,b)=>a.len-b.len)[0].el;
            return pick.closest('button, [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="button"], li, [tabindex], .gem-menu-item')||pick;
          }
          return null;
        };
        const findPlusBtn=()=>{
          const ctx=typeof adapter.resolveComposerContext==="function"?adapter.resolveComposerContext():null;
          const inputEl=(ctx&&ctx.input)||document.querySelector('rich-textarea, [contenteditable="true"][role="textbox"], .ql-editor');
          const composerScope=(ctx&&(ctx.root||ctx.container))||(inputEl&&typeof inputEl.closest==="function"&&inputEl.closest("input-container, .input-area-container, .input-area, form, fieldset, .bottom-container"))||null;
          const isPlus=(b)=>{
            const aria=String(b.getAttribute("aria-label")||"").trim();
            const tip=String(b.getAttribute("mattooltip")||"").trim();
            const rawTxt=String(b.textContent||"").replace(/\s+/g," ").trim();
            const lbl=(aria+" "+tip+" "+rawTxt).trim();
            if(/主菜单|Main\s*menu|关闭菜单|收起|侧边栏|navigation/i.test(aria+" "+tip))return!1;
            const iconEl=b.querySelector("mat-icon, .material-symbols-outlined, .material-icons, .google-symbols");
            const icon=String((iconEl&&(iconEl.getAttribute("fonticon")||iconEl.textContent))||"").trim().toLowerCase();
            return icon==="add"||icon==="add_circle"||icon==="add_2"||rawTxt==="+"||/上传和工具|Upload\s*and\s*tools|打开上传文件菜单|添加文件|添加内容|上传文件|Open\s*upload|Add\s*files|Upload\s*file|Plus\s*menu|菜单选项|工具菜单|Tools\s*menu/i.test(lbl);
          };
          const scan=(sc)=>Array.from(sc.querySelectorAll("button")).filter(b=>isVis(b)&&!isExtNode(b)&&!b.disabled&&isPlus(b));
          const leadWrap=document.querySelector(".leading-actions-wrapper");
          if(leadWrap){
            const inLead=scan(leadWrap);
            if(inLead.length>0)return inLead[0];
            const firstLeadBtn=Array.from(leadWrap.querySelectorAll("button")).find(b=>isVis(b)&&!isExtNode(b)&&!b.disabled);
            if(firstLeadBtn)return firstLeadBtn;
          }
          if(composerScope){
            const inScope=scan(composerScope);
            if(inScope.length>0)return inScope[0];
          }
          const all=scan(document);
          if(all.length===0)return null;
          if(all.length===1)return all[0];
          if(inputEl&&typeof inputEl.getBoundingClientRect==="function"){
            const ir=inputEl.getBoundingClientRect();
            const scored=all.map(b=>{const br=typeof b.getBoundingClientRect==="function"?b.getBoundingClientRect():{top:0};return {b,d:Math.abs(br.top-ir.top)};}).sort((a,b)=>a.d-b.d);
            return scored[0].b;
          }
          return all[all.length-1];
        };
        const alreadyOpen=!!findMenuItem(/更多工具|More\s*tools|制作图片|在\s*Google\s*上搜索|Canvas|Deep\s*Research/i);
        const plusBtn=alreadyOpen?null:findPlusBtn();
        if(alreadyOpen||plusBtn){
          if(plusBtn)plusBtn.click();
          let targetItem=await waitMenu(()=>findMenuItem(pat),900);
          if(!targetItem){
            const moreItem=findMenuItem(/更多工具|More\s*tools/i);
            if(moreItem){
              try{if(typeof PointerEvent==="function")moreItem.dispatchEvent(new PointerEvent("pointerenter",{bubbles:!0}));}catch{}
              try{moreItem.dispatchEvent(new MouseEvent("mouseenter",{bubbles:!0}));}catch{}
              try{moreItem.dispatchEvent(new MouseEvent("mouseover",{bubbles:!0}));}catch{}
              targetItem=await waitMenu(()=>findMenuItem(pat),320);
              if(!targetItem){
                moreItem.click();
                targetItem=await waitMenu(()=>findMenuItem(pat),1200);
              }
            }
          }
          if(targetItem){
            targetItem.click();
            geminiToolSelected=!0;
            await new Promise(r=>setTimeout(r,220));
          }else{
            const pLbl=plusBtn?String(plusBtn.getAttribute("aria-label")||plusBtn.textContent||"").replace(/\s+/g," ").trim().slice(0,40):"already_open";
            const mRoots=getMenuRoots();
            const sample=[];
            for(const r of mRoots){
              Array.from(r.querySelectorAll('button, [role="menuitem"], li, .gem-menu-item')).slice(0,8).forEach(el=>{
                const t=String(el.getAttribute("aria-label")||el.textContent||"").replace(/\s+/g," ").trim().slice(0,32);
                if(t&&sample.length<6)sample.push(t);
              });
            }
            geminiToolWarning="gemini_tool_menu_item_not_found:"+reqTool+"|plus="+pLbl+"|menus="+mRoots.length+"|items="+sample.join(",");
            try{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:!0}));}catch{}
          }
        }else{
          geminiToolWarning="gemini_plus_button_not_found";
        }
      }
    }
    let inserted=!1;
    inserted=await withExtFlushing(async()=>await (pl.forceOverwriteDraft?adapter.insertText(effectivePrompt,{forceOverwriteDraft:!0}):adapter.insertText(effectivePrompt))!==!1);
    if(!inserted)return {ok:!1,error:"insert_text_failed",channelMode:pre.channelMode};
    let attachedCount=0;
    let attachDiagnostics=null;
    const rawAttachments=Array.isArray(pl.files)&&pl.files.length>0?pl.files:(Array.isArray(pl.images)?pl.images:[]);
    if(rawAttachments.length>0){
      try{if(typeof window<"u")window.__mcpLastAttachDiag=null;if(adapter)adapter._lastAttachDiagnostics=null;}catch{}
      const normMime=(fn,mt)=>{
        const s=String(mt||"").trim();
        if(/\.(?:[cm]?[jt]sx?|py|sh|ps1|rb|go|rs|java|kt|c|cpp|h|hpp|sql|ya?ml|toml)$/i.test(String(fn||""))){
          if(!s||s==="application/octet-stream"||/javascript|ecmascript|typescript|x-python|x-sh/i.test(s))return "text/plain";
        }
        return s||"application/octet-stream";
      };
      const files=[];
      for(const im of rawAttachments){
        if(!im||!im.dataBase64)continue;
        try{
          const bin=atob(String(im.dataBase64).replace(/\s+/g,""));
          const bytes=new Uint8Array(bin.length);
          for(let k=0;k<bin.length;k++)bytes[k]=bin.charCodeAt(k);
          const fn=im.fileName||"supervisor_attachment.bin";
          files.push(new File([bytes],fn,{type:normMime(fn,im.mimeType),lastModified:Date.now()}));
        }catch{}
      }
      if(files.length>0){
        if(typeof adapter.attachMediaFiles==="function"){
          if(await adapter.attachMediaFiles(files))attachedCount=files.length;
        }else if(typeof adapter.attachFile==="function"){
          for(const f of files){if(await adapter.attachFile(f))attachedCount++;}
        }
      }
      attachDiagnostics=(adapter&&adapter._lastAttachDiagnostics)||(typeof window<"u"&&window.__mcpLastAttachDiag)||null;
      if(attachedCount<rawAttachments.length){
        return {ok:!1,error:"attachment_inject_failed",requestedAttachments:rawAttachments.length,decodedFiles:files.length,attachedCount,attachmentDiagnostics:attachDiagnostics||{ok:!1,reason:files.length===0?"no_valid_base64_attachments":"attach_returned_false"},channelMode:pre.channelMode};
      }
    }
    let submitted=!1;
    let landingSubmitFailed=!1;
    let modelAutoHeal=null;
    let buildTripleCheck=null;
    let forceClickInfo=null;
    if(!inserted){
      const insDiag=stripDiagInternal(collectSubmitDiagnostics(adapter,pre.channelMode));
      const insErr=(insDiag&&insDiag.insertDiagnostics&&insDiag.insertDiagnostics.prematureSubmit)?"multiline_premature_submit_detected":"insert_text_failed";
      return {
        ok:!1,
        error:insErr,
        hint:insErr==="multiline_premature_submit_detected"?"Composer prematurely submitted during multiline text insertion.":"Adapter failed to insert prompt into composer.",
        inserted:!1,
        submitted:!1,
        submitDiagnostics:insDiag,
        channelMode:pre.channelMode,
        beforeTurnCount:pre.turnCount,
        beforeResultCount:pre.toolResultCount,
        beforeReplyLen:pre.lastReplyLen
      };
    }
    if(pl.autoSubmit!==!1&&typeof adapter.submitForm==="function"){
      await new Promise(r=>setTimeout(r,200));
      let confirmedBuildExhausted=!1;
      if(pre.channelMode.startsWith("aistudio_build")){
        const preDiag=collectSubmitDiagnostics(adapter,pre.channelMode);
        if(preDiag.sendButtonFound&&!preDiag.sendButtonEnabled&&readDraft(adapter).trim().length>0&&!findStopBtn(adapter)){
          buildTripleCheck=evaluateBuildQuotaTripleCheck(preDiag,pl);
          if(buildTripleCheck.confirmedExhausted){
            confirmedBuildExhausted=!0;
          }else{
            fireMainComposerSync();
            await new Promise(r=>setTimeout(r,100));
            const afterSyncDiag=collectSubmitDiagnostics(adapter,pre.channelMode);
            if(afterSyncDiag._sendBtnRef&&!afterSyncDiag.sendButtonEnabled){
              try{if(typeof Qn==="function"&&Qn()&&typeof od==="function")od();}catch{}
              forceClickInfo=await mechanicalForceClickSendButton(afterSyncDiag._sendBtnRef,adapter,pre.channelMode,2);
              if(forceClickInfo.succeeded){
                submitted=!0;
              }else{
                modelAutoHeal=await healBuildModelIfDisabled(pl.desiredModel||"carbon",adapter,readDraft(adapter));
              }
            }
          }
        }
      }
      if(!submitted&&!confirmedBuildExhausted){
        try{if(typeof Qn==="function"&&Qn()&&typeof od==="function")od();}catch{}
        try{submitted=await adapter.submitForm({submissionKind:"user",canProceed:()=>!0})!==!1;}catch{}
      }
      if(!confirmedBuildExhausted&&pre.channelMode.startsWith("aistudio_build")&&pre.channelMode!=="aistudio_build_landing"){
        await new Promise(r=>setTimeout(r,submitted?450:700));
        const remDraft=readDraft(adapter).trim();
        if(remDraft.length>0&&!findStopBtn(adapter)){
          const midDiag=collectSubmitDiagnostics(adapter,pre.channelMode);
          buildTripleCheck=evaluateBuildQuotaTripleCheck(midDiag,pl);
          if(buildTripleCheck.confirmedExhausted){
            submitted=!1;
          }else{
            if(midDiag.sendButtonFound&&!midDiag.sendButtonEnabled&&!modelAutoHeal){
              modelAutoHeal=await healBuildModelIfDisabled(pl.desiredModel||"carbon",adapter,remDraft);
            }
            try{if(typeof Qn==="function"&&Qn()&&typeof od==="function")od();}catch{}
            const postHealDiag=collectSubmitDiagnostics(adapter,pre.channelMode);
            buildTripleCheck=evaluateBuildQuotaTripleCheck(postHealDiag,pl);
            if(postHealDiag._sendBtnRef&&postHealDiag.sendButtonEnabled){
              try{postHealDiag._sendBtnRef.click();submitted=!0;}catch{}
            }else if(postHealDiag._sendBtnRef&&buildTripleCheck.shouldForceClick){
              forceClickInfo=await mechanicalForceClickSendButton(postHealDiag._sendBtnRef,adapter,pre.channelMode,2);
              if(forceClickInfo.succeeded)submitted=!0;
            }else{
              try{const retryOk=await adapter.submitForm({submissionKind:"user",canProceed:()=>!0})!==!1;if(retryOk)submitted=!0;}catch{}
            }
            await new Promise(r=>setTimeout(r,350));
            if(readDraft(adapter).trim().length>0&&!findStopBtn(adapter)){submitted=!1;}
          }
        }
      }
      if(pre.channelMode==="gemini"){
        await new Promise(r=>setTimeout(r,500));
        if(readDraft(adapter).trim().length>0&&!findStopBtn(adapter)){
          try{const retryOk=await adapter.submitForm({submissionKind:"user",canProceed:()=>!0})!==!1;if(retryOk)submitted=!0;}catch{}
          await new Promise(r=>setTimeout(r,350));
          if(readDraft(adapter).trim().length>0&&!findStopBtn(adapter)){submitted=!1;}
        }
      }
      if(submitted&&pre.channelMode==="aistudio_build_landing"){
        let confirmed=!1;
        for(let step=0;step<10;step++){
          await new Promise(r=>setTimeout(r,250));
          const curMode=getChannelMode();
          const curDraft=readDraft(adapter).trim();
          const curStop=!!findStopBtn(adapter);
          if(curMode!=="aistudio_build_landing"||curDraft.length===0||curStop){
            confirmed=!0;
            break;
          }
        }
        if(!confirmed){
          submitted=!1;
          landingSubmitFailed=!0;
        }
      }
      if(submitted){
        window.__mcpLastSubmitAt=Date.now();
        if(window.__mcpWatchdog&&typeof window.__mcpWatchdog.markActivity==="function"){
          window.__mcpWatchdog.markActivity("supervisor-dispatch");
        }
      }
    }
    if(landingSubmitFailed){
      return {
        ok:!1,
        error:"landing_submit_rejected_or_rate_limited",
        hint:"Clicked Send on /apps landing page but page stayed on /apps with draft intact (often CreateApplet 429 rate limit). Reuse the project's existing /apps/<id> app and click in-app '+' (action='new_session') instead of creating a new app.",
        inserted,
        submitted:!1,
        draftStillPresent:!0,
        instructionsInjected,
        attachedCount,
        geminiToolSelected,
        geminiToolWarning,
        thinkingLevelChanged,
        thinkingLevelCurrent,
        thinkingLevelWarning,
        channelMode:pre.channelMode,
        beforeTurnCount:pre.turnCount,
        beforeResultCount:pre.toolResultCount,
        beforeReplyLen:pre.lastReplyLen
      };
    }
    const finalOk=pl.autoSubmit===!1?inserted:submitted;
    const finalSubmitDiag=finalOk?null:stripDiagInternal(collectSubmitDiagnostics(adapter,pre.channelMode));
    if(finalSubmitDiag&&modelAutoHeal)finalSubmitDiag.modelAutoHeal=modelAutoHeal;
    if(finalSubmitDiag&&buildTripleCheck)finalSubmitDiag.buildQuotaTripleCheck=buildTripleCheck;
    if(finalSubmitDiag&&forceClickInfo)finalSubmitDiag.forceClick=forceClickInfo;
    const failInfo=finalOk?null:classifySubmitFailure(finalSubmitDiag,modelAutoHeal,buildTripleCheck);
    return {
      ok:finalOk,
      ...(failInfo?{error:failInfo.error,hint:failInfo.hint,submitDiagnostics:finalSubmitDiag}:{}),
      ...(modelAutoHeal?{modelAutoHeal}:{}),
      ...(buildTripleCheck?{buildQuotaTripleCheck:buildTripleCheck}:{}),
      ...(forceClickInfo?{forceClick:forceClickInfo}:{}),
      inserted,
      submitted,
      instructionsInjected,
      nativeStreamableMcpMounted:nativeMcpMounted,
      tabEpoch:Number(window.__mcpTabEpoch||0),
      tabTurnSeq:Number(window.__mcpTabTurnSeq||0),
      attachedCount,
      attachmentDiagnostics:attachDiagnostics,
      geminiWorkMode,
      geminiWorkModeChanged,
      geminiWorkModeWarning,
      geminiToolSelected,
      geminiToolWarning,
      thinkingLevelChanged,
      thinkingLevelCurrent,
      thinkingLevelWarning,
      channelMode:pre.channelMode,
      beforeTurnCount:pre.turnCount,
      beforeResultCount:pre.toolResultCount,
      beforeReplyLen:pre.lastReplyLen
    };
  }
  if(action==="intervene"){
    window.__mcpAgentManagedTab=!0;
    window.__mcpLastTabActivityTs=Date.now();
    if(typeof pl.missionEpoch==="number"&&pl.missionEpoch>0)window.__mcpTabEpoch=Math.max(Number(window.__mcpTabEpoch||0),Math.floor(pl.missionEpoch));
    if(typeof pl.turnSeq==="number"&&pl.turnSeq>=0)window.__mcpTabTurnSeq=Math.max(Number(window.__mcpTabTurnSeq||0),Math.floor(pl.turnSeq));
    const sub=String(pl.interveneAction||pl.action||"").toLowerCase();
    const adapter=await getAdapter();
    if(sub==="select_gemini_mode"){
      const wanted=String(pl.geminiMode||pl.mode||"task").trim().toLowerCase();
      const site=getChannelMode();
      if(site!=="gemini"){
        return {ok:!1,error:"select_gemini_mode_unsupported_page",channelMode:site};
      }
      const curTurns=collectTurns(document,"gemini",1).totalTurnNodes;
      const wmRes=await selectGeminiWorkMode(wanted,{turnCount:curTurns,waitForMount:curTurns===0});
      return {...wmRes,channelMode:site};
    }
    if(sub==="select_model"){
      const wanted=String(pl.model||"").toLowerCase();
      if(wanted!=="neon"&&wanted!=="carbon"&&wanted!=="hydrogen"){
        return {ok:!1,error:"invalid_model",model:wanted};
      }
      const site=getChannelMode();
      const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
      const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
      const waitFor=async(fn,ms,step)=>{
        const end=Date.now()+ms;
        let v=null;
        while(Date.now()<end){
          try{v=fn();}catch{}
          if(v)return v;
          await sleep(step||120);
        }
        try{v=fn();}catch{}
        return v||null;
      };
      const isExtUi=(el)=>!!closestDeep(el,'#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block, #harness-mcp-v6-badge, [id^="harness-mcp"]');
      const isActionable=(el)=>!!(el&&isVis(el)&&!el.disabled&&!isExtUi(el));
      const labelOf=(el)=>{
        if(!el)return "";
        let t=String((el.getAttribute&&el.getAttribute("aria-label"))||"");
        try{
          const ids=String((el.getAttribute&&el.getAttribute("aria-labelledby"))||"");
          if(ids&&typeof document.getElementById==="function"){
            t+=" "+ids.split(/\s+/).map(id=>{const n=document.getElementById(id);return n&&n.textContent?n.textContent:"";}).join(" ");
          }
        }catch{}
        t+=" "+cleanNodeLabel(el);
        return norm(t);
      };
      const isModelText=(text)=>{
        const s=String(text||"").toLowerCase();
        if(site==="gemini"){
          if(wanted==="carbon")return /(?:^|[^a-z])carbon(?:[^a-z]|$)|4\s*carbon|geminicarbon|(?:^|[^a-z])pro(?:[^a-z]|$)|代码和复杂工作/i.test(s);
          if(wanted==="neon")return /(?:^|[^a-z])neon(?:[^a-z]|$)|4\s*neon|geminineon|(?:^|[^a-z])thinking(?:[^a-z]|$)|更深入的分析/i.test(s);
          if(wanted==="hydrogen")return /(?:^|[^a-z])hydrogen(?:[^a-z]|$)|4\s*hydrogen|geminihydrogen|(?:^|[^a-z])(?:flash|fast)(?:[^a-z]|$)|日常帮助/i.test(s);
        }
        if(!s.includes(wanted))return false;
        return s.includes("gemini")||s.includes(" 4 ")||s.includes("4 "+wanted)||s.includes("4"+wanted);
      };
      const clickEl=(el)=>{try{el.click();return true;}catch{return false;}};
      const firePointerClick=(el)=>{
        if(!el)return false;
        try{if(typeof el.focus==="function")el.focus();}catch{}
        try{if(typeof PointerEvent==="function")el.dispatchEvent(new PointerEvent("pointerdown",{bubbles:!0,cancelable:!0,composed:!0,button:0}));}catch{}
        try{if(typeof MouseEvent==="function"){el.dispatchEvent(new MouseEvent("mousedown",{bubbles:!0,cancelable:!0,composed:!0,button:0}));el.dispatchEvent(new MouseEvent("mouseup",{bubbles:!0,cancelable:!0,composed:!0,button:0}));}}catch{}
        return clickEl(el);
      };
      if(site==="gemini"){
        const MODE_HINT_RE=/(?:carbon|neon|hydrogen|helium|lite|自动|auto|pro|thinking|flash|fast|代码和复杂工作|更深入的分析|日常帮助|轻量|基础)/i;
        const isGeminiModeBtn=(b)=>{
          if(!isActionable(b))return false;
          const s=labelOf(b).toLowerCase();
          return s.includes("打开模式选择器")||s.includes("模式选择器")||s.includes("model selector")||s.includes("mode picker")||s.includes("select model");
        };
        const modeBtn=()=>Array.from(document.querySelectorAll("button, [role=button], .input-area-switch")).find(isGeminiModeBtn)||collectDeepNodes(document.body||document,(el)=>{
          const tag=String(el.tagName||"").toUpperCase();
          const role=String((el.getAttribute&&el.getAttribute("role"))||"");
          return (tag==="BUTTON"||/^button$/i.test(role)||(el.classList&&el.classList.contains("input-area-switch")))&&isGeminiModeBtn(el);
        },25000,isExtUi)[0]||null;
        const menuRoot=()=>{
          const byNgId=Array.from(document.querySelectorAll('div, ng-menu, [role="menu"]')).filter(isVis).find(m=>{
            if(isExtUi(m))return false;
            const mid=String((m.getAttribute&&m.getAttribute("id"))||m.id||"");
            return /^ng-menu-/i.test(mid)&&MODE_HINT_RE.test(labelOf(m));
          });
          if(byNgId)return byNgId;
          return Array.from(document.querySelectorAll('[id^="ng-menu-"], ng-menu, [role="menu"], [role="listbox"], [role="radiogroup"], .gem-menu, .mat-mdc-menu-panel, .cdk-overlay-pane')).filter(isVis).find(m=>{
          if(isExtUi(m))return false;
          const mid=String((m.getAttribute&&m.getAttribute("id"))||m.id||"");
          if(/^ng-menu-/i.test(mid)&&MODE_HINT_RE.test(labelOf(m)))return true;
          if(m.querySelector('[role="radio"], [role="menuitemradio"], [role="option"], input[type="radio"]'))return true;
          const items=Array.from(m.querySelectorAll('[role="menuitem"], .gem-menu-item, .ng-star-inserted, button, li')).filter(isVis);
          return items.some(it=>{const t=labelOf(it);return t.length>0&&t.length<=120&&MODE_HINT_RE.test(t);});
          })||null;
        };
        const optionIn=(root)=>{
          if(!root)return null;
          const explicit=Array.from(root.querySelectorAll('[role="radio"], [role="menuitemradio"], [role="option"], [role="menuitem"], mat-radio-button, [aria-checked], .gem-menu-item, .mat-mdc-menu-item, button')).filter(e=>isVis(e)&&!isExtUi(e));
          const hit1=explicit.find(e=>{const t=labelOf(e);return t.length<=140&&isModelText(t);});
          if(hit1)return hit1;
          const radioInp=Array.from(root.querySelectorAll('input[type="radio"]')).find(inp=>isModelText(labelOf(inp.parentElement||inp)));
          if(radioInp)return radioInp.parentElement||radioInp;
          if(root!==document){
            const directKids=Array.from(root.children||[]).filter(e=>isVis(e)&&!isExtUi(e));
            const hit2=directKids.find(e=>{const t=labelOf(e);return t.length>0&&t.length<=140&&isModelText(t);});
            if(hit2)return hit2;
            const starKids=Array.from(root.querySelectorAll('.ng-star-inserted, li, [tabindex]')).filter(e=>isVis(e)&&!isExtUi(e));
            const hit3=starKids.find(e=>{const t=labelOf(e);return t.length>0&&t.length<=120&&isModelText(t);});
            if(hit3)return hit3;
          }
          return null;
        };
        const btn=modeBtn();
        if(!btn)return {ok:!1,error:"mode_selector_not_found",channelMode:"gemini"};
        const before=labelOf(btn);
        let root=menuRoot();
        try{
          if(!root){
            clickEl(btn);
            root=await waitFor(()=>menuRoot(),900,100);
          }
          if(!root){
            firePointerClick(btn);
            root=await waitFor(()=>menuRoot(),1200,100);
          }
          if(!root){
            try{if(typeof btn.focus==="function")btn.focus();btn.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",code:"ArrowDown",bubbles:!0,cancelable:!0}));}catch{}
            root=await waitFor(()=>menuRoot(),2500,120);
          }
          const opt=optionIn(root||document);
          if(!opt){
            const seenOpts=root?Array.from(root.children||[]).map(c=>labelOf(c)).filter(Boolean).slice(0,8):[];
            return {ok:!1,error:"model_option_not_found",model:wanted,before,menuOpened:!!root,availableOptions:seenOpts,channelMode:"gemini"};
          }
          if(opt.disabled||(opt.getAttribute&&opt.getAttribute("aria-disabled")==="true")){
            return {ok:!1,error:"model_option_disabled",model:wanted,before,menuOpened:!!root,channelMode:"gemini"};
          }
          clickEl(opt);
          await sleep(180);
          const quickBtn=modeBtn();
          if(!quickBtn||!isModelText(labelOf(quickBtn))){firePointerClick(opt);}
          await sleep(350);
          const afterBtn=await waitFor(()=>{const b=modeBtn();return b&&isModelText(labelOf(b))?b:null;},2500,150)||modeBtn();
          const after=labelOf(afterBtn);
          const switchedOk=isModelText(after);
          if(switchedOk){
            try{if(document.documentElement&&document.documentElement.dataset){document.documentElement.dataset.mcpSelectedModel="models/gemini-4-"+wanted;document.documentElement.dataset.mcpSelectedModelTs=String(Date.now());document.documentElement.dataset.mcpSelectedModelApp="";}}catch{}
          }
          return {ok:switchedOk,...(switchedOk?{}:{error:"model_switch_not_reflected"}),model:wanted,before,after,channelMode:"gemini"};
        }finally{
          if(menuRoot()){
            try{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));}catch{}
            await sleep(120);
          }
        }
      }
      if(site==="aistudio_build_app"||site==="aistudio_build_landing"){
        const panel=()=>Array.from(document.querySelectorAll('mat-dialog-container, [role="dialog"], .mat-mdc-dialog-container, .cdk-overlay-pane, [id^="mat-mdc-dialog"], aside')).filter(isVis).find(d=>{
          const s=String(d.textContent||"").toLowerCase();
          if((s.includes("select")&&s.includes("model")&&s.includes("chat"))||s.includes("custom instructions")||s.includes("自定义指令")||s.includes("integrations"))return true;
          return !!d.querySelector("#mat-select-1");
        })||null;
        const findChatTab=(p)=>{
          if(!p)return null;
          return Array.from(p.querySelectorAll('button, [role="tab"], a, li')).filter(isActionable).find(el=>{
            const t=labelOf(el);
            return /^(?:chat|对话|聊天)$/i.test(t);
          })||null;
        };
        const selectIn=(p)=>{
          if(p){
            const sels=Array.from(p.querySelectorAll('mat-select, [role="combobox"]')).filter(isVis);
            const hit=sels.find(x=>{const s=labelOf(x).toLowerCase();return s.includes("select")&&s.includes("model")&&s.includes("chat");});
            if(hit)return hit;
            const byId=p.querySelector("#mat-select-1");
            if(byId&&isVis(byId))return byId;
          }
          const globalHit=Array.from(document.querySelectorAll('mat-select, [role="combobox"]')).filter(isVis).find(x=>{const s=labelOf(x).toLowerCase();return s.includes("select")&&s.includes("model")&&s.includes("chat");});
          if(globalHit)return globalHit;
          const byId=document.querySelector("#mat-select-1");
          if(byId&&isVis(byId))return byId;
          return null;
        };
        const findSettingsBtn=()=>Array.from(document.querySelectorAll("button, [role=button]")).filter(isActionable).find(b=>{
          const s=labelOf(b).toLowerCase();
          return s==="设置"||s==="settings"||s.indexOf("设置 ")==0||s.indexOf("settings ")==0;
        })||null;
        const readSelect=(el)=>{
          if(!el)return "";
          const v=el.querySelector(".mat-mdc-select-value-text, .mat-mdc-select-value");
          return norm((v&&v.textContent)||el.textContent||"");
        };
        const closeSettings=(selEl)=>{
          let closed=!1;
          try{
            let panelEl=panel();
            if(!panelEl&&selEl&&selEl.closest)panelEl=selEl.closest('mat-dialog-container, [role="dialog"], .mat-mdc-dialog-container, .cdk-overlay-pane, [id^="mat-mdc-dialog"], aside');
            if(panelEl){
              const closeBtn=Array.from(panelEl.querySelectorAll("button")).filter(b=>isVis(b)&&/关闭|close/i.test(labelOf(b)))[0]||null;
              if(closeBtn){clickEl(closeBtn);closed=true;}
            }
            if(!closed){try{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));closed=true;}catch{}}
          }catch{}
          return closed;
        };
        let p=panel();
        let sel=selectIn(p);
        let openedByUs=!1;
        if(!sel){
          const sb=findSettingsBtn();
          if(!sb)return {ok:!1,error:"build_settings_button_not_found",channelMode:site};
          clickEl(sb);
          openedByUs=!0;
          await waitFor(()=>panel()||selectIn(null),4000,120);
          p=panel();
          sel=selectIn(p);
          if(!sel&&p){
            const chatTab=findChatTab(p);
            if(chatTab){
              clickEl(chatTab);
              sel=await waitFor(()=>selectIn(panel()),4000,120);
            }
          }
          if(!sel)sel=await waitFor(()=>selectIn(panel()),3000,120);
        }
        let closed=!1;
        try{
          if(!sel)return {ok:!1,error:"build_model_selector_not_found",channelMode:site};
          const before=readSelect(sel);
          const trigger=sel.querySelector(".mat-mdc-select-trigger")||sel;
          clickEl(trigger);
          let opt=await waitFor(()=>Array.from(document.querySelectorAll('mat-option, .mat-mdc-option, [role="option"]')).filter(isVis).find(o=>isModelText(labelOf(o)))||null,2500,100);
          if(!opt){
            clickEl(sel);
            opt=await waitFor(()=>Array.from(document.querySelectorAll('mat-option, .mat-mdc-option, [role="option"]')).filter(isVis).find(o=>isModelText(labelOf(o)))||null,4000,120);
          }
          if(!opt)return {ok:!1,error:"model_option_not_found",model:wanted,before,channelMode:site};
          clickEl(opt);
          await sleep(400);
          const after=await waitFor(()=>{const v=readSelect(sel);return isModelText(v)?v:null;},2000,150)||readSelect(sel);
          if(isModelText(after)){
            try{
              if(document.documentElement&&document.documentElement.dataset){
                const m=String(location.pathname||"").match(/\/(?:app\/)?apps\/([^/?#]+)/i);
                document.documentElement.dataset.mcpSelectedModel="models/gemini-4-"+wanted;
                document.documentElement.dataset.mcpSelectedModelTs=String(Date.now());
                document.documentElement.dataset.mcpSelectedModelApp=m?m[1]:"";
              }
            }catch{}
          }
          closed=closeSettings(sel);
          await sleep(250);
          return {ok:isModelText(after),model:wanted,before,after,channelMode:site,settingsClosed:closed};
        }finally{
          if((openedByUs||panel())&&!closed){
            closeSettings(sel);
            await sleep(150);
          }
        }
      }
      return {ok:!1,error:"select_model_unsupported_page",channelMode:site};
    }
    if(sub==="stop"){
      const clickCancelConfirm=()=>{
        const dlgs=Array.from(document.querySelectorAll('mat-dialog-container, [role="dialog"]')).filter(isVis);
        for(const dlg of dlgs){
          const btns=Array.from(dlg.querySelectorAll("button")).filter(b=>isVis(b)&&!b.disabled);
          for(const b of btns){
            const t=String((b.getAttribute("aria-label")||"")+" "+(b.textContent||"")).trim();
            if(/是[，,]?\s*取消|Yes[,.]?\s*cancel|Confirm\s*cancel|Cancel\s*response/i.test(t)){
              b.click();
              return !0;
            }
          }
        }
        return !1;
      };
      if(clickCancelConfirm())return {ok:!0,stopped:!0,confirmedDialog:!0};
      const btn=findStopBtn(adapter);
      if(!btn)return {ok:!0,stopped:!1,reason:"no_visible_stop_button"};
      btn.click();
      await new Promise(r=>setTimeout(r,300));
      const confirmedDialog=clickCancelConfirm();
      return {ok:!0,stopped:!0,confirmedDialog};
    }
    if(sub==="dismiss_alert"){
      if(window.__mcpWatchdog&&typeof window.__mcpWatchdog.dismissAlert==="function")window.__mcpWatchdog.dismissAlert();
      return {ok:!0,dismissed:!0};
    }
    if(sub==="new_chat"){
      const isExtN=(el)=>!!(el&&el.closest("#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block"));
      const isComposerN=(el)=>!!(el&&el.closest(".input-container, .prompt-box-container, ms-applet-generator-form, footer"));
      const NEW_CHAT_RE=/^(?:新对话|新建对话|开始新对话|开启新对话|New\s*chat|Start\s*(?:a\s*)?new\s*chat|New\s*conversation)$/i;
      const getBtnLabel=(b)=>String((b.getAttribute("aria-label")||"")+" "+(b.getAttribute("mattooltip")||"")+" "+(b.getAttribute("title")||"")).replace(/\s+/g," ").trim();
      const getBtnText=(b)=>String(b.textContent||"").replace(/\s+/g," ").trim();
      const scanScope=(sc)=>Array.from(sc.querySelectorAll("button")).filter(b=>isVis(b)&&!b.disabled&&b.getAttribute("aria-disabled")!=="true"&&!isExtN(b)&&!isComposerN(b));
      const chatHost=document.querySelector("ms-code-assistant-chat")||document;
      const cands=scanScope(chatHost);
      let plusBtn=cands.find(b=>{
        const lbl=getBtnLabel(b);
        const txt=getBtnText(b);
        return NEW_CHAT_RE.test(lbl)||NEW_CHAT_RE.test(txt)||/新对话|New\s*chat/i.test(lbl);
      })||null;
      if(!plusBtn&&chatHost!==document){
        plusBtn=scanScope(document).find(b=>{
          const lbl=getBtnLabel(b);
          return NEW_CHAT_RE.test(lbl)||/新对话|New\s*chat/i.test(lbl);
        })||null;
      }
      if(!plusBtn){
        return {ok:!1,error:"in_app_new_chat_button_not_found",channelMode:getChannelMode(),url:location.href};
      }
      const turnCountBefore=collectTurns(getChatRoot(),getChannelMode(),1).totalTurnNodes;
      const btnLabel=getBtnLabel(plusBtn)||getBtnText(plusBtn)||"+";
      plusBtn.click();
      let clickedMenuItem=!1;
      await new Promise(r=>setTimeout(r,300));
      const menus=Array.from(document.querySelectorAll('.mat-mdc-menu-panel, .cdk-overlay-pane [role="menu"], [role="menu"]')).filter(el=>isVis(el)&&!isExtN(el));
      for(const m of menus){
        const items=Array.from(m.querySelectorAll('button, [role="menuitem"], a, li')).filter(el=>isVis(el)&&!el.disabled&&el.getAttribute("aria-disabled")!=="true"&&!isExtN(el));
        const hit=items.find(el=>{
          const t=String((el.getAttribute("aria-label")||"")+" "+(el.textContent||"")).replace(/\s+/g," ").trim();
          return NEW_CHAT_RE.test(t)||/新对话|新建对话|New\s*chat/i.test(t);
        });
        if(hit){
          hit.click();
          clickedMenuItem=!0;
          await new Promise(r=>setTimeout(r,300));
          break;
        }
      }
      let turnCountAfter=collectTurns(getChatRoot(),getChannelMode(),1).totalTurnNodes;
      for(let i=0;i<8&&turnCountAfter>0;i++){
        await new Promise(r=>setTimeout(r,250));
        turnCountAfter=collectTurns(getChatRoot(),getChannelMode(),1).totalTurnNodes;
      }
      if(turnCountBefore>0&&turnCountAfter>=turnCountBefore){
        return {
          ok:!1,
          error:"in_app_new_chat_did_not_reset",
          label:btnLabel,
          clickedMenuItem,
          turnCountBefore,
          turnCountAfter,
          channelMode:getChannelMode(),
          url:location.href
        };
      }
      if(window.__mcpWatchdog){
        try{if(typeof window.__mcpWatchdog.dismissAlert==="function")window.__mcpWatchdog.dismissAlert();}catch{}
        try{
          if(typeof window.__mcpWatchdog.resetSession==="function")window.__mcpWatchdog.resetSession("new-chat");
          else if(typeof window.__mcpWatchdog.markActivity==="function")window.__mcpWatchdog.markActivity("new-chat");
        }catch{}
      }
      try{if(document.documentElement)document.documentElement.removeAttribute("data-mcp-token-usage");}catch{}
      try{window.dispatchEvent(new CustomEvent("mcp-token-tap-reset"));}catch{}
      clearExtChips();
      window.__mcpPendingInsertSince=0;
      return {
        ok:!0,
        mode:"in_app_new_chat",
        label:btnLabel,
        clickedMenuItem,
        turnCountBefore,
        turnCountAfter,
        channelMode:getChannelMode(),
        url:location.href
      };
    }
    if(sub==="start_research"){
      const btns=Array.from(document.querySelectorAll("button")).filter(b=>isVis(b)&&!b.disabled&&!b.closest("#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar"));
      for(const b of btns){
        const lbl=((b.getAttribute("aria-label")||"")+" "+(b.textContent||"")).trim();
        if(/^(?:开始研究|Start\s*research|开始深度研究)$/i.test(lbl)){
          b.click();
          if(window.__mcpWatchdog&&typeof window.__mcpWatchdog.markActivity==="function")window.__mcpWatchdog.markActivity("start-research");
          return {ok:!0,started:!0,label:lbl};
        }
      }
      return {ok:!1,error:"start_research_button_not_found"};
    }
    if(sub==="rescue"){
      const root=getChatRoot();
      const {lastBoundary}=getLastBoundary(root);
      const execBtns=Array.from(root.querySelectorAll(".function-block")).filter(b=>{
        if(!b.isConnected||!isAfter(b,lastBoundary))return!1;
        if(b.classList.contains("exec-running")||b.classList.contains("exec-success")||b.classList.contains("exec-error"))return!1;
        const btn=b.querySelector(".execute-button");
        return!!(btn&&!btn.disabled&&isVis(btn));
      }).map(b=>b.querySelector(".execute-button")).filter(Boolean);
      if(execBtns.length>0){
        for(const btn of execBtns){
          btn.setAttribute("data-mcp-watchdog-exec","1");
          btn.click();
          await new Promise(r=>setTimeout(r,220));
        }
        return {ok:!0,rescueAction:"clicked_execute_buttons",count:execBtns.length};
      }
      const draft=readDraft(adapter);
      const chipList=getExtChips();
      const _hasResFn=(window.__mcpWatchdog&&typeof window.__mcpWatchdog.hasStructuredToolResult==="function")?window.__mcpWatchdog.hasStructuredToolResult:(s)=>String(s||"").includes("<function_result");
      const hasRes=_hasResFn(draft)||chipList.some(c=>c&&(c.source==="tool-result"||_hasResFn(c.text)));
      const hasPlainStuckDraft=draft.trim().length>0&&!findStopBtn(adapter);
      if((hasRes||hasPlainStuckDraft)&&adapter&&typeof adapter.submitForm==="function"){
        let rescueModelHeal=null;
        let rescueTripleCheck=null;
        let rescueForceClick=null;
        let rescueConfirmedExhausted=!1;
        let subOk=!1;
        const rescueMode=getChannelMode();
        if(rescueMode.startsWith("aistudio_build")){
          const rPreDiag=collectSubmitDiagnostics(adapter,rescueMode);
          if(rPreDiag.sendButtonFound&&!rPreDiag.sendButtonEnabled){
            rescueTripleCheck=evaluateBuildQuotaTripleCheck(rPreDiag,pl);
            if(rescueTripleCheck.confirmedExhausted){
              rescueConfirmedExhausted=!0;
            }else{
              fireMainComposerSync();
              await new Promise(r=>setTimeout(r,100));
              const rSyncDiag=collectSubmitDiagnostics(adapter,rescueMode);
              if(rSyncDiag._sendBtnRef&&!rSyncDiag.sendButtonEnabled){
                try{if(typeof Qn==="function"&&Qn()&&typeof od==="function")od();}catch{}
                rescueForceClick=await mechanicalForceClickSendButton(rSyncDiag._sendBtnRef,adapter,rescueMode,2);
                if(rescueForceClick.succeeded){
                  subOk=!0;
                }else{
                  rescueModelHeal=await healBuildModelIfDisabled(pl.desiredModel||"carbon",adapter,draft);
                }
              }
            }
          }
        }
        if(!subOk&&!rescueConfirmedExhausted){
          try{if(typeof Qn==="function"&&Qn()&&typeof od==="function")od();}catch{}
          subOk=await adapter.submitForm({submissionKind:"auto",canProceed:()=>!0})!==!1;
          await new Promise(r=>setTimeout(r,700));
        }
        if(!rescueConfirmedExhausted&&readDraft(adapter).trim().length>0&&!findStopBtn(adapter)){
          const rMidDiag=collectSubmitDiagnostics(adapter,rescueMode);
          if(rescueMode.startsWith("aistudio_build")){
            rescueTripleCheck=evaluateBuildQuotaTripleCheck(rMidDiag,pl);
            if(rescueTripleCheck.confirmedExhausted){
              rescueConfirmedExhausted=!0;
              subOk=!1;
            }
          }
          if(!rescueConfirmedExhausted){
            if(rescueMode.startsWith("aistudio_build")&&!rescueModelHeal&&rMidDiag.sendButtonFound&&!rMidDiag.sendButtonEnabled){
              rescueModelHeal=await healBuildModelIfDisabled(pl.desiredModel||"carbon",adapter,readDraft(adapter));
            }
            const rPostDiag=collectSubmitDiagnostics(adapter,rescueMode);
            if(rescueMode.startsWith("aistudio_build"))rescueTripleCheck=evaluateBuildQuotaTripleCheck(rPostDiag,pl);
            if(rPostDiag._sendBtnRef&&rPostDiag.sendButtonEnabled){
              try{rPostDiag._sendBtnRef.click();subOk=!0;}catch{}
            }else if(rescueMode.startsWith("aistudio_build")&&rPostDiag._sendBtnRef&&rescueTripleCheck&&rescueTripleCheck.shouldForceClick){
              rescueForceClick=await mechanicalForceClickSendButton(rPostDiag._sendBtnRef,adapter,rescueMode,2);
              if(rescueForceClick.succeeded)subOk=!0;
            }else{
              try{const r2=await adapter.submitForm({submissionKind:"user",canProceed:()=>!0})!==!1;if(r2)subOk=!0;}catch{}
            }
            await new Promise(r=>setTimeout(r,350));
            if(readDraft(adapter).trim().length>0&&!findStopBtn(adapter))subOk=!1;
          }
        }
        if(subOk)window.__mcpLastSubmitAt=Date.now();
        const rFinalDiag=subOk?null:stripDiagInternal(collectSubmitDiagnostics(adapter,rescueMode));
        if(rFinalDiag&&rescueModelHeal)rFinalDiag.modelAutoHeal=rescueModelHeal;
        if(rFinalDiag&&rescueTripleCheck)rFinalDiag.buildQuotaTripleCheck=rescueTripleCheck;
        if(rFinalDiag&&rescueForceClick)rFinalDiag.forceClick=rescueForceClick;
        const rFail=subOk?null:classifySubmitFailure(rFinalDiag,rescueModelHeal,rescueTripleCheck);
        return {
          ok:subOk,
          rescueAction:hasRes?"submitted_stuck_composer":"submitted_stuck_draft",
          submitted:subOk,
          ...(rescueModelHeal?{modelAutoHeal:rescueModelHeal}:{}),
          ...(rescueTripleCheck?{buildQuotaTripleCheck:rescueTripleCheck}:{}),
          ...(rescueForceClick?{forceClick:rescueForceClick}:{}),
          ...(rFail?{error:rFail.error,hint:rFail.hint,submitDiagnostics:rFinalDiag}:{})
        };
      }
      const insBtns=Array.from(root.querySelectorAll(".insert-result-button")).filter(b=>b.isConnected&&isAfter(b,lastBoundary)&&!b.disabled&&!b.classList.contains("insert-success")&&isVis(b));
      if(insBtns.length>0){
        for(const ib of insBtns){
          ib.setAttribute("data-mcp-wd-batch-insert","1");
          ib.click();
          await new Promise(r=>setTimeout(r,260));
        }
        let subOk=!1;
        if(adapter&&typeof adapter.submitForm==="function"){
          await new Promise(r=>setTimeout(r,280));
          try{if(typeof Qn==="function"&&Qn()&&typeof od==="function")od();}catch{}
          try{subOk=await adapter.submitForm({submissionKind:"auto",canProceed:()=>!0})!==!1;}catch{}
        }
        if(subOk)window.__mcpLastSubmitAt=Date.now();
        return {ok:!0,rescueAction:"batch_inserted_results",count:insBtns.length,submitted:subOk};
      }
      const retryBtns=Array.from(root.querySelectorAll("button, [role=button]")).filter(b=>{
        if(!b.isConnected||!isVis(b)||b.disabled||b.closest("#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar, .function-block, .function-results-panel"))return!1;
        if(lastBoundary&&!isAfter(b,lastBoundary))return!1;
        const lbl=String((b.getAttribute&&b.getAttribute("aria-label"))||b.textContent||"").replace(/\s+/g," ").trim();
        return /^(?:retry|try\s+again|重试|再试一次)$/i.test(lbl);
      });
      if(retryBtns.length>0){
        const rb=retryBtns[retryBtns.length-1];
        rb.click();
        return {ok:!0,rescueAction:"clicked_retry_button",count:1};
      }
      if(window.__mcpWatchdog&&typeof window.__mcpWatchdog.tick==="function"){
        await window.__mcpWatchdog.tick();
        return {ok:!0,rescueAction:"watchdog_tick"};
      }
      return {ok:!0,rescueAction:"noop"};
    }
    if(sub==="retry_error"){
      const root=getChatRoot();
      const {lastBoundary}=getLastBoundary(root);
      const retryBtns=Array.from(root.querySelectorAll("button, [role=button]")).filter(b=>{
        if(!b.isConnected||!isVis(b)||b.disabled||b.closest("#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar, .function-block, .function-results-panel"))return!1;
        if(lastBoundary&&!isAfter(b,lastBoundary))return!1;
        const lbl=String((b.getAttribute&&b.getAttribute("aria-label"))||b.textContent||"").replace(/\s+/g," ").trim();
        return /^(?:retry|try\s+again|重试|再试一次)$/i.test(lbl);
      });
      if(retryBtns.length>0){
        retryBtns[retryBtns.length-1].click();
        return {ok:!0,action:"retry_error",clicked:!0};
      }
      return {ok:!1,action:"retry_error",error:"retry_button_not_found"};
    }
    if(sub==="download_zip"){
      const isBuildPage=getChannelMode()==="aistudio_build_app"||(!isSilentBridgeOnly()&&typeof pr==="function"&&pr());
      if(!isBuildPage){
        return {ok:!1,action:"download_zip",error:"only_supported_on_aistudio_build",channelMode:getChannelMode()};
      }
      const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
      const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
      const waitFor=async(fn,ms=2600,step=100)=>{
        const end=Date.now()+ms;
        while(Date.now()<end){
          let v=null;
          try{v=fn();}catch{}
          if(v)return v;
          await sleep(step);
        }
        try{return fn()||null;}catch{return null;}
      };
      const isExtUi=(el)=>!!(el&&el.closest&&el.closest("#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block, .function-results-panel"));
      const isActionable=(el)=>!!(el&&el.isConnected&&isVis(el)&&!el.disabled&&el.getAttribute("aria-disabled")!=="true"&&!isExtUi(el));
      const labelOf=(el)=>{
        if(!el)return "";
        const aria=String((el.getAttribute&&el.getAttribute("aria-label"))||"");
        const tip=String((el.getAttribute&&(el.getAttribute("mattooltip")||el.getAttribute("data-tooltip")||el.getAttribute("title")))||"");
        const txt=String(el.textContent||"");
        return norm([aria,tip,txt].filter(Boolean).join(" "));
      };
      const triggerClick=(el)=>{
        if(!el)return!1;
        try{if(typeof el.focus==="function")el.focus();}catch{}
        try{
          el.dispatchEvent(new PointerEvent("pointerdown",{bubbles:!0,cancelable:!0}));
          el.dispatchEvent(new MouseEvent("mousedown",{bubbles:!0,cancelable:!0}));
          el.dispatchEvent(new PointerEvent("pointerup",{bubbles:!0,cancelable:!0}));
          el.dispatchEvent(new MouseEvent("mouseup",{bubbles:!0,cancelable:!0}));
        }catch{}
        try{el.click();return!0;}catch{return!1;}
      };
      const isControlChecked=(el)=>{
        if(!el)return!1;
        if(el.getAttribute("aria-checked")==="true"||el.getAttribute("aria-selected")==="true"||el.getAttribute("aria-pressed")==="true")return!0;
        if(el.classList&&(el.classList.contains("mat-button-toggle-checked")||el.classList.contains("mdc-tab--active")||el.classList.contains("active")||el.classList.contains("selected")))return!0;
        if(el.closest&&el.closest(".mat-button-toggle-checked, .mdc-tab--active, [aria-checked='true'], [aria-selected='true']"))return!0;
        try{if(el.querySelector&&el.querySelector("input[type='radio']:checked"))return!0;}catch{}
        return!1;
      };
      const findCodeViewToggle=()=>{
        const candidates=Array.from(document.querySelectorAll('[role="radio"], [role="tab"], mat-button-toggle button, mat-button-toggle, button')).filter(isActionable);
        for(const el of candidates){
          const aria=norm((el.getAttribute&&el.getAttribute("aria-label"))||"");
          const rawTxt=norm(el.textContent||"");
          const iconTxt=norm(el.querySelector&&el.querySelector("mat-icon, .material-symbols-outlined, .material-icons")?.textContent||"");
          const cleanTxt=iconTxt&&rawTxt.toLowerCase().startsWith(iconTxt.toLowerCase())?norm(rawTxt.slice(iconTxt.length)):rawTxt;
          if(/^(?:code|code\s*view|code\s*editor|代码|代码视图)$/i.test(aria)||/^(?:code|代码|代码视图)$/i.test(cleanTxt)||/^(?:code\s+code|code\s+代码)$/i.test(rawTxt)){
            return el.tagName==="MAT-BUTTON-TOGGLE"?(el.querySelector("button")||el):el;
          }
        }
        return null;
      };
      const findExportBtn=()=>{
        const btns=Array.from(document.querySelectorAll('button, [role="button"]')).filter(isActionable);
        for(const b of btns){
          const lbl=labelOf(b);
          if(/export\s*options|导出选项|export\s*app|导出应用|download\s*options|下载选项/i.test(lbl)){
            return {el:b,label:lbl,direct:!1};
          }
        }
        for(const b of btns){
          const lbl=labelOf(b);
          if(/download\s*(?:as\s*)?(?:a\s*)?\.?zip(?:\s*file)?|下载为?\s*\.?zip|导出为?\s*\.?zip|^download\s*app$|^下载应用$/i.test(lbl)){
            const hasPopup=!!(b.getAttribute("aria-haspopup")||b.classList.contains("mat-mdc-menu-trigger")||b.classList.contains("mat-menu-trigger"));
            return {el:b,label:lbl,direct:!hasPopup};
          }
        }
        return null;
      };
      let switchedToCodeView=!1;
      const codeToggle=findCodeViewToggle();
      if(codeToggle&&!isControlChecked(codeToggle)){
        triggerClick(codeToggle);
        switchedToCodeView=!0;
        await waitFor(()=>isControlChecked(codeToggle)||!!findExportBtn(),1800,90);
        await sleep(120);
      }else if(!findExportBtn()&&codeToggle){
        triggerClick(codeToggle);
        switchedToCodeView=!0;
        await waitFor(()=>!!findExportBtn(),1500,90);
      }
      const dismissOpenMenus=async()=>{
        const openPanels=Array.from(document.querySelectorAll('.cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]')).filter(isVis);
        if(openPanels.length>0){
          try{document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:!0}));}catch{}
          const bd=document.querySelector('.cdk-overlay-container .cdk-overlay-backdrop');
          if(bd){try{bd.click();}catch{}}
          await sleep(90);
        }
      };
      await dismissOpenMenus();
      const expTarget=await waitFor(()=>findExportBtn(),2400,100);
      if(!expTarget){
        return {ok:!1,action:"download_zip",error:"export_options_button_not_found",switchedToCodeView};
      }
      const zipTapReady=!!(document.documentElement&&document.documentElement.dataset&&document.documentElement.dataset.mcpZipTapReady==="1"&&pl.disableBlobCapture!==!0);
      const capTimeoutMs=typeof pl.blobCaptureTimeoutMs==="number"&&pl.blobCaptureTimeoutMs>500?pl.blobCaptureTimeoutMs:18000;
      let zipCapPromise=null;
      let cleanupZipCap=()=>{};
      if(zipTapReady){
        const reqId="zip_"+Date.now()+"_"+Math.random().toString(36).slice(2,8);
        zipCapPromise=new Promise((resolve)=>{
          let settled=!1;
          const timer=setTimeout(()=>{if(!settled){settled=!0;window.removeEventListener("__mcp_zip_blob_captured",onCap);resolve({ok:!1,timedOut:!0,error:"zip_blob_capture_timeout"});}},capTimeoutMs);
          function onCap(ev){
            const d=ev&&ev.detail;
            if(!d||d.requestId!==reqId||settled)return;
            settled=!0;
            clearTimeout(timer);
            window.removeEventListener("__mcp_zip_blob_captured",onCap);
            resolve(d);
          }
          cleanupZipCap=()=>{if(!settled){settled=!0;clearTimeout(timer);window.removeEventListener("__mcp_zip_blob_captured",onCap);resolve(null);}};
          window.addEventListener("__mcp_zip_blob_captured",onCap);
          try{window.dispatchEvent(new CustomEvent("__mcp_arm_zip_capture",{detail:{requestId:reqId,timeoutMs:capTimeoutMs,suppressNativeDownload:pl.suppressNativeDownload!==!1}}));}catch{}
        });
      }
      const findZipMenuItem=()=>{
        const scopes=Array.from(document.querySelectorAll('.cdk-overlay-container, .cdk-overlay-pane, .mat-mdc-menu-panel, [role="menu"]'));
        const pool=scopes.length>0
          ?scopes.flatMap(s=>Array.from(s.querySelectorAll('[role="menuitem"], button.mat-mdc-menu-item, .mat-mdc-menu-item, a[download], button, a')))
          :Array.from(document.querySelectorAll('[role="menuitem"], button.mat-mdc-menu-item, .mat-mdc-menu-item'));
        for(const item of pool){
          if(item===expTarget.el||!isActionable(item))continue;
          const lbl=labelOf(item);
          if(/download\s*(?:as\s*)?(?:a\s*)?\.?zip(?:\s*file)?|下载为?\s*\.?zip|导出为?\s*\.?zip|\.zip\s*file|\.zip\s*文件|^download\s*app$|^下载应用$/i.test(lbl)){
            return {el:item,label:lbl};
          }
        }
        return null;
      };
      let menuItemLabel=expTarget.label;
      triggerClick(expTarget.el);
      if(!expTarget.direct){
        let zipMenuItem=await waitFor(findZipMenuItem,1600,80);
        if(!zipMenuItem){
          triggerClick(expTarget.el);
          zipMenuItem=await waitFor(findZipMenuItem,2000,80);
        }
        if(!zipMenuItem){
          cleanupZipCap();
          return {ok:!1,action:"download_zip",error:"download_zip_menu_item_not_found",switchedToCodeView,exportButtonLabel:expTarget.label};
        }
        menuItemLabel=zipMenuItem.label;
        triggerClick(zipMenuItem.el);
      }
      if(zipCapPromise){
        const cap=await zipCapPromise;
        await dismissOpenMenus();
        if(window.__mcpWatchdog&&typeof window.__mcpWatchdog.markActivity==="function")window.__mcpWatchdog.markActivity("download-zip");
        if(cap&&cap.ok&&cap.dataBase64){
          return {ok:!0,action:"download_zip",clicked:!0,direct:!!expTarget.direct,switchedToCodeView,exportButtonLabel:expTarget.label,menuItemLabel,captureMode:"main_world_blob_tap",blobCaptured:!0,fileName:cap.fileName||"aistudio-build-export.zip",byteLength:cap.byteLength||0,magicHex:cap.magicHex||"",mimeType:cap.mimeType||"application/zip",dataBase64:cap.dataBase64,tabHidden:!!document.hidden};
        }
        if(cap&&!cap.timedOut){
          return {ok:!1,action:"download_zip",clicked:!0,direct:!!expTarget.direct,switchedToCodeView,exportButtonLabel:expTarget.label,menuItemLabel,blobCaptured:!1,error:cap.error||"zip_blob_capture_failed",captureDiagnostics:cap,tabHidden:!!document.hidden};
        }
        if(pl.requireBlobCapture===!0){
          return {ok:!1,action:"download_zip",clicked:!0,direct:!!expTarget.direct,switchedToCodeView,exportButtonLabel:expTarget.label,menuItemLabel,blobCaptured:!1,error:"zip_blob_capture_timeout",tabHidden:!!document.hidden};
        }
        return {ok:!0,action:"download_zip",clicked:!0,direct:!!expTarget.direct,switchedToCodeView,exportButtonLabel:expTarget.label,menuItemLabel,blobCaptured:!1,captureWarning:"blob_tap_timeout_fallback_to_disk_poll",tabHidden:!!document.hidden};
      }
      await sleep(150);
      if(window.__mcpWatchdog&&typeof window.__mcpWatchdog.markActivity==="function")window.__mcpWatchdog.markActivity("download-zip");
      return {ok:!0,action:"download_zip",clicked:!0,direct:!!expTarget.direct,blobCaptured:!1,switchedToCodeView,exportButtonLabel:expTarget.label,menuItemLabel};
    }
    return {ok:!1,error:"unknown_intervene_action:"+sub};
  }
  if(action==="custom_instructions"){
    if(!getChannelMode().startsWith("aistudio_build")&&!(!isSilentBridgeOnly()&&typeof pr==="function"&&pr())){
      return {ok:!1,error:"only_supported_on_aistudio_build",channelMode:getChannelMode()};
    }
    const mode=String(pl.mode||"get").toLowerCase();
    if(mode==="set")window.__mcpAgentManagedTab=!0;
    const waitFor=async(fn,ms=3000)=>{
      const end=Date.now()+ms;
      while(Date.now()<end){
        const v=fn();
        if(v)return v;
        await new Promise(r=>setTimeout(r,100));
      }
      return fn();
    };
    const isExtEl=(el)=>!!(el&&el.closest("#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block"));
    const findDrawerTextarea=()=>{
      const exact=document.querySelector('#custom-si-textarea, textarea.custom-system-instructions-textarea');
      if(exact&&isVis(exact)&&!isExtEl(exact)){
        const panel=exact.closest('mat-dialog-container, [role="dialog"], .cdk-overlay-pane')||exact.parentElement||document;
        return {ta:exact,panel};
      }
      const dialogs=Array.from(document.querySelectorAll('mat-dialog-container, [role="dialog"]')).filter(d=>isVis(d)&&!isExtEl(d));
      for(const dlg of dialogs){
        const ta=dlg.querySelector("textarea");
        if(ta&&isVis(ta)&&!ta.closest("ms-applet-generator-form, ms-code-assistant-chat")){
          return {ta,panel:dlg};
        }
      }
      return null;
    };
    const findCloseBtn=(scope)=>{
      const root=scope||document;
      const exact=root.querySelector('button[aria-label="关闭面板"], button[aria-label="Close panel"], button[aria-label="Close"]');
      if(exact&&isVis(exact)&&!isExtEl(exact)&&!exact.disabled)return exact;
      const btns=Array.from(root.querySelectorAll("button")).filter(b=>isVis(b)&&!isExtEl(b)&&!b.disabled);
      for(const b of btns){
        const lbl=((b.getAttribute("aria-label")||"")+" "+(b.textContent||"")).trim();
        const icon=(b.querySelector("mat-icon, .material-symbols-outlined, .material-icons")?.textContent||"").trim().toLowerCase();
        if(/^(?:取消|Cancel)$/i.test(lbl))return b;
        if(icon==="close"||/^(?:close|关闭|关闭面板|×|✕)$/i.test(lbl))return b;
      }
      return null;
    };
    const closePanel=async()=>{
      for(let step=0;step<3;step++){
        const dialogs=Array.from(document.querySelectorAll('mat-dialog-container, [role="dialog"]')).filter(d=>isVis(d)&&!isExtEl(d));
        const topDlg=dialogs.length?dialogs[dialogs.length-1]:null;
        if(!topDlg)break;
        const cb=findCloseBtn(topDlg);
        if(!cb)break;
        cb.click();
        await new Promise(r=>setTimeout(r,240));
      }
    };
    const findCustomInstrRow=()=>{
      const exact=document.querySelector('button[aria-label="View or modify system instructions"], button[aria-label*="system instructions" i]');
      if(exact&&isVis(exact)&&!isExtEl(exact))return exact;
      const dialogs=Array.from(document.querySelectorAll('mat-dialog-container, [role="dialog"]')).filter(d=>isVis(d)&&!isExtEl(d));
      for(const dlg of dialogs){
        const cands=Array.from(dlg.querySelectorAll('button, [role="button"], .card-container')).filter(el=>isVis(el)&&!isExtEl(el));
        for(const el of cands){
          const t=((el.getAttribute("aria-label")||"")+" "+(el.textContent||"")).trim();
          if(/Custom instructions|View or modify system instructions|自定义指令/i.test(t))return el;
        }
      }
      return null;
    };
    const findHeaderSettingsGear=()=>{
      const exactBtns=Array.from(document.querySelectorAll('button[aria-label="设置"], button[aria-label="Settings"]')).filter(b=>isVis(b)&&!isExtEl(b)&&!b.disabled&&!b.closest('mat-dialog-container, [role="dialog"], [class*="usage"], [class*="subscription"], ms-applet-generator-form, ms-code-assistant-chat'));
      if(exactBtns.length>0)return exactBtns[0];
      const btns=Array.from(document.querySelectorAll("button")).filter(b=>isVis(b)&&!isExtEl(b)&&!b.disabled);
      const hits=[];
      for(const b of btns){
        if(b.closest('mat-dialog-container, [role="dialog"], [class*="usage"], [class*="subscription"], ms-applet-generator-form, ms-code-assistant-chat'))continue;
        const lbl=((b.getAttribute("aria-label")||"")+" "+(b.getAttribute("mattooltip")||"")+" "+(b.textContent||"")).trim();
        const icon=(b.querySelector("mat-icon, .material-symbols-outlined, .material-icons")?.textContent||"").trim().toLowerCase();
        if(icon==="settings"||/\bsettings\b|设置/i.test(lbl)){
          const rect=typeof b.getBoundingClientRect==="function"?b.getBoundingClientRect():{top:0};
          hits.push({b,top:rect.top});
        }
      }
      hits.sort((a,b)=>a.top-b.top);
      return hits.length?hits[0].b:null;
    };
    const findChatSettingsTab=()=>{
      const dialogs=Array.from(document.querySelectorAll('mat-dialog-container, [role="dialog"]')).filter(d=>isVis(d)&&!isExtEl(d));
      for(const dlg of dialogs){
        const tabs=Array.from(dlg.querySelectorAll('button, [role="tab"]')).filter(b=>isVis(b)&&!isExtEl(b)&&!b.disabled);
        for(const b of tabs){
          const t=String((b.getAttribute("aria-label")||"")+" "+(b.textContent||"")).replace(/\s+/g," ").trim();
          if(/^(?:[•·●]\s*)?(?:Chat|聊天|对话)$/i.test(t)||/\bChat\b/i.test(String(b.textContent||"").trim())&&String(b.textContent||"").trim().length<=16)return b;
        }
      }
      return null;
    };
    let found=findDrawerTextarea();
    if(!found){
      let row=findCustomInstrRow();
      if(!row){
        const gear=findHeaderSettingsGear();
        if(!gear){
          if(getChannelMode()==="aistudio_build_landing")return {ok:!1,error:"custom_instructions_requires_app_page",hint:"Global Custom instructions dialog is only available inside an /apps/<id> page, not on the /apps landing page. Send the first prompt (or open any /apps/<id> tab) and call web_build_instructions again."};
          return {ok:!1,error:"settings_gear_not_found"};
        }
        gear.click();
        row=await waitFor(findCustomInstrRow,1200);
        if(!row){
          const chatTab=await waitFor(findChatSettingsTab,1200);
          if(chatTab){
            chatTab.click();
            row=await waitFor(findCustomInstrRow,2200);
          }
        }
      }
      if(!row){
        await closePanel();
        if(getChannelMode()==="aistudio_build_landing")return {ok:!1,error:"custom_instructions_requires_app_page",hint:"Global Custom instructions dialog is only available inside an /apps/<id> page, not on the /apps landing page."};
        return {ok:!1,error:"custom_instructions_row_not_found"};
      }
      row.click();
      found=await waitFor(findDrawerTextarea,3000);
    }
    if(!found)return {ok:!1,error:"custom_instructions_textarea_not_found"};
    const {ta,panel}=found;
    const prevVal=String(ta.value||"");
    if(mode==="get"){
      await closePanel();
      return {ok:!0,mode:"get",instructions:prevVal,length:prevVal.length};
    }
    const findActionBtn=(re)=>{
      const scopes=[panel,document].filter(Boolean);
      for(const sc of scopes){
        const btns=Array.from(sc.querySelectorAll("button")).filter(b=>isVis(b)&&!isExtEl(b));
        for(const b of btns){
          const lbl=((b.getAttribute("aria-label")||"")+" "+(b.textContent||"")).trim();
          if(re.test(lbl))return b;
        }
      }
      return null;
    };
    const isEnabledBtn=(b)=>!!(b&&!b.disabled&&b.getAttribute("aria-disabled")!=="true"&&!b.classList.contains("mat-mdc-button-disabled"));
    if(mode==="reset"){
      const resetBtn=findActionBtn(/^(?:重置|Reset)$/i);
      if(resetBtn&&isEnabledBtn(resetBtn)){
        resetBtn.click();
        await new Promise(r=>setTimeout(r,250));
      }else{
        const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")?.set;
        try{ta.focus();}catch{}
        if(setter)setter.call(ta,"");else ta.value="";
        ta.dispatchEvent(new Event("input",{bubbles:!0,composed:!0}));
        ta.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}));
      }
      const saveBtn=await waitFor(()=>{const b=findActionBtn(/Save changes|保存更改|保存/i);return isEnabledBtn(b)?b:null;},1800);
      let saved=!1;
      if(saveBtn){saveBtn.click();saved=!0;await new Promise(r=>setTimeout(r,500));}
      await closePanel();
      return {ok:!0,mode:"reset",saved,previousLength:prevVal.length,newLength:0};
    }
    if(mode==="set"){
      const nextVal=String(pl.instructions??"");
      if(nextVal===prevVal){
        await closePanel();
        return {ok:!0,mode:"set",unchanged:!0,saved:!1,length:nextVal.length};
      }
      const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")?.set;
      try{ta.focus();}catch{}
      ta.dispatchEvent(new Event("focus",{bubbles:!0}));
      if(setter)setter.call(ta,nextVal);else ta.value=nextVal;
      try{ta.dispatchEvent(new InputEvent("input",{bubbles:!0,composed:!0,inputType:"insertText",data:nextVal}));}catch{ta.dispatchEvent(new Event("input",{bubbles:!0,composed:!0}));}
      ta.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}));
      try{ta.dispatchEvent(new KeyboardEvent("keyup",{bubbles:!0,key:" "}));}catch{}
      let saveBtn=await waitFor(()=>{const b=findActionBtn(/Save changes|保存更改|保存/i);return isEnabledBtn(b)?b:null;},1200);
      if(!saveBtn){
        try{
          ta.focus();
          if(typeof ta.select==="function")ta.select();
          document.execCommand&&document.execCommand("insertText",!1,nextVal);
          ta.dispatchEvent(new Event("input",{bubbles:!0,composed:!0}));
          ta.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}));
          ta.dispatchEvent(new Event("blur",{bubbles:!0}));
        }catch{}
        saveBtn=await waitFor(()=>{const b=findActionBtn(/Save changes|保存更改|保存/i);return isEnabledBtn(b)?b:null;},1800);
      }
      if(!saveBtn){
        const diagBtns=Array.from((panel||document).querySelectorAll("button")).filter(b=>isVis(b)&&!isExtEl(b)).map(b=>({txt:String(b.textContent||"").trim().slice(0,30),aria:b.getAttribute("aria-label")||"",dis:!!b.disabled,ariaDis:b.getAttribute("aria-disabled")||""})).slice(0,10);
        await closePanel();
        return {ok:!1,error:"save_changes_button_disabled_or_not_found",taId:ta.id||"",taClass:String(ta.className||"").slice(0,80),previousLength:prevVal.length,attemptedLength:nextVal.length,diagBtns};
      }
      saveBtn.click();
      await new Promise(r=>setTimeout(r,600));
      await closePanel();
      return {ok:!0,mode:"set",saved:!0,previousLength:prevVal.length,newLength:nextVal.length};
    }
    await closePanel();
    return {ok:!1,error:"unknown_custom_instructions_mode:"+mode};
  }
  if(action==="extract_media"){
    const root=getChatRoot();
    const maxItems=Math.max(1,Math.min(6,Number(pl.maxItems)||4));
    const includeCanvas=pl.includeCanvas!==!1;
    const isExtEl=(el)=>!!(el&&el.closest("#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar"));
    const items=[];
    const warnings=[];
    const bytesToBase64=(u8)=>{
      let bin="";
      const step=0x8000;
      for(let i=0;i<u8.length;i+=step){
        bin+=String.fromCharCode.apply(null,Array.from(u8.subarray(i,i+step)));
      }
      return btoa(bin);
    };
    const fetchAsBase64=async(url,fallbackMime)=>{
      if(!url)return null;
      if(url.startsWith("data:")){
        const comma=url.indexOf(",");
        if(comma>0){
          const head=url.slice(5,comma);
          const mime=head.split(";")[0]||fallbackMime;
          const b64=url.slice(comma+1);
          return {mimeType:mime,dataBase64:b64,sizeBytes:Math.floor(b64.length*0.75)};
        }
      }
      const resp=await fetch(url,{credentials:"include"});
      if(!resp.ok)throw new Error("http_"+resp.status);
      const buf=await resp.arrayBuffer();
      if(buf.byteLength>25*1024*1024)throw new Error("media_exceeds_25MB");
      const mime=(resp.headers&&resp.headers.get("content-type")||fallbackMime||"application/octet-stream").split(";")[0].trim();
      return {mimeType:mime,dataBase64:bytesToBase64(new Uint8Array(buf)),sizeBytes:buf.byteLength};
    };
    const mode=getChannelMode();
    if(includeCanvas&&items.length<maxItems){
      const imm=extractImmersivePanel(mode);
      if(imm.hasImmersivePanel&&imm.immersiveText.length>=20){
        const txt=imm.immersiveText;
        const isHtml=/<!doctype\s+html|<html[\s>]/i.test(txt);
        const looksCode=imm.isCode||/^\s*(?:import\s+\{|export\s+(?:default\s+)?function|const\s+\w+\s*=)/m.test(txt.slice(0,400));
        const ext=isHtml?"html":(looksCode?"tsx":"md");
        const fname=ext==="md"?"immersive_report.md":("canvas_export."+ext);
        items.push({kind:"canvas",fileName:fname,mimeType:isHtml?"text/html":"text/markdown",sizeBytes:txt.length,textContent:txt,title:imm.immersiveTitle});
      }
    }
    const scopeNodes=mode==="gemini"?Array.from(root.querySelectorAll("model-response")):Array.from(root.querySelectorAll(".bubble:not(.user), [data-turn-role='model']"));
    const targetScope=scopeNodes.length?scopeNodes[scopeNodes.length-1]:root;
    const seenUrls=new Set();
    const mediaEls=[];
    if(targetScope&&typeof targetScope.querySelectorAll==="function"){
      Array.from(targetScope.querySelectorAll("video, audio")).filter(el=>isVis(el)&&!isExtEl(el)).forEach(el=>{
        const src=el.getAttribute("src")||el.currentSrc||(el.querySelector("source")&&el.querySelector("source").getAttribute("src"))||"";
        if(src&&!seenUrls.has(src)){seenUrls.add(src);mediaEls.push({kind:el.tagName.toLowerCase(),src});}
      });
      Array.from(targetScope.querySelectorAll("img")).filter(el=>isVis(el)&&!isExtEl(el)).forEach(el=>{
        const w=Number(el.naturalWidth||el.width||0),h=Number(el.naturalHeight||el.height||0);
        const src=el.currentSrc||el.getAttribute("src")||"";
        if(src&&!seenUrls.has(src)&&(w===0||w>=200)&&(h===0||h>=200)&&!/googleusercontent\.com\/a\//i.test(src)){
          seenUrls.add(src);
          mediaEls.push({kind:"image",src});
        }
      });
    }
    let idx=0;
    for(const m of mediaEls){
      if(items.length>=maxItems)break;
      idx++;
      try{
        const defMime=m.kind==="video"?"video/mp4":(m.kind==="audio"?"audio/mpeg":"image/png");
        const got=await fetchAsBase64(m.src,defMime);
        if(got){
          const extMap={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","video/mp4":"mp4","video/webm":"webm","audio/mpeg":"mp3","audio/mp3":"mp3","audio/wav":"wav","audio/mp4":"m4a"};
          const ext=extMap[got.mimeType]|| (m.kind==="video"?"mp4":m.kind==="audio"?"mp3":"png");
          items.push({kind:m.kind,fileName:"web_"+m.kind+"_"+idx+"."+ext,mimeType:got.mimeType,sizeBytes:got.sizeBytes,dataBase64:got.dataBase64,sourceUrl:m.src.slice(0,240)});
        }
      }catch(err){
        warnings.push("extract_failed("+m.kind+"#"+idx+"): "+(err&&err.message?err.message:String(err)));
      }
    }
    return {ok:!0,channelMode:mode,count:items.length,items,warnings};
  }
  return {ok:!1,error:"unknown_supervisor_action:"+action};
};
try{
  if(typeof window<"u"&&window)window.__mcpSupervisorHandleCmd=__mcpSupervisorHandleCmd;
  if(!window.__mcpNetRelayInstalled){
    window.__mcpNetRelayInstalled=!0;
    let _lastNetRelayAt=0;
    window.addEventListener("mcp-net-event",(ev)=>{
      try{
        let d=null;
        if(ev&&typeof ev.detail==="string"){try{d=JSON.parse(ev.detail);}catch{}}
        else if(ev&&ev.detail&&typeof ev.detail==="object"){d=ev.detail;}
        if(!d||!d.signal){
          const rawDs=document.documentElement&&document.documentElement.dataset&&document.documentElement.dataset.mcpNetSignal;
          if(rawDs){try{d={signal:JSON.parse(rawDs),fullReplyText:""};}catch{}}
        }
        if(!d||!d.signal)return;
        const ph=String(d.signal.phase||"");
        const now=Date.now();
        if(ph==="streaming"&&now-_lastNetRelayAt<450)return;
        _lastNetRelayAt=now;
        // R2-H3: If completed stream captured thoughtChars from protobuf without JSON reply parts,
        // attach real DOM visible reply length instead of raw wire scaffolding length.
        if(ph==="completed"&&d.signal.thoughtChars>0&&!(d.signal.replyChars>0)){
          try{
            const nodes=document.querySelectorAll("ms-chat-turn, .chat-turn-container, model-response, .model-response-text");
            const lastN=nodes.length?nodes[nodes.length-1]:null;
            const txt=lastN?String(lastN.innerText||lastN.textContent||"").trim():"";
            if(txt.length>0)d.signal.replyChars=txt.length;
          }catch{}
        }
        Promise.resolve(chrome.runtime.sendMessage({type:"supervisor:net_event",signal:d.signal,fullReplyText:d.fullReplyText||""})).catch(()=>{});
      }catch{}
    });
    if(String(location.hostname||"").toLowerCase()==="gemini.google.com"){
      const _pushUsageHb=()=>{
        try{
          const _pn=String(location.pathname||"").toLowerCase();
          if(_pn!=="/usage"&&!_pn.startsWith("/usage/")&&_pn!=="/settings"&&!_pn.startsWith("/settings/"))return;
          __mcpSupervisorHandleCmd("inspect",{summaryOnly:!0}).then((snap)=>{
            if(snap&&snap.ok&&snap.geminiUsageQuota){
              Promise.resolve(chrome.runtime.sendMessage({type:"supervisor:heartbeat",snapshot:snap})).catch(()=>{});
            }
          }).catch(()=>{});
        }catch{}
      };
      setTimeout(_pushUsageHb,1500);
      setInterval(_pushUsageHb,60000);
    }
  }
  if(!(typeof window<"u"&&window&&window.__mcpSilentBridgeOnly===!0)&&!window.__mcpSseNoiseGuard){
    const SWR_TTL_MS=300000;
    const SWR_MAX_STALE_MS=900000;
    const HIDDEN_IDLE_BACKOFF_MS=60000;
    const UNMANAGED_PAUSE_IDLE_MS=600000;
    const _swrStore=new Map();
    let _lastRealPingTs=0;
    let _pausedForIdle=!1;
    let _boundClient=null;
    window.__mcpLastTabActivityTs=window.__mcpLastTabActivityTs||Date.now();
    const _markActive=()=>{
      window.__mcpLastTabActivityTs=Date.now();
      if(_pausedForIdle){
        _pausedForIdle=!1;
        if(_boundClient&&typeof _boundClient.__mcpOrigPing==="function"){
          try{Promise.resolve(_boundClient.__mcpOrigPing.call(_boundClient)).catch(()=>{});}catch{}
        }
      }
    };
    ["keydown","mousedown","pointerdown","focus"].forEach((evName)=>{
      try{window.addEventListener(evName,_markActive,{passive:!0,capture:!0});}catch{}
    });
    try{
      document.addEventListener("visibilitychange",()=>{
        if(typeof document<"u"&&!document.hidden)_markActive();
      },{passive:!0});
    }catch{}
    const getPingPolicy=()=>{
      const now=Date.now();
      const idleMs=Math.max(0,now-Number(window.__mcpLastTabActivityTs||now));
      const hidden=typeof document<"u"&&document.hidden===!0;
      const managed=!!window.__mcpAgentManagedTab;
      if(!managed&&hidden&&idleMs>=UNMANAGED_PAUSE_IDLE_MS){
        return {mode:"paused_unmanaged_10m",minIntervalMs:Infinity,idleMs,hidden,managed};
      }
      if(hidden&&idleMs>=HIDDEN_IDLE_BACKOFF_MS){
        return {mode:"backoff_hidden_60s",minIntervalMs:HIDDEN_IDLE_BACKOFF_MS,idleMs,hidden,managed};
      }
      return {mode:"active",minIntervalMs:0,idleMs,hidden,managed};
    };
    const swrFetch=(key,fetcher,forceRefresh=!1)=>{
      const now=Date.now();
      const entry=_swrStore.get(key);
      if(!forceRefresh&&entry&&entry.hasValue){
        const age=now-entry.ts;
        if(age<SWR_TTL_MS){
          entry.hits=(entry.hits||0)+1;
          return Promise.resolve(entry.value);
        }
        if(age<SWR_MAX_STALE_MS){
          entry.hits=(entry.hits||0)+1;
          if(!entry.inflight){
            entry.inflight=Promise.resolve().then(()=>fetcher()).then((fresh)=>{
              _swrStore.set(key,{hasValue:!0,value:fresh,ts:Date.now(),inflight:null,hits:entry.hits});
              return fresh;
            }).catch(()=>{entry.inflight=null;});
          }
          return Promise.resolve(entry.value);
        }
      }
      if(entry&&entry.inflight)return entry.inflight;
      const p=Promise.resolve().then(()=>fetcher()).then((val)=>{
        _swrStore.set(key,{hasValue:!0,value:val,ts:Date.now(),inflight:null,hits:entry?entry.hits||0:0});
        return val;
      }).catch((err)=>{
        const cur=_swrStore.get(key);
        if(cur)cur.inflight=null;
        if(entry&&entry.hasValue)return entry.value;
        throw err;
      });
      _swrStore.set(key,{hasValue:!!(entry&&entry.hasValue),value:entry?entry.value:void 0,ts:entry?entry.ts:0,inflight:p,hits:entry?entry.hits||0:0});
      return p;
    };
    const throttlePing=(runPing)=>{
      const pol=getPingPolicy();
      const now=Date.now();
      if(pol.mode==="paused_unmanaged_10m"){
        _pausedForIdle=!0;
        return Promise.resolve({ok:!0,throttled:!0,mode:pol.mode});
      }
      if(pol.minIntervalMs>0&&_lastRealPingTs>0&&(now-_lastRealPingTs)<pol.minIntervalMs){
        return Promise.resolve({ok:!0,throttled:!0,mode:pol.mode});
      }
      _lastRealPingTs=now;
      return Promise.resolve().then(()=>runPing());
    };
    const attachMcpClient=(client)=>{
      if(!client||typeof client!=="object")return client;
      _boundClient=client;
      const proto=Object.getPrototypeOf(client);
      const target=(proto&&proto!==Object.prototype)?proto:client;
      if(target.__mcpSseGuardAttached)return client;
      Object.defineProperty(target,"__mcpSseGuardAttached",{value:!0,enumerable:!1,configurable:!0});
      for(const mName of ["getAvailableTools","listTools"]){
        if(typeof target[mName]==="function"){
          const orig=target[mName];
          target[mName]=function(forceRefresh,...rest){
            const explicitForce=forceRefresh===!0&&window.__mcpAllowForcedListRefresh===!0;
            const sessKey="tools::"+String(typeof location<"u"?location.origin:"default");
            return swrFetch(sessKey,()=>orig.apply(this,[!0,...rest]),explicitForce);
          };
        }
      }
      for(const mName of ["getAvailableResources","listResources"]){
        if(typeof target[mName]==="function"){
          const orig=target[mName];
          target[mName]=function(forceRefresh,...rest){
            const explicitForce=forceRefresh===!0&&window.__mcpAllowForcedListRefresh===!0;
            const sessKey="resources::"+String(typeof location<"u"?location.origin:"default");
            return swrFetch(sessKey,()=>orig.apply(this,[!0,...rest]),explicitForce);
          };
        }
      }
      for(const pName of ["ping","sendPing"]){
        if(typeof target[pName]==="function"){
          const orig=target[pName];
          target.__mcpOrigPing=orig;
          target[pName]=function(...rest){
            return throttlePing(()=>orig.apply(this,rest));
          };
        }
      }
      return client;
    };
    try{
      if(typeof chrome<"u"&&chrome&&chrome.runtime&&typeof chrome.runtime.sendMessage==="function"&&!chrome.runtime.__mcpSseWrapped){
        const _origSend=chrome.runtime.sendMessage.bind(chrome.runtime);
        const _wrappedSend=(...args)=>{
          const msg=args[0];
          if(msg&&typeof msg==="object"){
            const t=String(msg.type||msg.method||msg.action||"");
            if(t&&!t.startsWith("supervisor:")&&!t.startsWith("atp:")){
              const hasCb=typeof args[args.length-1]==="function";
              if(!hasCb){
                if(/^(?:mcp:)?(?:tools\/list|list[-_]?tools|get[-_]?tools)$/i.test(t)){
                  return swrFetch("rt_tools::"+String(location.origin||""),()=>_origSend(...args),!!msg.forceRefresh&&!!window.__mcpAllowForcedListRefresh);
                }
                if(/^(?:mcp:)?(?:resources\/list|list[-_]?resources|get[-_]?resources)$/i.test(t)){
                  return swrFetch("rt_resources::"+String(location.origin||""),()=>_origSend(...args),!!msg.forceRefresh&&!!window.__mcpAllowForcedListRefresh);
                }
                if(/^(?:mcp:)?ping$/i.test(t)){
                  return throttlePing(()=>_origSend(...args));
                }
              }
            }
          }
          return _origSend(...args);
        };
        Object.defineProperty(_wrappedSend,"__mcpSseWrapped",{value:!0});
        chrome.runtime.sendMessage=_wrappedSend;
      }
    }catch{}
    window.__mcpSseNoiseGuard={
      SWR_TTL_MS,
      getPingPolicy,
      swrFetch,
      throttlePing,
      attachMcpClient,
      clearCache:()=>_swrStore.clear(),
      getCacheStats:()=>{
        const out={};
        for(const [k,v] of _swrStore.entries())out[k]={ageMs:v.ts?Date.now()-v.ts:-1,hits:v.hits||0,hasValue:!!v.hasValue};
        return out;
      }
    };
  }
}catch{}
