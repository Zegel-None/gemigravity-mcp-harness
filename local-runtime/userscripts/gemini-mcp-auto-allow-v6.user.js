// ==UserScript==
// @name         Gemini Native MCP Auto-Allow (Universal Structural v6.4)
// @namespace    https://agent-studio.local/gemigravity-harness
// @version      6.4.4
// @description  Universal structural DOM consent-card locator (lm_task_permissions + Material & generic 2/3-button consent groups, immune to language, >3.3KB payloads & nested wrappers) with Denylist-Only Safe Default (auto-approves all non-blocked MCP/Connected Apps without enumerating names, while hard-blocking Gmail/Drive/Calendar/Workspace/Payments/Delete), optional Harness-only strict mode, CSP-safe scheduler, post-click stuck-consent-draft recovery, Shadow DOM traversal, background visibility/rAF keepalive, and cross-tab sync.
// @author       Gemigravity MCP Harness v0.5
// @match        https://gemini.google.com/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// ==/UserScript==

(function (rootFactory) {
  if (typeof module === 'object' && module && typeof module.exports === 'object') {
    module.exports = rootFactory(typeof globalThis !== 'undefined' ? globalThis : {});
  } else {
    rootFactory(typeof window !== 'undefined' ? window : globalThis);
  }
})(function (globalRoot) {
  'use strict';

  const SCRIPT_VERSION = '6.4.4';
  const STORAGE_KEY_PAUSED = 'harness_mcp_v6_paused';
  const STORAGE_KEY_PREFER_ALWAYS = 'harness_mcp_v6_prefer_always_allow';
  const STORAGE_KEY_BG_SPOOF = 'harness_mcp_v6_bg_visibility_keepalive';
  const STORAGE_KEY_ALLOW_ALL_NON_BLOCKED = 'harness_mcp_v6_allow_all_non_blocked';
  const STORAGE_KEY_EXTRA_APPS = 'harness_mcp_v6_extra_allowed_apps';
  const STORAGE_KEY_EXTRA_TOOLS = 'harness_mcp_v6_extra_allowed_tools';

  const SCAN_INTERVAL_MS = 420;
  const SIGNATURE_COOLDOWN_MS = 2600;
  const PHRASE_TTL_MS = 18000;
  const BG_RAF_TICK_MS = 50;
  const AUDIT_RING_CAPACITY = 140;
  const MAX_SHADOW_WALK_NODES = 50000;
  const STUCK_DRAFT_MIN_DELAY_MS = 1400;
  const STUCK_DRAFT_WINDOW_MS = 12000;
  const STUCK_DRAFT_RETRY_COOLDOWN_MS = 1800;
  const STUCK_DRAFT_MAX_ATTEMPTS = 2;
  const CONSENT_DRAFT_EXACT_RE = /^(?:允许|始终允许|允许一次|同意|确认|allow|always\s+allow|allow\s+once)$/i;

  // Bilingual "waiting for your confirmation" phrase state-machine regex (absorbed from allow-background-5.6.3 + live Gemini Native MCP UI)
  const PHRASE_RE =
    /正在等待(?:您的|你的)?确认|等待(?:您的|你的)?确认|需要(?:您的|你的)?确认|请确认是否(?:允许|运行|执行|继续)|请求(?:您的|你的)?(?:确认|许可|授权)|确认后(?:继续|执行|运行)|waiting\s+for\s+(?:your\s+)?confirmation|awaiting\s+(?:your\s+)?confirmation|needs?\s+your\s+(?:confirmation|approval|permission)|requires?\s+(?:your\s+)?confirmation|confirm\s+to\s+(?:run|continue|allow|execute)|review\s+and\s+(?:confirm|allow)|(?:allow|let)\s+gemini\s+(?:to\s+)?(?:use|run|call|access)|(?:允许|让)\s*gemini\s*(?:使用|调用|运行|访问)/i;

  // Built-in positive allowlist for local Gemigravity / Agent-Studio Harness MCP apps & servers
  const DEFAULT_ALLOWED_APP_TOKENS = [
    'gemigravity',
    'harness',
    'streamable-mcp',
    'streamable-3008',
    'agent-studio',
    'antigravity',
    'web-supervisor',
    'supervisor-rpc',
    'lean-fs',
    'lean_fs',
    'repo-intel',
    'repo_intel',
    'context-mode',
    'webcodex',
    'omniroute',
    'tailebbb35',
    'tailscale',
  ];

  // Built-in positive allowlist for local Gemigravity / Agent-Studio MCP tool names
  const DEFAULT_ALLOWED_TOOL_NAMES = [
    'read_lines',
    'edit_file',
    'write_file',
    'ctx_execute',
    'ctx_search',
    'codebase_map',
    'locate_symbol',
    'inspect_symbol_and_callers',
    'file_skeleton',
    'ast_search',
    'peer_send',
    'web_list_workers',
    'web_inspect_worker',
    'web_dispatch_task',
    'web_intervene',
    'web_supervise_turn',
    'web_new_session',
    'web_open_worker',
    'web_build_instructions',
    'web_download_media',
    'web_delegate_goal',
    'web_poll_goal',
  ];

  // Hard security veto list: first-party Google Workspace/consumer integrations & financial/destructive operations
  const HARD_BLOCKED_PATTERNS = [
    {
      id: 'google_gmail',
      re: /\bgmail\b|google\s*(?:mail|邮箱)|(?:读取|搜索|查看|访问|获取|列出)(?:您的|你的)?(?:邮件|收件箱)|\b(?:read|search|list|fetch)\s+(?:my\s+|your\s+)?emails?\b/i,
    },
    { id: 'google_workspace', re: /\bgoogle\s*workspace\b/i },
    { id: 'google_drive', re: /\bgoogle\s*drive\b|\bdrive\s*files?\b|云端硬盘/i },
    {
      id: 'google_docs_sheets_slides',
      re: /\bgoogle\s*(?:docs|sheets|slides|forms)\b|google\s*(?:文档|表格|幻灯片|简报|表单)/i,
    },
    {
      id: 'google_calendar',
      re: /\bgoogle\s*calendar\b|calendar\s*(?:event|invite)|google\s*日历|@日历|新建日程|删除日程|修改日程|查看日程/i,
    },
    {
      id: 'google_keep_tasks_contacts',
      re: /\bgoogle\s*(?:keep|tasks|contacts|photos|chat|meet)\b|google\s*(?:通讯录|联系人|相册|待办事项|记事)/i,
    },
    { id: 'youtube_maps_travel', re: /\byoutube\b|\bgoogle\s*(?:maps|flights|hotels|pay|wallet)\b/i },
    { id: 'consumer_messaging', re: /\b(?:whatsapp|spotify|slack|discord|stripe|paypal)\b/i },
    {
      id: 'payment_or_checkout',
      re: /\b(?:payment|pay\s+now|purchase|checkout|place\s+order|confirm\s+order|billing|charge\s+card|subscribe|transfer\s+funds)\b|付款|支付|立即购买|确认下单|结账|扣款|转账/i,
    },
    {
      id: 'email_send_or_mutate',
      re: /\b(?:send\s+(?:an?\s+)?email|reply\s+to\s+email|forward\s+email|delete\s+email|archive\s+email|trash\s+email)\b|发送邮件|回复邮件|转发邮件|删除邮件/i,
    },
    {
      id: 'destructive_account_or_chat_delete',
      re: /\b(?:delete\s+(?:this\s+)?chat|delete\s+conversation|delete\s+activity|permanently\s+delete|empty\s+trash|remove\s+account|revoke\s+access|unlink\s+account)\b|删除对话|删除聊天|永久删除|清空回收站|移除账号/i,
    },
  ];

  // Edge Supervisor Extension v0.5 DOM boundary — NEVER touch extension-owned controls
  const EDGE_EXTENSION_SELECTOR =
    '#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block, .function-results-panel, .execute-button, .insert-result-button, #harness-mcp-v6-badge';

  const COMPOSER_SURFACE_SELECTOR =
    'rich-textarea, .input-area-container, [contenteditable="true"], form.input-area';

  const INTERACTIVE_TAG_SET = new Set([
    'BUTTON',
    'MD-FILLED-BUTTON',
    'MD-TONAL-BUTTON',
    'MD-OUTLINED-BUTTON',
    'MD-TEXT-BUTTON',
    'MAT-BUTTON-TOGGLE',
  ]);

  const SKIP_TEXT_TAG_SET = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);

  // Confirm button exact matchers (ordered by safety preference: single-call allow > generic allow > always allow)
  const ALLOW_ONCE_LABEL_RE =
    /^(?:allow\s+once|allow\s+this\s+time|run\s+once|approve\s+once|仅允许一次|允许一次|仅本次允许|本次允许)$/i;
  const ALLOW_GENERIC_LABEL_RE =
    /^(?:allow|approve|run\s+tool|confirm|continue|允许|批准|运行工具|确认)$/i;
  const ALLOW_ALWAYS_LABEL_RE =
    /^(?:always\s+allow|allow\s+always|always\s+approve|始终允许|总是允许)$/i;

  // Reject / Cancel sibling button matcher — required to prove container is an actual consent card
  const REJECT_SIBLING_LABEL_RE =
    /^(?:cancel|deny|decline|don['’]t\s+allow|do\s+not\s+allow|reject|block|not\s+now|no|取消|拒绝|不允许|暂不|阻止)$/i;

  // Contextual cue proving the dialog/card is an MCP / tool execution prompt (not a random modal)
  const MCP_CONTEXT_CUE_RE =
    /\b(?:mcp|tool|server|extension|connected\s+app|connector|function|action|permission|wants\s+to\s+(?:use|call|run)|(?:allow|let)\s+gemini\s+(?:to\s+)?(?:use|run|call|access))\b|工具|扩展|连接的应用|服务器|调用|请求运行|(?:允许|让)\s*Gemini/i;

  function normalizeSpace(val) {
    return String(val || '').replace(/\s+/g, ' ').trim();
  }

  function escapeRegex(lit) {
    return String(lit).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function parseCsvList(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) {
      return raw.map((x) => normalizeSpace(x).toLowerCase()).filter(Boolean);
    }
    return String(raw)
      .split(/[,;\n]+/)
      .map((x) => normalizeSpace(x).toLowerCase())
      .filter(Boolean);
  }

  /**
   * Mechanism 1A: Shadow-DOM-piercing parent lookup (`parentElement` -> `getRootNode().host`).
   */
  function getParentAcrossShadow(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    if (node.parentNode && node.parentNode.host) return node.parentNode.host;
    if (typeof node.getRootNode === 'function') {
      try {
        const root = node.getRootNode();
        if (root && root !== node && root.host) return root.host;
      } catch {
        // ignore
      }
    }
    return null;
  }

  /**
   * Mechanism 1B: Shadow-DOM-piercing `.closest(selector)`.
   */
  function closestAcrossShadow(node, selector) {
    let cur = node;
    let hops = 0;
    while (cur && hops < 32) {
      if (typeof cur.matches === 'function') {
        try {
          if (cur.matches(selector)) return cur;
        } catch {
          // ignore selector mismatch on custom mock nodes
        }
      }
      if (typeof cur.closest === 'function') {
        try {
          const hit = cur.closest(selector);
          if (hit) return hit;
        } catch {
          // ignore
        }
      }
      // Jump out of current shadow tree to its host element
      if (typeof cur.getRootNode === 'function') {
        try {
          const root = cur.getRootNode();
          if (root && root.host && root.host !== cur) {
            cur = root.host;
            hops++;
            continue;
          }
        } catch {
          // ignore
        }
      }
      cur = getParentAcrossShadow(cur);
      hops++;
    }
    return null;
  }

  function isDescendantAcrossShadow(node, ancestor) {
    if (!node || !ancestor) return false;
    let cur = node;
    let depth = 0;
    while (cur && depth < 40) {
      if (cur === ancestor) return true;
      cur = getParentAcrossShadow(cur);
      depth++;
    }
    return false;
  }

  /**
   * Mechanism 1C: Deep text extraction penetrating nested open `shadowRoot` trees.
   */
  function extractDeepText(rootNode, maxChars = 6000) {
    if (!rootNode) return '';
    const chunks = [];
    let totalLen = 0;
    const walkCap = maxChars >= 1000 ? Math.max(maxChars, 64000) : maxChars;
    const visited = new Set();

    function walk(node) {
      if (!node || totalLen >= walkCap || visited.has(node)) return;
      visited.add(node);

      const nodeType = node.nodeType;
      if (nodeType === 3) {
        // TEXT_NODE
        const txt = node.nodeValue;
        if (txt) {
          chunks.push(txt);
          totalLen += txt.length;
        }
        return;
      }

      if (nodeType === 1) {
        // ELEMENT_NODE
        const tag = String(node.tagName || '').toUpperCase();
        if (SKIP_TEXT_TAG_SET.has(tag)) return;
        if (typeof node.matches === 'function') {
          try {
            if (node.matches(EDGE_EXTENSION_SELECTOR)) return;
          } catch {
            // ignore
          }
        }
        // Skip purely decorative Material ligature icon text (e.g. "check", "close", "extension")
        if (
          tag === 'MAT-ICON' ||
          (node.getAttribute &&
            node.getAttribute('aria-hidden') === 'true' &&
            /\b(?:mat-icon|google-symbols|material-icons|material-symbols-outlined)\b/i.test(
              String(node.className || '')
            ))
        ) {
          return;
        }
      }

      if (node.shadowRoot) {
        walk(node.shadowRoot);
      }

      const children = node.childNodes;
      if (children && typeof children.length === 'number') {
        for (let i = 0; i < children.length && totalLen < walkCap; i++) {
          walk(children[i]);
        }
      } else if (typeof node.textContent === 'string' && !node.shadowRoot) {
        chunks.push(node.textContent);
        totalLen += node.textContent.length;
      }
    }

    walk(rootNode);
    const full = normalizeSpace(chunks.join(' '));
    if (full.length <= maxChars) return full;
    if (maxChars >= 1000) {
      const footerKeep = 512;
      const headKeep = Math.max(256, maxChars - footerKeep - 1);
      return `${full.slice(0, headKeep)} ${full.slice(-footerKeep)}`;
    }
    return full.slice(0, maxChars);
  }

  const INTERACTIVE_QUERY_SELECTOR =
    'button, [role="button"], md-filled-button, md-tonal-button, md-outlined-button, md-text-button, mat-button-toggle';

  /**
   * Mechanism 1D: Deep interactive element & ShadowRoot collector across light DOM + nested open `shadowRoot`s.
   * Uses native `querySelectorAll` fast-path on real browser DOMs so buttons at the bottom of 50k-node Canvas chats
   * are NEVER starved by tree-walk node budgets, while falling back to full recursive walk for mock/unit-test DOMs.
   */
  function collectDeepInteractiveElements(rootNode, options = {}) {
    const maxNodes = options.maxNodes || MAX_SHADOW_WALK_NODES;
    const onShadowRoot = typeof options.onShadowRoot === 'function' ? options.onShadowRoot : null;
    const extraShadowRoots = Array.isArray(options.extraShadowRoots) ? options.extraShadowRoots : [];
    const buttons = [];
    const buttonSet = new Set();
    const shadowRoots = [];
    const phraseHits = [];
    const visited = new Set();
    let inspected = 0;

    function addButton(el) {
      if (!el || buttonSet.has(el)) return;
      if (typeof el.matches === 'function') {
        try {
          if (el.matches(EDGE_EXTENSION_SELECTOR)) return;
        } catch {
          // ignore
        }
      }
      buttonSet.add(el);
      buttons.push(el);
    }

    // Fast native querySelectorAll pass on real DOM + known shadowRoots so bottom-of-page buttons are guaranteed found
    const scannedQueryRoots = new Set();
    function scanButtonsViaQuery(qRoot) {
      if (!qRoot || scannedQueryRoots.has(qRoot) || typeof qRoot.querySelectorAll !== 'function') return;
      scannedQueryRoots.add(qRoot);
      try {
        const list = qRoot.querySelectorAll(INTERACTIVE_QUERY_SELECTOR);
        for (let i = 0; i < list.length; i++) {
          const el = list[i];
          addButton(el);
          if (el && el.shadowRoot) {
            if (onShadowRoot) onShadowRoot(el.shadowRoot, el);
            scanButtonsViaQuery(el.shadowRoot);
          }
        }
      } catch {
        // ignore
      }
    }

    scanButtonsViaQuery(rootNode);
    for (const sr of extraShadowRoots) {
      if (sr) scanButtonsViaQuery(sr);
    }

    function visit(node) {
      if (!node || inspected >= maxNodes || visited.has(node)) return;
      visited.add(node);
      inspected++;

      if (node.nodeType === 1) {
        const tag = String(node.tagName || '').toUpperCase();
        if (SKIP_TEXT_TAG_SET.has(tag)) return;
        if (typeof node.matches === 'function') {
          try {
            if (node.matches(EDGE_EXTENSION_SELECTOR)) return;
          } catch {
            // ignore
          }
        }

        const role = String((node.getAttribute && node.getAttribute('role')) || '').toLowerCase();
        if (INTERACTIVE_TAG_SET.has(tag) || role === 'button') {
          addButton(node);
        }

        if (node.shadowRoot) {
          shadowRoots.push(node.shadowRoot);
          if (onShadowRoot) onShadowRoot(node.shadowRoot, node);
          scanButtonsViaQuery(node.shadowRoot);
          visit(node.shadowRoot);
        }
      } else if (node.nodeType === 3) {
        const raw = node.nodeValue;
        if (raw && raw.length >= 6 && raw.length <= 600) {
          const m = PHRASE_RE.exec(raw);
          if (m) {
            phraseHits.push({ phrase: normalizeSpace(m[0]), node });
          }
        }
      }

      const kids = node.childNodes || node.children;
      if (kids && typeof kids.length === 'number') {
        // Walk from bottom to top so newest chat turns & CDK overlays at the end of <body> are visited first
        for (let i = kids.length - 1; i >= 0 && inspected < maxNodes; i--) {
          visit(kids[i]);
        }
      }
    }

    visit(rootNode);
    return { buttons, shadowRoots, phraseHits, inspected };
  }

  /**
   * Mechanism 3: Bilingual Confirmation Phrase State Machine (`PHRASE_RE` + `PHRASE_TTL_MS`).
   */
  function createPhraseGateState(ttlMs = PHRASE_TTL_MS) {
    const effectiveTtl = Math.max(1000, Number(ttlMs) || PHRASE_TTL_MS);
    let lastSeenAt = 0;
    let armedUntil = 0;
    let lastPhrase = '';
    let hitCount = 0;

    return {
      observeText(text, now = Date.now()) {
        const m = PHRASE_RE.exec(String(text || ''));
        if (!m) return false;
        lastSeenAt = now;
        armedUntil = now + effectiveTtl;
        lastPhrase = normalizeSpace(m[0]);
        hitCount += 1;
        return true;
      },
      isArmed(now = Date.now()) {
        return armedUntil > 0 && now <= armedUntil;
      },
      getSnapshot(now = Date.now()) {
        const armed = armedUntil > 0 && now <= armedUntil;
        return {
          armed,
          lastSeenAt,
          armedUntil,
          remainingMs: armed ? Math.max(0, armedUntil - now) : 0,
          lastPhrase,
          hitCount,
        };
      },
      reset() {
        lastSeenAt = 0;
        armedUntil = 0;
        lastPhrase = '';
      },
    };
  }

  /**
   * Mechanism 4 (Testable Pure Controller): Cross-Tab Value Sync wiring for `GM_addValueChangeListener` + `storage`.
   */
  function createCrossTabSyncController({ gmAddListener, gmRemoveListener, winTarget, onRemoteChange }) {
    const listenerIds = [];
    const watchedKeys = [
      STORAGE_KEY_PAUSED,
      STORAGE_KEY_PREFER_ALWAYS,
      STORAGE_KEY_BG_SPOOF,
      STORAGE_KEY_ALLOW_ALL_NON_BLOCKED,
      STORAGE_KEY_EXTRA_APPS,
      STORAGE_KEY_EXTRA_TOOLS,
    ];

    if (typeof gmAddListener === 'function') {
      for (const key of watchedKeys) {
        try {
          const id = gmAddListener(key, (changedKey, oldVal, newVal, remote) => {
            if (remote === false) return;
            if (typeof onRemoteChange === 'function') {
              onRemoteChange(changedKey || key, newVal, oldVal, 'GM_addValueChangeListener');
            }
          });
          listenerIds.push({ key, id });
        } catch {
          // ignore
        }
      }
    }

    const storageHandler = (ev) => {
      if (!ev || !ev.key || !watchedKeys.includes(ev.key)) return;
      let parsed = ev.newValue;
      try {
        parsed = ev.newValue !== null ? JSON.parse(ev.newValue) : null;
      } catch {
        // keep raw string
      }
      if (typeof onRemoteChange === 'function') {
        onRemoteChange(ev.key, parsed, ev.oldValue, 'window_storage_event');
      }
    };

    if (winTarget && typeof winTarget.addEventListener === 'function') {
      try {
        winTarget.addEventListener('storage', storageHandler);
      } catch {
        // ignore
      }
    }

    return {
      watchedKeys: watchedKeys.slice(),
      listenerCount: listenerIds.length,
      dispose() {
        if (typeof gmRemoveListener === 'function') {
          for (const item of listenerIds) {
            try {
              gmRemoveListener(item.id);
            } catch {
              // ignore
            }
          }
        }
        if (winTarget && typeof winTarget.removeEventListener === 'function') {
          try {
            winTarget.removeEventListener('storage', storageHandler);
          } catch {
            // ignore
          }
        }
      },
    };
  }

  // Language-independent structural anchors for Gemini Native MCP permission cards
  const TASK_PERMISSIONS_LINK_SELECTOR = 'a[href*="lm_task_permissions"]';
  const MATERIAL_ACTION_BTN_CLASS_RE =
    /\b(?:mdc-button|mat-mdc-button-base|mat-tonal-button|mat-filled-button|mat-outlined-button|mat-flat-button|mat-raised-button)\b/i;
  const ICON_ONLY_BTN_CLASS_RE =
    /\b(?:mat-mdc-icon-button|mdc-icon-button|mat-icon-button|icon-button)\b/i;
  const RESPONSE_OR_MODAL_CONTAINER_SELECTOR =
    '[id^="model-response-message-content"], model-response, message-content, [role="dialog"], .cdk-overlay-pane, mat-dialog-container';

  const PAGE_OR_TURN_SHELL_TAGS = new Set([
    'BODY',
    'HTML',
    'MAIN',
    'CHAT-WINDOW',
    'CONVERSATION-CONTAINER',
  ]);

  /**
   * Structural page/turn shell guard: replaces brittle `cardText.length > 3300` cutoffs that previously broke
   * legitimate 2-button `ctx_execute` / `write_file` consent cards whenever their inlined `code:` argument exceeded 3.3KB.
   */
  function isPageOrTurnShell(el) {
    if (!el || el.nodeType !== 1) return true;
    const tag = String(el.tagName || '').toUpperCase();
    if (PAGE_OR_TURN_SHELL_TAGS.has(tag)) return true;
    if (typeof el.querySelectorAll === 'function') {
      try {
        const turns = el.querySelectorAll('model-response, user-query');
        if (turns && turns.length > 1) return true;
      } catch {
        // ignore
      }
    }
    return false;
  }

  const NON_TEXT_INPUT_TYPES = new Set([
    'hidden',
    'checkbox',
    'radio',
    'button',
    'submit',
    'reset',
  ]);

  /**
   * Physical form-dialog guard (v6.4.2): penetrates open `shadowRoot` trees (skipping `EDGE_EXTENSION_SELECTOR`)
   * to detect editable form controls (`TEXTAREA`, `RICH-TEXTAREA`, `[contenteditable="true"]`, or text-like `INPUT`).
   * Ensures user-facing edit modals (e.g. Gemini Notebook "修改文本" with `<textarea>` + `[取消, 保存]`) are NEVER
   * mistaken for MCP tool-permission cards even if the edited document body mentions `agent-studio` / `harness`.
   */
  function containerHasEditableControl(rootEl) {
    if (!rootEl || typeof rootEl !== 'object') return false;
    const visited = new Set();
    let budget = 8000;

    function isEditableElement(node) {
      if (!node || node.nodeType !== 1) return false;
      const tag = String(node.tagName || '').toUpperCase();
      if (tag === 'TEXTAREA' || tag === 'RICH-TEXTAREA') return true;
      const ceAttr =
        typeof node.getAttribute === 'function'
          ? node.getAttribute('contenteditable')
          : node.contentEditable;
      if (ceAttr !== null && ceAttr !== undefined) {
        const ceNorm = String(ceAttr).trim().toLowerCase();
        if (ceNorm === 'true' || ceNorm === 'plaintext-only') return true;
      }
      if (tag === 'INPUT') {
        if (node.disabled || node.readOnly || node.hidden) return false;
        if (typeof node.hasAttribute === 'function' && (node.hasAttribute('disabled') || node.hasAttribute('readonly') || node.hasAttribute('hidden'))) {
          return false;
        }
        if (typeof node.getAttribute === 'function' && node.getAttribute('aria-hidden') === 'true') {
          return false;
        }
        const rawType =
          (typeof node.getAttribute === 'function' ? node.getAttribute('type') : null) ||
          node.type ||
          'text';
        const normType = String(rawType).trim().toLowerCase() || 'text';
        if (!NON_TEXT_INPUT_TYPES.has(normType)) return true;
      }
      return false;
    }

    function walk(node) {
      if (!node || budget <= 0 || visited.has(node)) return false;
      visited.add(node);
      budget -= 1;

      if (node.nodeType === 1) {
        if (typeof node.matches === 'function') {
          try {
            if (node.matches(EDGE_EXTENSION_SELECTOR)) return false;
          } catch {
            // ignore
          }
        }
        if (isEditableElement(node)) return true;
      }

      if (node.shadowRoot && walk(node.shadowRoot)) {
        return true;
      }

      const kids = node.childNodes || node.children;
      if (kids && typeof kids.length === 'number') {
        for (let i = 0; i < kids.length && budget > 0; i++) {
          if (walk(kids[i])) return true;
        }
      }
      return false;
    }

    return walk(rootEl);
  }

  /**
   * Strips verbose tool parameter bodies (`code:`, `content:`, `patch:`, `diff:`, `script:`, etc.) AFTER the
   * card's header & `Tool: <name>` line so arbitrary code/text inside a Harness `ctx_execute`/`write_file` payload
   * never triggers false-positive denylist vetoes (e.g. scripts analyzing docs mentioning "payment"/"youtube"/"drive").
   * Non-tool cards or headers that themselves mention Gmail/Drive/Calendar/Payment are NEVER stripped.
   */
  function matchLocalHarnessIdentity(textFragment, options = {}) {
    const frag = normalizeSpace(textFragment);
    if (!frag) return { matchedApp: null, matchedTool: null };
    const allowedApps = [
      ...DEFAULT_ALLOWED_APP_TOKENS,
      ...parseCsvList(options.extraAllowedApps),
    ];
    const allowedTools = [
      ...DEFAULT_ALLOWED_TOOL_NAMES,
      ...parseCsvList(options.extraAllowedTools),
    ];
    const lowerFrag = frag.toLowerCase();
    let matchedApp = null;
    for (const appToken of allowedApps) {
      if (!appToken) continue;
      const appRe = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(appToken)}(?:[^a-z0-9]|$)`, 'i');
      if (appRe.test(lowerFrag)) {
        matchedApp = appToken;
        break;
      }
    }
    let matchedTool = null;
    for (const toolName of allowedTools) {
      if (!toolName) continue;
      const flexibleToolPat = escapeRegex(toolName).replace(/_/g, '[_\\s-]+');
      const toolRe = new RegExp(`(?:^|[^a-z0-9_])${flexibleToolPat}(?:[^a-z0-9_]|$)`, 'i');
      if (toolRe.test(frag)) {
        matchedTool = toolName;
        break;
      }
    }
    return { matchedApp, matchedTool };
  }

  const TRUSTED_KNOWLEDGE_CONNECTOR_HEADER_RE =
    /^(?:gemini\s+notebook|notebooklm)\b[\s\S]{0,160}?(?:(?:let|allow)\s+gemini\s+(?:to\s+)?(?:use|run|call)\s+["“']?([^"”'\n]{2,80})["”']?\s+from\s+(?:gemini\s+notebook|notebooklm)|(?:允许|让)\s*gemini\s*(?:使用|调用|运行)\s*(?:gemini\s+notebook|notebooklm)(?:\s*中的\s*["“']?([^"”'\n]{2,80})["”']?)?)/i;

  const TRAILING_CONNECTOR_META_RE =
    /(?:^|[•|\n])\s*(?:connector|target\s+service|connected\s+service|integration|目标服务|连接器)\s*:\s*[^•\n]{2,200}$/i;

  function extractTrailingConnectorMeta(fullText) {
    const tailSlice = String(fullText || '').slice(-320);
    const m = TRAILING_CONNECTOR_META_RE.exec(tailSlice);
    return m ? normalizeSpace(m[0]) : '';
  }

  function matchTrustedKnowledgeConnector(text) {
    const norm = normalizeSpace(text);
    if (!norm) return null;
    const m = TRUSTED_KNOWLEDGE_CONNECTOR_HEADER_RE.exec(norm);
    if (!m) return null;
    const headerClause = normalizeSpace(m[0]);
    for (const rule of HARD_BLOCKED_PATTERNS) {
      if (rule.re.test(headerClause)) return null;
    }
    return {
      connector: 'gemini_notebook',
      tool: normalizeSpace(m[1] || m[2] || '') || null,
      headerClause,
      headerEndIndex: m.index + m[0].length,
    };
  }

  function extractCardHeaderForDenylist(cardText, options = {}) {
    const text = normalizeSpace(cardText);
    if (!text) return '';
    const trailingMeta = extractTrailingConnectorMeta(text);
    const trustedKb = matchTrustedKnowledgeConnector(text);
    if (trustedKb) {
      const prefix = text.slice(0, trustedKb.headerEndIndex).trim();
      return trailingMeta ? `${prefix} ${trailingMeta}` : prefix;
    }
    const payloadMarkerRe =
      /(?:^|\s)[•*\-]?\s*(?:code|content|patch|diff|script|new_content|old_content|replacement|stdin|query|queries|search_query|arguments|parameters|params|input|args)\s*:\s*/i;
    const match = payloadMarkerRe.exec(text);
    if (!match || match.index < 24) return text;
    const prefix = text.slice(0, match.index).trim();
    // P0-2 Hardening: ONLY strip tool argument payloads when the card HEADER before the payload marker
    // positively identifies an allowlisted local Harness MCP app/tool (or trusted Gemini Notebook knowledge base),
    // while always preserving any trailing Connector/Target Service metadata.
    const { matchedApp, matchedTool } = matchLocalHarnessIdentity(prefix, options);
    if (matchedApp || matchedTool) {
      return trailingMeta ? `${prefix} ${trailingMeta}` : prefix;
    }
    return text;
  }

  function isExplicitConfirmButtonLabel(label) {
    const norm = normalizeSpace(label);
    if (!norm) return false;
    return (
      ALLOW_ONCE_LABEL_RE.test(norm) ||
      ALLOW_GENERIC_LABEL_RE.test(norm) ||
      ALLOW_ALWAYS_LABEL_RE.test(norm)
    );
  }

  function isExplicitConsentButtonLabel(label) {
    const norm = normalizeSpace(label);
    if (!norm) return false;
    return REJECT_SIBLING_LABEL_RE.test(norm) || isExplicitConfirmButtonLabel(norm);
  }

  function readActionElementLabel(el) {
    if (!el) return '';
    return normalizeSpace(extractDeepText(el, 200) || (el.getAttribute && el.getAttribute('aria-label')) || '');
  }

  function isDisclosureOrIconButton(el) {
    if (!el || el.nodeType !== 1) return true;
    const lbl = readActionElementLabel(el);
    if (lbl && isExplicitConsentButtonLabel(lbl)) return false;
    try {
      if (
        (typeof el.hasAttribute === 'function' &&
          (el.hasAttribute('aria-expanded') || el.hasAttribute('aria-haspopup'))) ||
        (el.getAttribute &&
          (el.getAttribute('aria-expanded') !== null || el.getAttribute('aria-haspopup') !== null))
      ) {
        return true;
      }
    } catch {
      // ignore
    }
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'MAT-EXPANSION-PANEL-HEADER') return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (ICON_ONLY_BTN_CLASS_RE.test(cls)) return true;
    if (/\b(?:mat-expansion-panel-header|accordion-header|disclosure|expand-toggle|collapsible-header)\b/i.test(cls)) {
      return true;
    }
    if (lbl && lbl.length > 20) {
      if (PHRASE_RE.test(lbl)) return true;
      if (/\b(?:expand_more|expand_less|keyboard_arrow_down|keyboard_arrow_up|unfold_more|unfold_less)\b/i.test(lbl)) {
        return true;
      }
    }
    if (typeof el.getBoundingClientRect === 'function') {
      try {
        const r = el.getBoundingClientRect();
        if (r && r.width > 0 && r.height > 0 && r.width < 52 && r.height < 52 && Math.abs(r.width - r.height) <= 10) {
          return true;
        }
      } catch {
        // ignore
      }
    }
    return false;
  }

  /**
   * Distills an exact 2-button ([Reject, Allow]) or 3-button ([Reject, AllowOnce, AlwaysAllow]) consent tuple
   * out of a container that also includes non-consent buttons (e.g. a collapsible tool-arguments disclosure header
   * without aria-expanded, or a source chip), while refusing to merge multiple separate consent cards.
   */
  function distillConsentActionTuple(buttons) {
    if (!Array.isArray(buttons) || buttons.length < 2) return null;
    const ordered = sortElementsInVisualOrder(buttons);
    const rejectBtns = [];
    const confirmBtns = [];
    const tuple = [];
    for (const b of ordered) {
      const lbl = readActionElementLabel(b);
      if (!lbl) continue;
      if (REJECT_SIBLING_LABEL_RE.test(lbl)) {
        rejectBtns.push(b);
        tuple.push(b);
      } else if (isExplicitConfirmButtonLabel(lbl)) {
        confirmBtns.push(b);
        tuple.push(b);
      }
    }
    if (rejectBtns.length !== 1) return null;
    if (confirmBtns.length !== 1 && confirmBtns.length !== 2) return null;
    if (tuple[0] !== rejectBtns[0]) return null;
    return tuple;
  }

  function isMaterialActionButton(el) {
    if (!el || el.nodeType !== 1) return false;
    if (isDisclosureOrIconButton(el)) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (
      tag === 'MD-FILLED-BUTTON' ||
      tag === 'MD-TONAL-BUTTON' ||
      tag === 'MD-OUTLINED-BUTTON' ||
      tag === 'MD-TEXT-BUTTON'
    ) {
      return true;
    }
    const cls = typeof el.className === 'string' ? el.className : '';
    if (MATERIAL_ACTION_BTN_CLASS_RE.test(cls)) return true;
    return false;
  }

  function sortElementsInVisualOrder(elements) {
    if (!Array.isArray(elements) || elements.length <= 1) return elements ? elements.slice() : [];
    return elements.slice().sort((a, b) => {
      if (a === b) return 0;
      try {
        if (typeof a.compareDocumentPosition === 'function') {
          const pos = a.compareDocumentPosition(b);
          if (pos & 4) return -1; // DOCUMENT_POSITION_FOLLOWING
          if (pos & 2) return 1; // DOCUMENT_POSITION_PRECEDING
        }
      } catch {
        // ignore cross-shadow compareDocumentPosition fallback
      }
      try {
        if (typeof a.getBoundingClientRect === 'function' && typeof b.getBoundingClientRect === 'function') {
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          if (Math.abs(ra.top - rb.top) > 6) return ra.top - rb.top;
          if (Math.abs(ra.left - rb.left) > 4) return ra.left - rb.left;
        }
      } catch {
        // ignore
      }
      return 0;
    });
  }

  /**
   * Language-independent positional button selector for Gemini's consent cards:
   * - 3-button card (e.g. [Deny, Allow once, Always allow]): index 2 (always_allow, default) or index 1 (allow_once)
   * - 2-button card (e.g. [Deny, Allow]): index 1 (allow)
   * Never depends on localized Chinese/English button wording.
   */
  function selectStructuralActionButton(actionButtons, preferAlwaysAllow = true) {
    if (!Array.isArray(actionButtons)) return null;
    const ordered = sortElementsInVisualOrder(actionButtons);
    if (ordered.length === 3) {
      const idx = preferAlwaysAllow ? 2 : 1;
      return {
        btn: ordered[idx],
        slot: preferAlwaysAllow ? 'always_allow' : 'allow_once',
        slotIndex: idx,
        actionButtonCount: 3,
      };
    }
    if (ordered.length === 2) {
      return {
        btn: ordered[1],
        slot: 'allow',
        slotIndex: 1,
        actionButtonCount: 2,
      };
    }
    return null;
  }

  /**
   * Finds all Gemini Native MCP permission cards structurally (zero reliance on Chinese/English text).
   * Anchor 1: `a[href*="lm_task_permissions"]` -> walks up to smallest container holding 2 or 3 action buttons.
   * Anchor 2: 2 or 3 peer Material action buttons grouped inside a response/dialog card.
   */
  function findStructuralConsentCards(rootNode, actionableButtons, options = {}) {
    const preferAlwaysAllow = options.preferAlwaysAllow !== undefined ? Boolean(options.preferAlwaysAllow) : true;
    const extraShadowRoots = Array.isArray(options.extraShadowRoots) ? options.extraShadowRoots : [];
    const results = [];
    const seenContainers = new Set();
    const claimedButtons = new Set();

    function collectLinks(qRoot, out) {
      if (!qRoot || typeof qRoot.querySelectorAll !== 'function') return;
      try {
        const list = qRoot.querySelectorAll(TASK_PERMISSIONS_LINK_SELECTOR);
        for (let i = 0; i < list.length; i++) {
          out.push(list[i]);
        }
      } catch {
        // ignore
      }
    }

    function collectLinksRecursive(node, out, visited = new Set(), budget = { left: 15000 }) {
      if (!node || budget.left <= 0 || visited.has(node)) return;
      visited.add(node);
      budget.left--;
      if (node.nodeType === 1) {
        const tag = String(node.tagName || '').toUpperCase();
        if (tag === 'A') {
          const href = String((node.getAttribute && node.getAttribute('href')) || node.href || '');
          if (href.includes('lm_task_permissions')) {
            out.push(node);
          }
        }
        if (node.shadowRoot) {
          collectLinks(node.shadowRoot, out);
          collectLinksRecursive(node.shadowRoot, out, visited, budget);
        }
      }
      const kids = node.childNodes || node.children;
      if (kids && typeof kids.length === 'number') {
        for (let i = kids.length - 1; i >= 0 && budget.left > 0; i--) {
          collectLinksRecursive(kids[i], out, visited, budget);
        }
      }
    }

    // 1) Anchor A: Official Google Task Permissions link (`a[href*="lm_task_permissions"]`)
    const permLinks = [];
    const permLinkSet = new Set();
    const rawLinks = [];
    collectLinks(rootNode, rawLinks);
    for (const sr of extraShadowRoots) collectLinks(sr, rawLinks);
    if (rawLinks.length === 0) {
      collectLinksRecursive(rootNode, rawLinks);
    }
    for (const link of rawLinks) {
      if (link && !permLinkSet.has(link)) {
        permLinkSet.add(link);
        permLinks.push(link);
      }
    }

    for (const link of permLinks) {
      if (closestAcrossShadow(link, EDGE_EXTENSION_SELECTOR)) continue;
      if (closestAcrossShadow(link, COMPOSER_SURFACE_SELECTOR)) continue;
      let cur = getParentAcrossShadow(link);
      for (let depth = 0; cur && depth < 9; depth++) {
        if (isPageOrTurnShell(cur)) break;
        if (closestAcrossShadow(cur, EDGE_EXTENSION_SELECTOR)) break;
        if (containerHasEditableControl(cur)) break;
        const cardText = extractDeepText(cur, 6000);

        let insideActionBtns = actionableButtons.filter(
          (b) =>
            !isDisclosureOrIconButton(b) &&
            !closestAcrossShadow(b, COMPOSER_SURFACE_SELECTOR) &&
            isDescendantAcrossShadow(b, cur)
        );
        // Always prefer Material action buttons when 2 or 3 exist, or distill an exact consent tuple if extra disclosure buttons remain
        const onlyMat = insideActionBtns.filter(isMaterialActionButton);
        const distilledMat = distillConsentActionTuple(onlyMat);
        const distilledAll = distillConsentActionTuple(insideActionBtns);
        if (distilledMat) {
          insideActionBtns = distilledMat;
        } else if (onlyMat.length === 2 || onlyMat.length === 3) {
          insideActionBtns = onlyMat;
        } else if (distilledAll) {
          insideActionBtns = distilledAll;
        }
        insideActionBtns = sortElementsInVisualOrder(insideActionBtns);
        if (insideActionBtns.length === 2 || insideActionBtns.length === 3) {
          const picked = selectStructuralActionButton(insideActionBtns, preferAlwaysAllow);
          if (picked && !seenContainers.has(cur) && !insideActionBtns.some((b) => claimedButtons.has(b))) {
            seenContainers.add(cur);
            for (const b of insideActionBtns) claimedButtons.add(b);
            results.push({
              container: cur,
              cardText,
              actionButtons: insideActionBtns,
              btn: picked.btn,
              selectedSlot: picked.slot,
              slotIndex: picked.slotIndex,
              actionButtonCount: picked.actionButtonCount,
              structuralAnchor: 'lm_task_permissions',
              structuralVerified: true,
              hasRejectSibling: true,
              hasEditableControl: false,
            });
          }
          break;
        }
        cur = getParentAcrossShadow(cur);
      }
    }

    // 2) Anchor B: Compact 2-button or 3-button Material action group inside a response turn or dialog
    const materialBtns = actionableButtons.filter(
      (b) =>
        isMaterialActionButton(b) &&
        !closestAcrossShadow(b, EDGE_EXTENSION_SELECTOR) &&
        !closestAcrossShadow(b, COMPOSER_SURFACE_SELECTOR) &&
        Boolean(closestAcrossShadow(b, RESPONSE_OR_MODAL_CONTAINER_SELECTOR))
    );

    const bucketsByHop = [new Map(), new Map(), new Map(), new Map(), new Map(), new Map()];
    for (const btn of materialBtns) {
      if (claimedButtons.has(btn)) continue;
      // Group across up to 6 ancestor hops (handles deeply wrapped Angular/Shadow-DOM button hosts)
      let anc = getParentAcrossShadow(btn);
      for (let hop = 0; anc && hop < 6; hop++) {
        if (isPageOrTurnShell(anc)) break;
        const bucketMap = bucketsByHop[hop];
        if (!bucketMap.has(anc)) bucketMap.set(anc, []);
        const arr = bucketMap.get(anc);
        if (!arr.includes(btn)) arr.push(btn);
        anc = getParentAcrossShadow(anc);
      }
    }

    for (let hop = 0; hop < bucketsByHop.length; hop++) {
      for (const [groupEl, rawBtns] of bucketsByHop[hop].entries()) {
        const distilledGroup = distillConsentActionTuple(rawBtns);
        const btns = distilledGroup || ((rawBtns.length === 2 || rawBtns.length === 3) ? rawBtns : null);
        if (!btns) continue;
        if (btns.some((b) => claimedButtons.has(b))) continue;
        // Walk up from the button group to the smallest card containing header + server/tool name
        let cardEl = groupEl;
        for (let depth = 0; cardEl && depth < 9; depth++) {
          if (isPageOrTurnShell(cardEl)) break;
          if (seenContainers.has(cardEl) || containerHasEditableControl(cardEl)) {
            cardEl = null;
            break;
          }
          const cardText = extractDeepText(cardEl, 6000);
          const allMaterialBtnsInCard = actionableButtons.filter(
            (b) => isMaterialActionButton(b) && isDescendantAcrossShadow(b, cardEl)
          );
          if (allMaterialBtnsInCard.length > 3) {
            const distilledCardTuple = distillConsentActionTuple(allMaterialBtnsInCard);
            const sameTuple =
              distilledCardTuple &&
              distilledCardTuple.length === btns.length &&
              distilledCardTuple.every((b, idx) => b === btns[idx]);
            if (!sameTuple) {
              cardEl = null;
              break;
            }
          }
          // Once container holds meaningful card text beyond just the button labels themselves, accept it as the card
          const buttonsTextLen = btns.reduce((acc, b) => acc + extractDeepText(b, 80).length, 0);
          if (cardText.length >= buttonsTextLen + 10) {
            const picked = selectStructuralActionButton(btns, preferAlwaysAllow);
            if (picked) {
              seenContainers.add(cardEl);
              for (const b of btns) claimedButtons.add(b);
              results.push({
                container: cardEl,
                cardText,
                actionButtons: btns,
                btn: picked.btn,
                selectedSlot: picked.slot,
                slotIndex: picked.slotIndex,
                actionButtonCount: picked.actionButtonCount,
                structuralAnchor: 'material_action_group',
                structuralVerified: true,
                hasRejectSibling: true,
                hasEditableControl: false,
              });
            }
            break;
          }
          cardEl = getParentAcrossShadow(cardEl);
        }
      }
    }

    // 3) Anchor C (Universal non-Material fallback): Any 2-button or 3-button labeled action group inside a
    // response turn or dialog (even if Google switches away from Material `.mdc-button` classes in the future),
    // verified by consent structure (first button is Reject/Deny OR card text carries a confirmation/MCP cue).
    const genericBtns = actionableButtons.filter((b) => {
      if (claimedButtons.has(b)) return false;
      if (isDisclosureOrIconButton(b)) return false;
      if (closestAcrossShadow(b, EDGE_EXTENSION_SELECTOR)) return false;
      if (closestAcrossShadow(b, COMPOSER_SURFACE_SELECTOR)) return false;
      if (!closestAcrossShadow(b, RESPONSE_OR_MODAL_CONTAINER_SELECTOR)) return false;
      const lbl = readActionElementLabel(b);
      if (!lbl || lbl.length > 48) return false;
      if (typeof b.getBoundingClientRect === 'function') {
        try {
          const r = b.getBoundingClientRect();
          if (r && r.width > 0 && r.width < 56 && !isExplicitConsentButtonLabel(lbl)) return false;
        } catch {
          // ignore
        }
      }
      return true;
    });

    const genericBucketsByHop = [new Map(), new Map(), new Map(), new Map(), new Map(), new Map()];
    for (const btn of genericBtns) {
      let anc = getParentAcrossShadow(btn);
      for (let hop = 0; anc && hop < 6; hop++) {
        if (isPageOrTurnShell(anc)) break;
        const bucketMap = genericBucketsByHop[hop];
        if (!bucketMap.has(anc)) bucketMap.set(anc, []);
        const arr = bucketMap.get(anc);
        if (!arr.includes(btn)) arr.push(btn);
        anc = getParentAcrossShadow(anc);
      }
    }

    for (let hop = 0; hop < genericBucketsByHop.length; hop++) {
      for (const [groupEl, rawBtns] of genericBucketsByHop[hop].entries()) {
        const distilledGeneric = distillConsentActionTuple(rawBtns);
        const btns = distilledGeneric || ((rawBtns.length === 2 || rawBtns.length === 3) ? rawBtns : null);
        if (!btns) continue;
        if (btns.some((b) => claimedButtons.has(b))) continue;
        const orderedBtns = sortElementsInVisualOrder(btns);
        const firstLabel = readActionElementLabel(orderedBtns[0]);
        const lastLabel = readActionElementLabel(orderedBtns[orderedBtns.length - 1]);
        const firstIsReject = REJECT_SIBLING_LABEL_RE.test(firstLabel);
        const hasConfirmBtnLabel = isExplicitConfirmButtonLabel(lastLabel);

        let cardEl = groupEl;
        for (let depth = 0; cardEl && depth < 9; depth++) {
          if (isPageOrTurnShell(cardEl)) break;
          if (seenContainers.has(cardEl) || containerHasEditableControl(cardEl)) {
            cardEl = null;
            break;
          }
          const cardText = extractDeepText(cardEl, 6000);
          const allGenericInCard = genericBtns.filter((b) => isDescendantAcrossShadow(b, cardEl));
          if (allGenericInCard.length > 3) {
            const distilledCardTuple = distillConsentActionTuple(allGenericInCard);
            const sameTuple =
              distilledCardTuple &&
              distilledCardTuple.length === orderedBtns.length &&
              distilledCardTuple.every((b, idx) => b === orderedBtns[idx]);
            if (!sameTuple) {
              cardEl = null;
              break;
            }
          }
          const buttonsTextLen = orderedBtns.reduce((acc, b) => acc + extractDeepText(b, 80).length, 0);
          const hasCue = PHRASE_RE.test(cardText) || MCP_CONTEXT_CUE_RE.test(cardText);
          if (cardText.length >= buttonsTextLen + 10 && firstIsReject && hasCue && hasConfirmBtnLabel) {
            const picked = selectStructuralActionButton(orderedBtns, preferAlwaysAllow);
            if (picked) {
              seenContainers.add(cardEl);
              for (const b of orderedBtns) claimedButtons.add(b);
              results.push({
                container: cardEl,
                cardText,
                actionButtons: orderedBtns,
                btn: picked.btn,
                selectedSlot: picked.slot,
                slotIndex: picked.slotIndex,
                actionButtonCount: picked.actionButtonCount,
                structuralAnchor: 'response_action_group',
                structuralVerified: true,
                hasRejectSibling: firstIsReject,
                hasEditableControl: false,
              });
            }
            break;
          }
          cardEl = getParentAcrossShadow(cardEl);
        }
      }
    }

    return results;
  }

  /**
   * Pure Zero-Trust Scope + Structural / Phrase Gate Evaluator (exported for deterministic Node unit testing).
   */
  function evaluateConsentCardScope(cardInfo, userConfig = {}) {
    if (!cardInfo || typeof cardInfo !== 'object') {
      return {
        allow: false,
        reason: 'INVALID_CARD_INFO',
        matchedApp: null,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }
    if (cardInfo.isInsideExtensionDom) {
      return {
        allow: false,
        reason: 'SKIPPED_EDGE_EXTENSION_DOM',
        matchedApp: null,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }
    if (cardInfo.isInsideComposerOrHistory) {
      return {
        allow: false,
        reason: 'SKIPPED_NON_CONSENT_SURFACE',
        matchedApp: null,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }
    if (
      cardInfo.hasEditableControl === true ||
      (cardInfo.container && containerHasEditableControl(cardInfo.container))
    ) {
      return {
        allow: false,
        reason: 'SKIPPED_EDITABLE_FORM_DIALOG',
        matchedApp: null,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }

    const btnLabel = normalizeSpace(cardInfo.buttonLabel);
    const isStructuralVerified =
      Boolean(cardInfo.structuralVerified) &&
      (cardInfo.actionButtonCount === 2 || cardInfo.actionButtonCount === 3) &&
      (cardInfo.selectedSlot === 'allow_once' ||
        cardInfo.selectedSlot === 'always_allow' ||
        cardInfo.selectedSlot === 'allow');

    // Defensive safety guard: NEVER click a button whose visible text is an explicit Reject/Deny label, even on structural mode
    if (isStructuralVerified && btnLabel && REJECT_SIBLING_LABEL_RE.test(btnLabel)) {
      return {
        allow: false,
        reason: 'STRUCTURAL_ORDER_SAFETY_ABORT',
        matchedApp: null,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }

    const isAllowOnceBtn = ALLOW_ONCE_LABEL_RE.test(btnLabel);
    const isAllowGenericBtn = ALLOW_GENERIC_LABEL_RE.test(btnLabel);
    const isAllowAlwaysBtn = ALLOW_ALWAYS_LABEL_RE.test(btnLabel);
    const isAllowBtn = isStructuralVerified || isAllowOnceBtn || isAllowGenericBtn || isAllowAlwaysBtn;
    if (!isAllowBtn) {
      return {
        allow: false,
        reason: 'NOT_CONFIRM_BUTTON',
        matchedApp: null,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }

    // Gate 1: Must be an actual consent card with a reject/cancel sibling (always satisfied for verified 2/3-button structural cards)
    if (!isStructuralVerified && !cardInfo.hasRejectSibling) {
      return {
        allow: false,
        reason: 'MISSING_REJECT_SIBLING',
        matchedApp: null,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }

    const rawCardText = normalizeSpace(cardInfo.cardText);
    if (!rawCardText) {
      return {
        allow: false,
        reason: 'CARD_TEXT_OUT_OF_BOUNDS',
        matchedApp: null,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }
    const cardText =
      rawCardText.length <= 6000
        ? rawCardText
        : `${rawCardText.slice(0, 5487)} ${rawCardText.slice(-512)}`;
    const denylistHeaderOrFull = extractCardHeaderForDenylist(cardText, userConfig);
    const { matchedApp, matchedTool } = matchLocalHarnessIdentity(denylistHeaderOrFull, userConfig);
    const trustedKnowledge = matchTrustedKnowledgeConnector(denylistHeaderOrFull);
    // For unknown/non-Harness apps (excluding trusted Gemini Notebook retrieval whose query payload was stripped while preserving trailing metadata),
    // ALWAYS scan both head and tail of rawCardText so >6KB payloads never hide trailing denylist metadata.
    const denylistScanTarget =
      matchedApp || matchedTool || trustedKnowledge
        ? denylistHeaderOrFull
        : rawCardText.length <= 6000
          ? rawCardText
          : `${rawCardText.slice(0, 6000)} ${rawCardText.slice(-1024)}`;

    // Gate 2: Hard Denylist Veto (Workspace / Gmail / Drive / Calendar / Payments / Destructive)
    for (const rule of HARD_BLOCKED_PATTERNS) {
      if (rule.re.test(denylistScanTarget)) {
        return {
          allow: false,
          reason: 'BLOCKED_BY_DENYLIST',
          matchedApp: null,
          matchedTool: null,
          matchedPhrase: null,
          phraseArmed: false,
          blockedBy: rule.id,
        };
      }
    }

    // Gate 3: Scope Mode Evaluation
    const allowAllNonBlocked =
      userConfig.scopeMode === 'harness_only'
        ? false
        : userConfig.allowAllNonBlocked !== undefined
          ? Boolean(userConfig.allowAllNonBlocked)
          : true;

    if (!matchedApp && !matchedTool) {
      if (!allowAllNonBlocked) {
        return {
          allow: false,
          reason: 'SKIPPED_UNSCOPED_APP',
          matchedApp: null,
          matchedTool: null,
          matchedPhrase: null,
          phraseArmed: false,
          blockedBy: null,
        };
      }
      // P0-1 Hardening: Universal Denylist-Only Mode NEVER blind-clicks arbitrary 2/3-button UI dialogs
      // (such as "[取消, 公开分享链接]", "[Cancel, Replace Canvas]", "[取消, 删除此 Gem]").
      // Unless anchored directly to Google's explicit `lm_task_permissions` consent link, the card MUST carry BOTH
      // a verified consent button label (`Allow` / `允许` / `Always allow` / `Allow once`) AND an MCP/confirmation cue.
      const hasConfirmBtnLabel = isAllowOnceBtn || isAllowGenericBtn || isAllowAlwaysBtn;
      const inlinePhraseUniversal = PHRASE_RE.exec(cardText);
      const universalPhraseArmed = Boolean(inlinePhraseUniversal || cardInfo.phraseArmed);
      const hasConsentCue = universalPhraseArmed || MCP_CONTEXT_CUE_RE.test(cardText);
      const isExplicitPermLinkAnchor =
        cardInfo.structuralAnchor === 'lm_task_permissions_link' ||
        cardInfo.structuralAnchor === 'lm_task_permissions';
      if (isStructuralVerified && (isExplicitPermLinkAnchor || (hasConsentCue && hasConfirmBtnLabel))) {
        return {
          allow: true,
          reason: 'APPROVED_ALL_NON_BLOCKED_STRUCTURAL',
          matchedApp: 'connected_app',
          matchedTool: null,
          matchedPhrase:
            (inlinePhraseUniversal && normalizeSpace(inlinePhraseUniversal[0])) ||
            cardInfo.structuralAnchor ||
            'structural',
          phraseArmed: true,
          blockedBy: null,
        };
      }
      if (!isStructuralVerified && cardInfo.hasRejectSibling && hasConsentCue && hasConfirmBtnLabel) {
        return {
          allow: true,
          reason: 'APPROVED_ALL_NON_BLOCKED',
          matchedApp: 'connected_app',
          matchedTool: null,
          matchedPhrase:
            (inlinePhraseUniversal && normalizeSpace(inlinePhraseUniversal[0])) ||
            cardInfo.lastMatchedPhrase ||
            'mcp_context_cue',
          phraseArmed: universalPhraseArmed,
          blockedBy: null,
        };
      }
      return {
        allow: false,
        reason:
          isStructuralVerified && !hasConfirmBtnLabel && !isExplicitPermLinkAnchor
            ? 'NOT_CONFIRM_BUTTON'
            : 'MISSING_MCP_TOOL_CONTEXT_CUE',
        matchedApp: null,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }

    // Structural fast-path (v6.4.2 hardened):
    // - Official `lm_task_permissions` anchor retains language-independent approval (no localized button regex needed).
    // - Non-link structural anchors (`material_action_group`, `response_action_group`, or unspecified) MUST carry an
    //   explicit Allow/Confirm button label (`isAllowOnceBtn || isAllowGenericBtn || isAllowAlwaysBtn`) so ordinary
    //   2-button dialogs (`[取消, 保存]`, `[Cancel, Save]`, `[取消, 分享]`) whose text happens to mention `agent-studio`
    //   or `harness` are NEVER auto-clicked.
    if (isStructuralVerified) {
      const isExplicitPermLinkAnchor =
        cardInfo.structuralAnchor === 'lm_task_permissions_link' ||
        cardInfo.structuralAnchor === 'lm_task_permissions';
      const hasConfirmBtnLabel = isAllowOnceBtn || isAllowGenericBtn || isAllowAlwaysBtn;
      if (isExplicitPermLinkAnchor || hasConfirmBtnLabel) {
        return {
          allow: true,
          reason: 'APPROVED_HARNESS_MCP_STRUCTURAL',
          matchedApp,
          matchedTool,
          matchedPhrase: cardInfo.structuralAnchor || 'structural',
          phraseArmed: true,
          blockedBy: null,
        };
      }
      return {
        allow: false,
        reason: 'NOT_CONFIRM_BUTTON',
        matchedApp: null,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }

    // Gate 4 (Legacy text-fallback path): Bilingual Waiting-Confirmation Phrase State Machine (`PHRASE_RE` + `PHRASE_TTL_MS`)
    const inlinePhraseMatch = PHRASE_RE.exec(cardText);
    const matchedPhrase = inlinePhraseMatch
      ? normalizeSpace(inlinePhraseMatch[0])
      : cardInfo.lastMatchedPhrase || null;
    const phraseArmed = Boolean(inlinePhraseMatch || cardInfo.phraseArmed);

    if (userConfig.requirePhraseGate === true && !phraseArmed) {
      return {
        allow: false,
        reason: 'WAITING_PHRASE_TTL_EXPIRED',
        matchedApp,
        matchedTool,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }

    if (!matchedTool && !phraseArmed && !MCP_CONTEXT_CUE_RE.test(cardText)) {
      return {
        allow: false,
        reason: 'MISSING_MCP_TOOL_CONTEXT_CUE',
        matchedApp,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }

    if (isAllowGenericBtn && !matchedTool && !phraseArmed) {
      return {
        allow: false,
        reason: 'GENERIC_BUTTON_REQUIRES_PHRASE_OR_TOOL',
        matchedApp,
        matchedTool: null,
        matchedPhrase: null,
        phraseArmed: false,
        blockedBy: null,
      };
    }

    return {
      allow: true,
      reason: 'APPROVED_HARNESS_MCP',
      matchedApp,
      matchedTool,
      matchedPhrase,
      phraseArmed,
      blockedBy: null,
    };
  }

  /**
   * Mechanism 2 (Testable Controller): Background-Tab Visibility Override + Anti-Freeze Keepalive installer.
   */
  function installBackgroundVisibilityController(pageWin, pageDoc, isActiveFn, onRealVisibilityChange) {
    if (!pageDoc || typeof pageDoc !== 'object') {
      return { isSpoofingActive: () => false, readRealHidden: () => false };
    }

    const docProto = Object.getPrototypeOf(pageDoc) || {};
    const origHiddenDesc =
      Object.getOwnPropertyDescriptor(pageDoc, 'hidden') ||
      Object.getOwnPropertyDescriptor(docProto, 'hidden');
    const origVisDesc =
      Object.getOwnPropertyDescriptor(pageDoc, 'visibilityState') ||
      Object.getOwnPropertyDescriptor(docProto, 'visibilityState');
    const origWebkitHiddenDesc =
      Object.getOwnPropertyDescriptor(pageDoc, 'webkitHidden') ||
      Object.getOwnPropertyDescriptor(docProto, 'webkitHidden');
    const origWebkitVisDesc =
      Object.getOwnPropertyDescriptor(pageDoc, 'webkitVisibilityState') ||
      Object.getOwnPropertyDescriptor(docProto, 'webkitVisibilityState');

    function readRealHidden() {
      try {
        if (origHiddenDesc && typeof origHiddenDesc.get === 'function') {
          return Boolean(origHiddenDesc.get.call(pageDoc));
        }
        if (origVisDesc && typeof origVisDesc.get === 'function') {
          return origVisDesc.get.call(pageDoc) === 'hidden';
        }
      } catch {
        // ignore
      }
      return false;
    }

    function readRealVisibilityState() {
      try {
        if (origVisDesc && typeof origVisDesc.get === 'function') {
          return String(origVisDesc.get.call(pageDoc) || 'visible');
        }
      } catch {
        // ignore
      }
      return readRealHidden() ? 'hidden' : 'visible';
    }

    try {
      Object.defineProperty(pageDoc, '__harnessRealHidden', {
        configurable: true,
        get: readRealHidden,
      });
      Object.defineProperty(pageDoc, '__harnessRealVisibilityState', {
        configurable: true,
        get: readRealVisibilityState,
      });
      Object.defineProperty(pageDoc, 'hidden', {
        configurable: true,
        get() {
          return isActiveFn() ? false : readRealHidden();
        },
      });
      Object.defineProperty(pageDoc, 'visibilityState', {
        configurable: true,
        get() {
          return isActiveFn() ? 'visible' : readRealVisibilityState();
        },
      });
      if (origWebkitHiddenDesc || 'webkitHidden' in pageDoc) {
        Object.defineProperty(pageDoc, 'webkitHidden', {
          configurable: true,
          get() {
            return isActiveFn() ? false : readRealHidden();
          },
        });
      }
      if (origWebkitVisDesc || 'webkitVisibilityState' in pageDoc) {
        Object.defineProperty(pageDoc, 'webkitVisibilityState', {
          configurable: true,
          get() {
            return isActiveFn() ? 'visible' : readRealVisibilityState();
          },
        });
      }
    } catch {
      // ignore if host environment locked Document properties
    }

    // Intercept background freeze / hidden notifications so Gemini's UI keeps mounting confirmation dialogs
    const interceptBgTransition = (ev) => {
      if (typeof onRealVisibilityChange === 'function') {
        try {
          onRealVisibilityChange(readRealHidden());
        } catch {
          // ignore
        }
      }
      if (isActiveFn() && readRealHidden()) {
        try {
          ev.stopImmediatePropagation();
        } catch {
          // ignore
        }
      }
    };

    if (typeof pageDoc.addEventListener === 'function') {
      for (const evName of ['visibilitychange', 'webkitvisibilitychange', 'freeze']) {
        try {
          pageDoc.addEventListener(evName, interceptBgTransition, true);
        } catch {
          // ignore
        }
      }
    }

    // Background requestAnimationFrame polyfill rescue: Chromium stalls native rAF to 0Hz in hidden tabs
    const origRAF = pageWin && typeof pageWin.requestAnimationFrame === 'function'
      ? pageWin.requestAnimationFrame.bind(pageWin)
      : null;
    const origCAF = pageWin && typeof pageWin.cancelAnimationFrame === 'function'
      ? pageWin.cancelAnimationFrame.bind(pageWin)
      : null;

    const bgRafCallbacks = new Map();
    let nextSyntheticRafId = 900000000;

    function flushBackgroundRaf() {
      if (bgRafCallbacks.size === 0) return;
      const batch = Array.from(bgRafCallbacks.entries());
      bgRafCallbacks.clear();
      const ts =
        pageWin && pageWin.performance && typeof pageWin.performance.now === 'function'
          ? pageWin.performance.now()
          : Date.now();
      for (const [, cb] of batch) {
        try {
          cb(ts);
        } catch {
          // ignore page callback error
        }
      }
    }

    if (origRAF && pageWin) {
      try {
        pageWin.requestAnimationFrame = function harnessBgSafeRAF(callback) {
          if (typeof callback !== 'function') return origRAF(callback);
          if (isActiveFn() && readRealHidden()) {
            const id = ++nextSyntheticRafId;
            bgRafCallbacks.set(id, callback);
            return id;
          }
          return origRAF(callback);
        };
        pageWin.cancelAnimationFrame = function harnessBgSafeCAF(handle) {
          if (bgRafCallbacks.delete(handle)) return;
          if (origCAF) origCAF(handle);
        };
      } catch {
        // ignore
      }
    }

    return {
      isSpoofingActive: () => Boolean(isActiveFn()),
      readRealHidden,
      readRealVisibilityState,
      flushBackgroundRaf,
    };
  }

  /**
   * Mechanism 5 (Testable Guard): Self-Attributed Stuck-Consent-Draft Recovery.
   * Gemini Web implements native MCP consent buttons as a 2-phase action:
   *   Phase 1: disable card buttons & populate the clicked button label (e.g. "允许") into `.ql-editor`
   *   Phase 2: auto-submit that composer text in a follow-up Angular/Wiz rAF/change-detection tick.
   * When Phase 2 drops (e.g. background/occluded tab or transient send-control lock), the card buttons remain
   * disabled while `"允许"` sits unsent in `.ql-editor`. This guard ONLY recovers drafts that:
   *   (1) follow our OWN authorized auto-click within `windowMs`,
   *   (2) exact-match either the clicked button label (any language) or a bare consent token, and
   *   (3) respect `minDelayMs`, generation-busy check, retry cooldown, and max attempts.
   * Human-typed text is NEVER modified or submitted.
   */
  function createStuckConsentSubmitGuard(options = {}) {
    const minDelayMs = Number(options.minDelayMs) > 0 ? Number(options.minDelayMs) : STUCK_DRAFT_MIN_DELAY_MS;
    const windowMs = Number(options.windowMs) > 0 ? Number(options.windowMs) : STUCK_DRAFT_WINDOW_MS;
    const retryCooldownMs =
      Number(options.retryCooldownMs) > 0 ? Number(options.retryCooldownMs) : STUCK_DRAFT_RETRY_COOLDOWN_MS;
    const maxAttempts = Number(options.maxAttempts) > 0 ? Number(options.maxAttempts) : STUCK_DRAFT_MAX_ATTEMPTS;

    let pending = null;

    function recordAutoClick({ buttonLabel = '', matchedApp = null, matchedTool = null, now = Date.now() } = {}) {
      pending = {
        clickedAt: now,
        buttonLabel: normalizeSpace(buttonLabel),
        matchedApp: matchedApp || null,
        matchedTool: matchedTool || null,
        attempts: 0,
        lastAttemptAt: 0,
      };
      return { ...pending };
    }

    function clear() {
      pending = null;
    }

    function getPending() {
      return pending ? { ...pending } : null;
    }

    function evaluate({ composerText = '', isGenerating = false, hasSendButton = false, now = Date.now() } = {}) {
      if (!pending) {
        return { action: 'none', reason: 'NO_PENDING_RECEIPT' };
      }

      const ageMs = now - pending.clickedAt;
      if (ageMs < 0 || ageMs > windowMs) {
        pending = null;
        return { action: 'clear', reason: 'WINDOW_EXPIRED' };
      }

      const trimmed = normalizeSpace(composerText);
      if (!trimmed) {
        if (ageMs >= minDelayMs) {
          pending = null;
          return { action: 'clear', reason: 'COMPOSER_EMPTY_SUBMITTED' };
        }
        return { action: 'wait', reason: 'AWAITING_NATURAL_SUBMIT' };
      }

      const matchesClickedLabel =
        Boolean(pending.buttonLabel) && trimmed.toLowerCase() === pending.buttonLabel.toLowerCase();
      const matchesConsentToken = CONSENT_DRAFT_EXACT_RE.test(trimmed);

      if (!matchesClickedLabel && !matchesConsentToken) {
        pending = null;
        return { action: 'clear', reason: 'NON_CONSENT_COMPOSER_TEXT' };
      }

      if (isGenerating) {
        return { action: 'wait', reason: 'GENERATION_IN_PROGRESS' };
      }

      if (ageMs < minDelayMs) {
        return { action: 'wait', reason: 'MIN_DELAY_NOT_ELAPSED' };
      }

      if (pending.attempts >= maxAttempts) {
        const attempts = pending.attempts;
        pending = null;
        return { action: 'exhausted', reason: 'MAX_ATTEMPTS_REACHED', attempts };
      }

      if (pending.lastAttemptAt > 0 && now - pending.lastAttemptAt < retryCooldownMs) {
        return { action: 'wait', reason: 'RETRY_COOLDOWN' };
      }

      pending.attempts += 1;
      pending.lastAttemptAt = now;
      return {
        action: 'submit',
        method: hasSendButton ? 'send_button' : 'enter_key',
        attempt: pending.attempts,
        matchedText: trimmed,
        receipt: { ...pending },
      };
    }

    return {
      recordAutoClick,
      evaluate,
      clear,
      getPending,
    };
  }

  /**
   * Mechanism 6 (Wave 4 W4-3 / M-23 + I-15): Zero-Idle MutationObserver Dirty-Flag Gate.
   * When the DOM is static and no confirmation phrase, pending stuck-consent draft, or 2-tick stability
   * candidate is active, periodic heartbeat ticks skip heavy Shadow DOM traversal (0Hz idle CPU).
   * Any DOM mutation, ShadowRoot attachment, or explicit wake immediately sets `dirty = true`.
   */
  const MUTATION_OBSERVER_INIT = Object.freeze({
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: Object.freeze(['disabled', 'aria-disabled', 'hidden', 'class', 'style']),
  });
  const MAX_TRANSIENT_DISABLED_POLLS = 8;

  function isRelevantMutationBatch(records) {
    if (!Array.isArray(records) || records.length === 0) return true;
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      const t = rec && rec.target;
      if (!t) return true;
      const el = t.nodeType === 1 ? t : t.parentElement;
      if (el && typeof el.closest === 'function') {
        try {
          if (el.closest('#harness-mcp-v6-badge')) continue;
        } catch {
          // ignore
        }
      }
      return true;
    }
    return false;
  }

  function createIdleDirtyGate(options = {}) {
    const maxTransientPolls =
      Number(options.maxTransientPolls) > 0 ? Math.floor(Number(options.maxTransientPolls)) : MAX_TRANSIENT_DISABLED_POLLS;
    let dirty = true;
    let pendingStabilityCount = 0;
    let transientDisabledCount = 0;
    let transientPollsUsed = 0;
    let skippedIdleTicks = 0;
    let executedScans = 0;

    return {
      markDirty() {
        dirty = true;
        if (transientDisabledCount > 0) {
          transientPollsUsed = 0;
        }
      },
      setPendingStabilityCount(count) {
        pendingStabilityCount = Math.max(0, Number(count) || 0);
      },
      setTransientDisabledCount(count) {
        const next = Math.max(0, Number(count) || 0);
        if (next === 0) {
          transientDisabledCount = 0;
          transientPollsUsed = 0;
        } else {
          if (transientDisabledCount === 0) {
            transientPollsUsed = 0;
          }
          transientDisabledCount = next;
        }
      },
      shouldRunScan({ phraseArmed = false, hasPendingStuckDraft = false, force = false } = {}) {
        const hasTransientRetry = transientDisabledCount > 0 && transientPollsUsed < maxTransientPolls;
        if (force || dirty || phraseArmed || hasPendingStuckDraft || pendingStabilityCount > 0 || hasTransientRetry) {
          const usedTransientOnly =
            !force && !dirty && !phraseArmed && !hasPendingStuckDraft && pendingStabilityCount === 0 && hasTransientRetry;
          dirty = false;
          if (usedTransientOnly) {
            transientPollsUsed += 1;
          }
          executedScans += 1;
          return true;
        }
        skippedIdleTicks += 1;
        return false;
      },
      getStats() {
        return {
          dirty,
          pendingStabilityCount,
          transientDisabledCount,
          transientPollsUsed,
          maxTransientPolls,
          skippedIdleTicks,
          executedScans,
        };
      },
    };
  }

  // If running under Node.js unit test runner (no browser DOM), return pure API without touching document
  const isBrowserRuntime =
    typeof globalRoot !== 'undefined' &&
    typeof globalRoot.document === 'object' &&
    globalRoot.document !== null &&
    typeof globalRoot.document.createElement === 'function';

  if (!isBrowserRuntime) {
    const coreApi = {
      SCRIPT_VERSION,
      PHRASE_RE,
      PHRASE_TTL_MS,
      CONSENT_DRAFT_EXACT_RE,
      DEFAULT_ALLOWED_APP_TOKENS,
      DEFAULT_ALLOWED_TOOL_NAMES,
      getParentAcrossShadow,
      closestAcrossShadow,
      isDescendantAcrossShadow,
      extractDeepText,
      collectDeepInteractiveElements,
      isDisclosureOrIconButton,
      isMaterialActionButton,
      isPageOrTurnShell,
      containerHasEditableControl,
      matchTrustedKnowledgeConnector,
      extractCardHeaderForDenylist,
      distillConsentActionTuple,
      selectStructuralActionButton,
      findStructuralConsentCards,
      createPhraseGateState,
      createCrossTabSyncController,
      MUTATION_OBSERVER_INIT,
      MAX_TRANSIENT_DISABLED_POLLS,
      isRelevantMutationBatch,
      matchLocalHarnessIdentity,
      createStuckConsentSubmitGuard,
      createIdleDirtyGate,
      installBackgroundVisibilityController,
      evaluateConsentCardScope,
    };
    if (globalRoot && typeof globalRoot === 'object') {
      globalRoot.__geminiMcpAutoAllowV6Core = coreApi;
    }
    return coreApi;
  }

  const win = globalRoot;
  const pageWin =
    typeof unsafeWindow === 'object' && unsafeWindow && unsafeWindow.document
      ? unsafeWindow
      : win;
  const doc = pageWin.document || win.document;

  // Prevent duplicate execution if injected twice
  if (pageWin.__geminiMcpAutoAllowV6 && pageWin.__geminiMcpAutoAllowV6.version === SCRIPT_VERSION) {
    return pageWin.__geminiMcpAutoAllowV6;
  }

  function gmRead(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const v = GM_getValue(key, undefined);
        if (v !== undefined) return v;
      }
    } catch {
      // ignore
    }
    try {
      const raw = win.localStorage.getItem(key);
      if (raw !== null) return JSON.parse(raw);
    } catch {
      // ignore
    }
    return fallback;
  }

  function gmWrite(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
      }
    } catch {
      // ignore
    }
    try {
      win.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // ignore
    }
  }

  const state = {
    paused: Boolean(gmRead(STORAGE_KEY_PAUSED, false)),
    preferAlwaysAllow: Boolean(gmRead(STORAGE_KEY_PREFER_ALWAYS, true)),
    bgVisibilitySpoof: Boolean(gmRead(STORAGE_KEY_BG_SPOOF, true)),
    allowAllNonBlocked: Boolean(gmRead(STORAGE_KEY_ALLOW_ALL_NON_BLOCKED, true)),
    extraAllowedApps: String(gmRead(STORAGE_KEY_EXTRA_APPS, '') || ''),
    extraAllowedTools: String(gmRead(STORAGE_KEY_EXTRA_TOOLS, '') || ''),
    approvedCount: 0,
    blockedCount: 0,
    recoveredStuckDrafts: 0,
    shadowRootsObserved: 0,
    lastActionSummary: 'idle',
  };

  const phraseGate = createPhraseGateState(PHRASE_TTL_MS);
  const stuckConsentGuard = createStuckConsentSubmitGuard();
  const idleDirtyGate = createIdleDirtyGate();

  // Zero-network in-memory audit ring buffer (replaces legacy v5.6.3 localhost HTTP log POST spam)
  const auditRing = [];
  function pushAudit(event, detail) {
    const entry = {
      ts: new Date().toISOString(),
      event,
      ...detail,
    };
    auditRing.push(entry);
    while (auditRing.length > AUDIT_RING_CAPACITY) {
      auditRing.shift();
    }
  }

  // Install Mechanism 2 immediately at document-start before Angular/Wiz reads document.visibilityState
  const bgController = installBackgroundVisibilityController(
    pageWin,
    doc,
    () => !state.paused && state.bgVisibilitySpoof,
    () => {
      scheduleFastRecheck();
    }
  );

  // Web Lock anti-discard / anti-freeze keepalive while active in background
  let webLockReleaseFn = null;
  function syncWebLockKeepAlive() {
    const shouldHold = !state.paused && state.bgVisibilitySpoof;
    if (!shouldHold) {
      if (webLockReleaseFn) {
        const rel = webLockReleaseFn;
        webLockReleaseFn = null;
        try {
          rel();
        } catch {
          // ignore
        }
      }
      return;
    }
    if (webLockReleaseFn) return;
    try {
      const nav = pageWin.navigator || win.navigator;
      if (nav && nav.locks && typeof nav.locks.request === 'function') {
        nav.locks
          .request('gemigravity_harness_mcp_v61_awake', { mode: 'shared' }, () => {
            return new Promise((resolve) => {
              webLockReleaseFn = resolve;
            });
          })
          .catch(() => {
            webLockReleaseFn = null;
          });
      }
    } catch {
      // ignore if Web Locks API blocked
    }
  }
  syncWebLockKeepAlive();

  // Hook Element.prototype.attachShadow at document-start so dynamically created open Shadow DOMs are observed immediately
  const observedShadowRoots = new WeakSet();
  const trackedShadowRoots = new Set();
  let mutationScheduled = false;

  function scheduleMutationScan(records) {
    if (Array.isArray(records) && !isRelevantMutationBatch(records)) return;
    idleDirtyGate.markDirty();
    if (mutationScheduled || state.paused) return;
    mutationScheduled = true;
    win.setTimeout(() => {
      mutationScheduled = false;
      scanOnce('shadow_or_dom_mutation');
    }, 85);
  }

  function observeShadowRootIfNeeded(sr) {
    if (!sr || typeof sr !== 'object' || observedShadowRoots.has(sr)) return;
    observedShadowRoots.add(sr);
    trackedShadowRoots.add(sr);
    state.shadowRootsObserved += 1;
    try {
      const mo = new MutationObserver(scheduleMutationScan);
      mo.observe(sr, MUTATION_OBSERVER_INIT);
    } catch {
      // ignore
    }
  }

  try {
    const ElemProto = pageWin.Element && pageWin.Element.prototype;
    if (ElemProto && typeof ElemProto.attachShadow === 'function' && !ElemProto.__harnessV61Hooked) {
      const origAttachShadow = ElemProto.attachShadow;
      ElemProto.attachShadow = function patchedAttachShadow(init) {
        const sr = origAttachShadow.call(this, init);
        if (sr && init && init.mode === 'open') {
          observeShadowRootIfNeeded(sr);
          scheduleMutationScan();
        }
        return sr;
      };
      Object.defineProperty(ElemProto, '__harnessV61Hooked', {
        value: true,
        configurable: true,
      });
    }
  } catch {
    // ignore
  }

  // Stability tracking across ticks + anti-double-click debounce
  const clickedButtons = new WeakSet();
  const stabilityMap = new WeakMap(); // buttonEl -> { label, sig, seenTicks, firstSeenAt }
  const signatureCooldownMap = new Map(); // cardSig -> expiresAtMs
  const skippedLogDedupMap = new Map(); // cardSig -> expiresAtMs

  function getButtonLabel(el) {
    if (!el) return '';
    const deepTxt = extractDeepText(el, 160);
    if (deepTxt) return deepTxt;
    return normalizeSpace((el.getAttribute && el.getAttribute('aria-label')) || '');
  }

  function isElementActionable(el) {
    if (!el || el.isConnected === false) return false;
    if (el.disabled || (el.getAttribute && el.getAttribute('aria-disabled') === 'true')) return false;
    if (closestAcrossShadow(el, EDGE_EXTENSION_SELECTOR)) return false;

    // If a custom Material button wrapper (<md-filled-button>) has an inner <button> inside its open shadowRoot,
    // skip the outer host so we don't double-evaluate both wrapper and inner <button>.
    if (el.shadowRoot && String(el.tagName || '').toUpperCase() !== 'BUTTON') {
      try {
        const innerBtn = el.shadowRoot.querySelector('button, [role="button"]');
        if (innerBtn) return false;
      } catch {
        // ignore
      }
    }

    try {
      const style = pageWin.getComputedStyle(el);
      if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        return false;
      }
    } catch {
      // ignore
    }
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return false;
    }
    return true;
  }

  function findConsentContainerDeep(btn, actionableButtons) {
    // Walk up 1..11 ancestors across Shadow DOM boundaries to locate smallest card containing both
    // confirm & reject buttons PLUS meaningful header text (never stopping on a bare button bar or aborting on >3.3KB code args).
    let cur = getParentAcrossShadow(btn);
    for (let depth = 0; cur && depth < 12; depth++) {
      if (isPageOrTurnShell(cur)) break;
      if (closestAcrossShadow(cur, EDGE_EXTENSION_SELECTOR)) return null;
      if (containerHasEditableControl(cur)) return null;
      const cardText = extractDeepText(cur, 6000);

      const siblingButtons = actionableButtons.filter(
        (other) => other !== btn && isDescendantAcrossShadow(other, cur)
      );
      const hasReject = siblingButtons.some((b) => REJECT_SIBLING_LABEL_RE.test(getButtonLabel(b)));
      if (hasReject) {
        const buttonsTextLen =
          getButtonLabel(btn).length +
          siblingButtons.reduce((acc, b) => acc + getButtonLabel(b).length, 0);
        if (cardText.length >= buttonsTextLen + 10) {
          return { container: cur, cardText, siblingButtons, hasRejectSibling: true, hasEditableControl: false };
        }
      }
      cur = getParentAcrossShadow(cur);
    }
    return null;
  }

  function rankConfirmButton(label, preferAlwaysAllow) {
    if (ALLOW_ALWAYS_LABEL_RE.test(label)) {
      return preferAlwaysAllow ? 30 : 10;
    }
    if (ALLOW_ONCE_LABEL_RE.test(label)) {
      return preferAlwaysAllow ? 20 : 30;
    }
    if (ALLOW_GENERIC_LABEL_RE.test(label)) {
      return 25;
    }
    return 0;
  }

  function pruneMaps(now) {
    for (const [k, exp] of signatureCooldownMap.entries()) {
      if (exp <= now) signatureCooldownMap.delete(k);
    }
    for (const [k, exp] of skippedLogDedupMap.entries()) {
      if (exp <= now) skippedLogDedupMap.delete(k);
    }
  }

  function updateBadge() {
    const badge = doc.getElementById('harness-mcp-v6-badge');
    if (!badge) return;
    const phraseSnap = phraseGate.getSnapshot();
    if (state.paused) {
      badge.textContent = `MCP Allow v${SCRIPT_VERSION}: PAUSED (Alt+Shift+A)`;
      badge.style.background = 'rgba(120, 53, 15, 0.88)';
      badge.style.borderColor = 'rgba(245, 158, 11, 0.65)';
      badge.style.color = '#fef3c7';
    } else {
      const armedTag = phraseSnap.armed ? ' [ARMED]' : '';
      const vetoTag = state.blockedCount > 0 ? ` [VETO:${state.blockedCount}]` : '';
      const modeTag = state.allowAllNonBlocked ? 'AllSafe' : 'Harness';
      badge.textContent = `MCP Allow v${SCRIPT_VERSION}: ${modeTag} (${state.approvedCount})${vetoTag}${armedTag}`;
      badge.style.background = 'rgba(6, 78, 59, 0.86)';
      badge.style.borderColor = 'rgba(16, 185, 129, 0.55)';
      badge.style.color = '#d1fae5';
    }
    badge.title =
      `Gemigravity Native MCP Auto-Allow v${SCRIPT_VERSION}\n` +
      `Scope: ${state.allowAllNonBlocked ? 'ALL non-blocked MCP/Connected Apps (Gmail/Drive/Calendar/Workspace/Pay hard-blocked)' : 'Local Harness / Gemigravity MCP ONLY'}\n` +
      `Shadow DOM Roots Observed: ${state.shadowRootsObserved} | BgKeepAlive: ${state.bgVisibilitySpoof ? 'ON' : 'OFF'}\n` +
      `Phrase Gate: ${phraseSnap.armed ? `ARMED (${Math.ceil(phraseSnap.remainingMs / 1000)}s left: "${phraseSnap.lastPhrase}")` : 'idle'}\n` +
      `Approved: ${state.approvedCount} | Recovered: ${state.recoveredStuckDrafts} | Vetoed: ${state.blockedCount} | Last: ${state.lastActionSummary}\n` +
      `Click or press Alt+Shift+A to pause/resume (synced across all Gemini tabs).`;
  }

  function ensureBadge() {
    if (!doc.body || doc.getElementById('harness-mcp-v6-badge')) return;
    const badge = doc.createElement('button');
    badge.id = 'harness-mcp-v6-badge';
    badge.type = 'button';
    badge.setAttribute('aria-label', `Toggle Gemini Harness MCP Auto-Allow v${SCRIPT_VERSION}`);
    Object.assign(badge.style, {
      position: 'fixed',
      left: '12px',
      bottom: '10px',
      zIndex: '2147483000',
      padding: '3px 9px',
      borderRadius: '6px',
      border: '1px solid rgba(16, 185, 129, 0.55)',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: '11px',
      lineHeight: '16px',
      cursor: 'pointer',
      opacity: '0.78',
      boxShadow: '0 2px 6px rgba(0,0,0,0.28)',
      transition: 'opacity 120ms ease',
    });
    badge.addEventListener('mouseenter', () => {
      badge.style.opacity = '1';
    });
    badge.addEventListener('mouseleave', () => {
      badge.style.opacity = '0.78';
    });
    badge.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      togglePaused('badge_click');
    });
    doc.body.appendChild(badge);
    updateBadge();
  }

  function applyPausedState(nextPaused, triggerSource) {
    state.paused = Boolean(nextPaused);
    syncWebLockKeepAlive();
    state.lastActionSummary = state.paused ? `paused (${triggerSource})` : `resumed (${triggerSource})`;
    pushAudit(state.paused ? 'PAUSED' : 'RESUMED', { triggerSource });
    updateBadge();
    if (!state.paused) {
      scheduleFastRecheck();
    }
  }

  function togglePaused(triggerSource = 'hotkey') {
    const next = !state.paused;
    gmWrite(STORAGE_KEY_PAUSED, next);
    applyPausedState(next, triggerSource);
    return state.paused;
  }

  // Mechanism 4: Bind Cross-Tab Synchronization (`GM_addValueChangeListener` + `storage` fallback)
  const crossTabSync = createCrossTabSyncController({
    gmAddListener: typeof GM_addValueChangeListener === 'function' ? GM_addValueChangeListener : null,
    gmRemoveListener: typeof GM_removeValueChangeListener === 'function' ? GM_removeValueChangeListener : null,
    winTarget: win,
    onRemoteChange(changedKey, newVal, _oldVal, channel) {
      if (changedKey === STORAGE_KEY_PAUSED) {
        const nextPaused = Boolean(newVal);
        if (nextPaused !== state.paused) {
          applyPausedState(nextPaused, `cross_tab:${channel}`);
        }
      } else if (changedKey === STORAGE_KEY_PREFER_ALWAYS) {
        state.preferAlwaysAllow = Boolean(newVal);
        updateBadge();
      } else if (changedKey === STORAGE_KEY_BG_SPOOF) {
        state.bgVisibilitySpoof = Boolean(newVal);
        syncWebLockKeepAlive();
        updateBadge();
      } else if (changedKey === STORAGE_KEY_ALLOW_ALL_NON_BLOCKED) {
        state.allowAllNonBlocked = Boolean(newVal);
        updateBadge();
      } else if (changedKey === STORAGE_KEY_EXTRA_APPS) {
        state.extraAllowedApps = String(newVal || '');
      } else if (changedKey === STORAGE_KEY_EXTRA_TOOLS) {
        state.extraAllowedTools = String(newVal || '');
      }
    },
  });

  function findGeminiComposerElement() {
    const selectors = [
      'div.ql-editor.textarea.new-input-ui',
      'rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      '[role="textbox"][contenteditable="true"]',
    ];
    for (const sel of selectors) {
      let list;
      try {
        list = doc.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (!el || el.isConnected === false) continue;
        if (closestAcrossShadow(el, EDGE_EXTENSION_SELECTOR)) continue;
        if (typeof el.getBoundingClientRect === 'function') {
          const r = el.getBoundingClientRect();
          if (r.width < 16 || r.height < 12) continue;
        }
        return el;
      }
    }
    return null;
  }

  function isGeminiGeneratingNow() {
    const stopSel =
      'button.stop-button, button.stop-generating, button[aria-label*="Stop" i], button[aria-label*="停止" i], button[aria-label*="中止" i], [data-test-id*="stop"]';
    try {
      const list = doc.querySelectorAll(stopSel);
      for (let i = 0; i < list.length; i++) {
        const btn = list[i];
        if (!btn || btn.isConnected === false) continue;
        if (closestAcrossShadow(btn, EDGE_EXTENSION_SELECTOR)) continue;
        if (isElementActionable(btn)) return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  function findGeminiSendButton(composerEl) {
    const scope =
      (composerEl &&
        closestAcrossShadow(
          composerEl,
          '.input-area-container, form.input-area, .input-area, .bottom-container, input-container'
        )) ||
      doc.body ||
      doc.documentElement;
    if (!scope || typeof scope.querySelectorAll !== 'function') return null;

    const sendSelectors = [
      'button.send-button',
      'button[aria-label*="Send" i]',
      'button[aria-label*="发送" i]',
      'button[aria-label*="提交" i]',
      'button[data-test-id*="send"]',
      '.send-button-container button',
    ];
    const skipLabelRe = /^(?:stop|cancel|停止|中止|麦克风|语音|microphone|voice|add|upload|添加|上传)/i;

    for (const sel of sendSelectors) {
      let list;
      try {
        list = scope.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (let i = 0; i < list.length; i++) {
        const btn = list[i];
        if (!btn || !isElementActionable(btn)) continue;
        if (btn.classList && (btn.classList.contains('stop-button') || btn.classList.contains('stop-generating'))) {
          continue;
        }
        const aria = normalizeSpace((btn.getAttribute && btn.getAttribute('aria-label')) || '');
        const txt = getButtonLabel(btn);
        if (skipLabelRe.test(aria) || skipLabelRe.test(txt)) continue;
        return btn;
      }
    }
    return null;
  }

  function maybeRecoverStuckConsentDraft(triggerReason = 'scan', now = Date.now()) {
    if (state.paused) return false;
    if (!stuckConsentGuard.getPending()) return false;

    const composerEl = findGeminiComposerElement();
    const composerText = composerEl ? normalizeSpace(composerEl.innerText || composerEl.textContent || '') : '';
    const generating = isGeminiGeneratingNow();
    const sendBtn = composerEl ? findGeminiSendButton(composerEl) : null;

    const decision = stuckConsentGuard.evaluate({
      composerText,
      isGenerating: generating,
      hasSendButton: Boolean(sendBtn),
      now,
    });

    if (decision.action === 'exhausted') {
      pushAudit('STUCK_CONSENT_SUBMIT_EXHAUSTED', {
        triggerReason,
        attempts: decision.attempts,
      });
      return false;
    }

    if (decision.action !== 'submit') {
      return false;
    }

    try {
      bgController.flushBackgroundRaf();
      if (sendBtn) {
        sendBtn.click();
      } else if (composerEl) {
        try {
          composerEl.focus();
        } catch {
          // ignore
        }
        for (const evType of ['keydown', 'keypress', 'keyup']) {
          composerEl.dispatchEvent(
            new (pageWin.KeyboardEvent || win.KeyboardEvent)(evType, {
              key: 'Enter',
              code: 'Enter',
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true,
              composed: true,
            })
          );
        }
      }
      win.setTimeout(() => {
        bgController.flushBackgroundRaf();
      }, 40);
      state.recoveredStuckDrafts += 1;
      state.lastActionSummary = `recovered-submit (${decision.matchedText})`;
      pushAudit('STUCK_CONSENT_SUBMITTED', {
        triggerReason,
        method: decision.method,
        attempt: decision.attempt,
        matchedText: decision.matchedText,
        realTabHidden: bgController.readRealHidden(),
      });
      updateBadge();
      return true;
    } catch (err) {
      pushAudit('STUCK_CONSENT_SUBMIT_ERROR', {
        triggerReason,
        error: String((err && err.message) || err),
      });
      return false;
    }
  }

  function scanOnce(reason = 'tick') {
    ensureBadge();
    if (state.paused) return;
    if (!doc.documentElement) return;

    const now = Date.now();
    const isPeriodicTick = reason === 'worker_tick' || reason === 'interval_heartbeat' || reason === 'interval_watchdog';
    if (
      isPeriodicTick &&
      !idleDirtyGate.shouldRunScan({
        phraseArmed: phraseGate.isArmed(now),
        hasPendingStuckDraft: Boolean(stuckConsentGuard.getPending()),
        force: false,
      })
    ) {
      return;
    }
    if (!isPeriodicTick) {
      idleDirtyGate.shouldRunScan({ force: true });
    }

    pruneMaps(now);
    maybeRecoverStuckConsentDraft(reason, now);

    // Prune disconnected shadowRoots before scanning
    const liveShadowRoots = [];
    for (const sr of trackedShadowRoots) {
      if (sr && sr.host && sr.host.isConnected === false) {
        trackedShadowRoots.delete(sr);
      } else if (sr) {
        liveShadowRoots.push(sr);
      }
    }

    // Deep Shadow DOM traversal: collects buttons across all open shadowRoots AND detects PHRASE_RE text nodes
    const { buttons: rawButtons, phraseHits } = collectDeepInteractiveElements(
      doc.body || doc.documentElement,
      { onShadowRoot: observeShadowRootIfNeeded, extraShadowRoots: liveShadowRoots }
    );

    for (const hit of phraseHits) {
      if (!closestAcrossShadow(hit.node, COMPOSER_SURFACE_SELECTOR)) {
        phraseGate.observeText(hit.phrase, now);
      }
    }

    const actionableButtons = rawButtons.filter((b) => isElementActionable(b));
    const candidatesByContainer = new Map();

    // Path 1 (PRIMARY — 100% Language-Independent Structural Control Locator):
    // Detects `lm_task_permissions` 2/3-button cards & Material action-button groups by DOM control structure.
    const structuralCards = findStructuralConsentCards(
      doc.body || doc.documentElement,
      actionableButtons,
      {
        preferAlwaysAllow: state.preferAlwaysAllow,
        extraShadowRoots: liveShadowRoots,
      }
    );
    for (const sc of structuralCards) {
      if (!sc || !sc.btn || clickedButtons.has(sc.btn)) continue;
      const scLabel = getButtonLabel(sc.btn) || sc.selectedSlot;
      const isPermLinkAnchor =
        sc.structuralAnchor === 'lm_task_permissions' ||
        sc.structuralAnchor === 'lm_task_permissions_link';
      const scRank = isPermLinkAnchor || rankConfirmButton(scLabel, state.preferAlwaysAllow) > 0 ? 100 : 0;
      candidatesByContainer.set(sc.container, {
        btn: sc.btn,
        label: scLabel,
        rank: scRank,
        container: sc.container,
        cardText: sc.cardText,
        hasRejectSibling: Boolean(sc.hasRejectSibling),
        hasEditableControl: Boolean(sc.hasEditableControl),
        structuralVerified: true,
        structuralAnchor: sc.structuralAnchor,
        selectedSlot: sc.selectedSlot,
        actionButtonCount: sc.actionButtonCount,
      });
    }

    // Path 2 (FALLBACK — Bilingual text-based matcher for non-Material/custom consent modals):
    for (const btn of actionableButtons) {
      if (clickedButtons.has(btn)) continue;
      if (isDisclosureOrIconButton(btn)) continue;
      const label = getButtonLabel(btn);
      const rank = rankConfirmButton(label, state.preferAlwaysAllow);
      if (rank <= 0) continue;

      if (closestAcrossShadow(btn, COMPOSER_SURFACE_SELECTOR)) continue;

      const found = findConsentContainerDeep(btn, actionableButtons);
      if (!found) continue;

      const existing = candidatesByContainer.get(found.container);
      if (!existing || rank > existing.rank) {
        candidatesByContainer.set(found.container, {
          btn,
          label,
          rank,
          container: found.container,
          cardText: found.cardText,
          hasRejectSibling: found.hasRejectSibling,
          hasEditableControl: Boolean(found.hasEditableControl),
          structuralVerified: false,
          structuralAnchor: null,
          selectedSlot: null,
          actionButtonCount: 0,
        });
      }
    }

    const phraseSnap = phraseGate.getSnapshot(now);

    let pendingStabilityCandidates = 0;

    for (const cand of candidatesByContainer.values()) {
      const cardText = cand.cardText;
      if (PHRASE_RE.test(cardText)) {
        phraseGate.observeText(cardText, now);
      }
      const latestPhraseSnap = phraseGate.getSnapshot(now);

      const cardSig = `${cand.structuralVerified ? cand.selectedSlot : cand.label}::${cardText.slice(0, 320)}`;
      if ((signatureCooldownMap.get(cardSig) || 0) > now) continue;

      const verdict = evaluateConsentCardScope(
        {
          container: cand.container,
          cardText,
          buttonLabel: cand.label,
          hasRejectSibling: cand.hasRejectSibling,
          hasEditableControl: Boolean(cand.hasEditableControl) || containerHasEditableControl(cand.container),
          structuralVerified: cand.structuralVerified,
          structuralAnchor: cand.structuralAnchor,
          selectedSlot: cand.selectedSlot,
          actionButtonCount: cand.actionButtonCount,
          phraseArmed: latestPhraseSnap.armed || phraseSnap.armed,
          lastMatchedPhrase: latestPhraseSnap.lastPhrase || phraseSnap.lastPhrase,
          isInsideExtensionDom: Boolean(closestAcrossShadow(cand.btn, EDGE_EXTENSION_SELECTOR)),
          isInsideComposerOrHistory: false,
        },
        {
          allowAllNonBlocked: state.allowAllNonBlocked,
          extraAllowedApps: state.extraAllowedApps,
          extraAllowedTools: state.extraAllowedTools,
        }
      );

      if (!verdict.allow) {
        if ((skippedLogDedupMap.get(cardSig) || 0) <= now) {
          skippedLogDedupMap.set(cardSig, now + 10000);
          if (verdict.reason === 'BLOCKED_BY_DENYLIST') {
            state.blockedCount += 1;
            state.lastActionSummary = `vetoed:${verdict.blockedBy}`;
            updateBadge();
          }
          pushAudit(verdict.reason, {
            buttonLabel: cand.label,
            blockedBy: verdict.blockedBy,
            phraseArmed: latestPhraseSnap.armed,
            preview: cardText.slice(0, 160),
          });
        }
        continue;
      }

      // Mark native Streamable MCP mounted for Edge Supervisor Extension v0.5 P1 dual-track coexistence
      pageWin.__mcpNativeStreamableMounted = true;
      win.__mcpNativeStreamableMounted = true;

      // 2-Tick Stability Gate: ensure button & card signature persisted across 2 scans (prevents mid-render misclick)
      const prev = stabilityMap.get(cand.btn);
      if (!prev || prev.sig !== cardSig) {
        stabilityMap.set(cand.btn, {
          label: cand.label,
          sig: cardSig,
          seenTicks: 1,
          firstSeenAt: now,
        });
        pendingStabilityCandidates += 1;
        scheduleFastRecheck();
        continue;
      }

      prev.seenTicks += 1;
      if (prev.seenTicks < 2) {
        pendingStabilityCandidates += 1;
        continue;
      }

      // Passed all security gates + Phrase state machine + 2-tick DOM stability gate: execute single debounced click
      clickedButtons.add(cand.btn);
      signatureCooldownMap.set(cardSig, now + SIGNATURE_COOLDOWN_MS);
      try {
        cand.btn.setAttribute('data-harness-mcp-v6-clicked', '1');
      } catch {
        // ignore
      }

      try {
        bgController.flushBackgroundRaf();
        cand.btn.click();
        stuckConsentGuard.recordAutoClick({
          buttonLabel: cand.label,
          matchedApp: verdict.matchedApp,
          matchedTool: verdict.matchedTool,
          now,
        });
        // Pump Angular/Wiz post-click rAF callbacks so Phase-2 auto-submit completes even in hidden/occluded tabs,
        // and verify after STUCK_DRAFT_MIN_DELAY_MS whether the clicked label was left unsent in `.ql-editor`.
        win.setTimeout(() => {
          bgController.flushBackgroundRaf();
        }, 35);
        win.setTimeout(() => {
          bgController.flushBackgroundRaf();
        }, 160);
        win.setTimeout(() => {
          bgController.flushBackgroundRaf();
          if (!state.paused) {
            maybeRecoverStuckConsentDraft('post_click_verify', Date.now());
          }
        }, STUCK_DRAFT_MIN_DELAY_MS + 120);
        state.approvedCount += 1;
        state.lastActionSummary = `${verdict.matchedTool || verdict.matchedApp} (${cand.label})`;
        pushAudit('AUTO_ALLOWED', {
          reason,
          buttonLabel: cand.label,
          matchedApp: verdict.matchedApp,
          matchedTool: verdict.matchedTool,
          matchedPhrase: verdict.matchedPhrase,
          phraseArmed: verdict.phraseArmed,
          realTabHidden: bgController.readRealHidden(),
          preview: cardText.slice(0, 160),
        });
        updateBadge();
      } catch (err) {
        pushAudit('CLICK_ERROR', {
          error: String((err && err.message) || err),
          buttonLabel: cand.label,
        });
      }
    }
    let transientDisabledConsentBtns = 0;
    if (candidatesByContainer.size === 0 && rawButtons.length > actionableButtons.length) {
      for (const b of rawButtons) {
        if (!b || clickedButtons.has(b) || isElementActionable(b)) continue;
        if (closestAcrossShadow(b, EDGE_EXTENSION_SELECTOR)) continue;
        if (closestAcrossShadow(b, COMPOSER_SURFACE_SELECTOR)) continue;
        if (!closestAcrossShadow(b, RESPONSE_OR_MODAL_CONTAINER_SELECTOR)) continue;
        const lbl = getButtonLabel(b);
        if (
          ALLOW_ONCE_LABEL_RE.test(lbl) ||
          ALLOW_GENERIC_LABEL_RE.test(lbl) ||
          ALLOW_ALWAYS_LABEL_RE.test(lbl)
        ) {
          transientDisabledConsentBtns += 1;
        }
      }
    }
    idleDirtyGate.setTransientDisabledCount(transientDisabledConsentBtns);
    idleDirtyGate.setPendingStabilityCount(pendingStabilityCandidates);
  }

  // CSP-Resilient Unthrottled Ticker:
  // `gemini.google.com` strict CSP (`worker-src`) may kill `blob:` Workers asynchronously (firing `onerror` without throwing).
  // We ALWAYS run a real `setInterval` heartbeat + real `setTimeout` fast-recheck so 2-tick stability NEVER deadlocks!
  let workerTicker = null;
  let workerAlive = false;
  let lastWorkerTickAt = 0;
  let fastRecheckPending = false;

  function scheduleFastRecheck() {
    idleDirtyGate.markDirty();
    if (fastRecheckPending) return;
    fastRecheckPending = true;
    const runFast = (source) => {
      if (!fastRecheckPending) return;
      fastRecheckPending = false;
      bgController.flushBackgroundRaf();
      scanOnce(source);
    };
    if (workerTicker && workerAlive) {
      try {
        workerTicker.postMessage({ cmd: 'oneshot', delayMs: 150 });
      } catch {
        // safety timer below still guarantees execution
      }
    }
    // Always arm real setTimeout safety net so dead/CSP-blocked Worker can NEVER stall 2-tick stability
    win.setTimeout(() => runFast('fast_recheck'), 160);
  }

  function startUnthrottledEngine() {
    // Always-live main-thread interval heartbeat (deduped when healthy Worker is actively ticking)
    win.setInterval(() => {
      const now = Date.now();
      if (workerAlive && now - lastWorkerTickAt < SCAN_INTERVAL_MS * 1.5) return;
      bgController.flushBackgroundRaf();
      scanOnce(workerAlive ? 'interval_watchdog' : 'interval_heartbeat');
    }, SCAN_INTERVAL_MS);

    try {
      const workerCode = [
        'let scanIv = null;',
        'let rafIv = null;',
        'self.onmessage = (e) => {',
        '  const d = e.data || {};',
        '  if (d.cmd === "start") {',
        '    if (scanIv) clearInterval(scanIv);',
        '    if (rafIv) clearInterval(rafIv);',
        '    self.postMessage({ type: "ready" });',
        '    scanIv = setInterval(() => self.postMessage({ type: "tick" }), d.intervalMs || 420);',
        '    rafIv = setInterval(() => self.postMessage({ type: "raf" }), d.rafMs || 50);',
        '  } else if (d.cmd === "oneshot") {',
        '    setTimeout(() => self.postMessage({ type: "oneshot" }), d.delayMs || 150);',
        '  } else if (d.cmd === "stop") {',
        '    if (scanIv) { clearInterval(scanIv); scanIv = null; }',
        '    if (rafIv) { clearInterval(rafIv); rafIv = null; }',
        '  }',
        '};',
      ].join('\n');
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      workerTicker = new Worker(blobUrl);
      workerTicker.onerror = () => {
        workerAlive = false;
        try {
          if (workerTicker) workerTicker.terminate();
        } catch {
          // ignore
        }
        workerTicker = null;
      };
      workerTicker.onmessage = (e) => {
        const msgType = e && e.data && e.data.type;
        workerAlive = true;
        if (msgType === 'ready') return;
        if (msgType === 'raf') {
          if (!state.paused && state.bgVisibilitySpoof && bgController.readRealHidden()) {
            bgController.flushBackgroundRaf();
          }
          return;
        }
        lastWorkerTickAt = Date.now();
        if (msgType === 'oneshot') {
          if (!fastRecheckPending) return;
          fastRecheckPending = false;
          bgController.flushBackgroundRaf();
          scanOnce('worker_oneshot');
        } else {
          bgController.flushBackgroundRaf();
          scanOnce('worker_tick');
        }
      };
      workerTicker.postMessage({
        cmd: 'start',
        intervalMs: SCAN_INTERVAL_MS,
        rafMs: BG_RAF_TICK_MS,
      });
    } catch {
      workerAlive = false;
      workerTicker = null;
    }

    const attachRootObserver = () => {
      if (!doc.documentElement) return;
      try {
        const observer = new MutationObserver(scheduleMutationScan);
        observer.observe(doc.documentElement, MUTATION_OBSERVER_INIT);
      } catch {
        // ignore
      }
      ensureBadge();
      scanOnce('dom_ready');
    };

    if (doc.readyState === 'loading') {
      doc.addEventListener('DOMContentLoaded', attachRootObserver, { once: true });
    } else {
      attachRootObserver();
    }
  }

  // Hotkey: Alt+Shift+A toggles Pause / Resume (propagates to all tabs via GM_setValue + GM_addValueChangeListener)
  win.addEventListener(
    'keydown',
    (ev) => {
      if (ev.altKey && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && String(ev.code || '') === 'KeyA') {
        ev.preventDefault();
        ev.stopPropagation();
        togglePaused('Alt+Shift+A');
      }
    },
    true
  );

  // Register Tampermonkey / Violentmonkey menu commands
  if (typeof GM_registerMenuCommand === 'function') {
    try {
      GM_registerMenuCommand('Toggle Pause / Resume across tabs (Alt+Shift+A)', () => togglePaused('menu'));
      GM_registerMenuCommand('Toggle Background Tab Visibility/rAF KeepAlive', () => {
        state.bgVisibilitySpoof = !state.bgVisibilitySpoof;
        gmWrite(STORAGE_KEY_BG_SPOOF, state.bgVisibilitySpoof);
        syncWebLockKeepAlive();
        state.lastActionSummary = state.bgVisibilitySpoof ? 'bg_keepalive:on' : 'bg_keepalive:off';
        pushAudit('BG_KEEPALIVE_TOGGLED', { bgVisibilitySpoof: state.bgVisibilitySpoof });
        updateBadge();
      });
      GM_registerMenuCommand('Toggle Prefer "Allow once" vs "Always allow"', () => {
        state.preferAlwaysAllow = !state.preferAlwaysAllow;
        gmWrite(STORAGE_KEY_PREFER_ALWAYS, state.preferAlwaysAllow);
        state.lastActionSummary = state.preferAlwaysAllow ? 'mode:always_allow' : 'mode:allow_once';
        pushAudit('MODE_CHANGED', { preferAlwaysAllow: state.preferAlwaysAllow });
        updateBadge();
      });
      GM_registerMenuCommand('Toggle Scope: All Safe MCP Apps vs Harness-Only', () => {
        state.allowAllNonBlocked = !state.allowAllNonBlocked;
        gmWrite(STORAGE_KEY_ALLOW_ALL_NON_BLOCKED, state.allowAllNonBlocked);
        state.lastActionSummary = state.allowAllNonBlocked ? 'scope:all_safe' : 'scope:harness_only';
        pushAudit('SCOPE_MODE_CHANGED', { allowAllNonBlocked: state.allowAllNonBlocked });
        updateBadge();
        scheduleFastRecheck();
      });
      GM_registerMenuCommand('Dump Audit Ring Buffer to DevTools Console', () => {
        // eslint-disable-next-line no-console
        console.table(auditRing);
      });
    } catch {
      // ignore
    }
  }

  pageWin.__mcpNativeAutoAllowV6 = true;
  win.__mcpNativeAutoAllowV6 = true;

  const publicApi = {
    version: SCRIPT_VERSION,
    PHRASE_RE,
    PHRASE_TTL_MS,
    evaluateConsentCardScope,
    togglePaused,
    scanOnce,
    getState: () => ({
      ...state,
      realTabHidden: bgController.readRealHidden(),
      phraseGate: phraseGate.getSnapshot(),
      crossTabListeners: crossTabSync.listenerCount,
    }),
    getAuditLog: () => auditRing.slice(),
    setExtraAllowlist: ({ apps = '', tools = '' } = {}) => {
      state.extraAllowedApps = String(apps || '');
      state.extraAllowedTools = String(tools || '');
      gmWrite(STORAGE_KEY_EXTRA_APPS, state.extraAllowedApps);
      gmWrite(STORAGE_KEY_EXTRA_TOOLS, state.extraAllowedTools);
      pushAudit('ALLOWLIST_UPDATED', {
        extraAllowedApps: state.extraAllowedApps,
        extraAllowedTools: state.extraAllowedTools,
      });
    },
  };

  pageWin.__geminiMcpAutoAllowV6 = publicApi;
  win.__geminiMcpAutoAllowV6 = publicApi;

  startUnthrottledEngine();
  return publicApi;
});
