/* Gemigravity Wave 2 (Issue #24) — Self-contained Gemini Silent DOM Adapter
 * Zero UI injection, zero <system> prompt, zero :3006 SSE coupling.
 * Strictly enforces composer_has_user_draft protection before writing to composer.
 */
(() => {
  if (typeof window < "u" && window) {
    window.__mcpSilentBridgeOnly = true;
  }

  const EDITOR_SELECTOR =
    'rich-textarea .ql-editor[contenteditable="true"], rich-textarea [contenteditable="true"], div.ql-editor[contenteditable="true"], div[role="textbox"][contenteditable="true"], textarea';
  const SEND_BTN_SELECTOR =
    'button.send-button, .send-button-container button, button[aria-label*="Send" i], button[aria-label*="发送"], button[aria-label*="提交"], button[data-test-id*="send" i]';
  const STOP_BTN_SELECTOR =
    'button.stop-button, button.stop-generating, button[aria-label*="Stop" i], button[aria-label*="停止" i], button[aria-label*="Cancel generating" i], button[aria-label*="取消生成" i], [data-test-id*="stop"]';
  const STOP_LABEL_RE =
    /\bstop(?:\s+(?:generating|response|answer|research))?\b|\bcancel\s+(?:generating|response|answer|research)\b|停止(?:生成|回答|研究)?|取消生成/i;

  const isVisible = (el) => {
    if (!el || !el.isConnected || el.hidden || (el.closest && el.closest("[hidden]"))) return false;
    try {
      if (typeof window < "u" && typeof window.getComputedStyle === "function") {
        const st = window.getComputedStyle(el);
        if (st && (st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse" || st.opacity === "0")) {
          return false;
        }
      }
    } catch {}
    return true;
  };

  const isActionableBtn = (btn) =>
    !!(btn && isVisible(btn) && !btn.disabled && btn.getAttribute("aria-disabled") !== "true" && !(btn.classList && btn.classList.contains("mat-mdc-button-disabled")));

  const resolveEditor = () => {
    try {
      const list = document.querySelectorAll(EDITOR_SELECTOR);
      for (const el of list) {
        if (isVisible(el)) return el;
      }
      return list[0] || null;
    } catch {
      return null;
    }
  };

  const readEditorRawDraft = (el) => {
    if (!el) return "";
    const raw = String("value" in el ? el.value : (el.innerText !== void 0 ? el.innerText : (el.textContent || ""))).replace(/\u200B/g, "");
    return raw.trim().length === 0 ? "" : raw;
  };

  const GeminiSilentDomAdapter = {
    name: "GeminiSilentDomAdapter",
    silentBridgeOnly: true,
    _lastAttachDiagnostics: null,
    _pendingAttachState: null,

    resolveComposerContext() {
      const input = resolveEditor();
      const root = (input && input.closest && (input.closest("input-area-v2, .input-area-container, rich-textarea") || input.parentElement)) || document;
      return { input, root };
    },

    findVisibleStopControl(scope) {
      try {
        const root = scope && typeof scope.querySelectorAll === "function" ? scope : document;
        for (const b of root.querySelectorAll(STOP_BTN_SELECTOR)) {
          if (!isVisible(b)) continue;
          const lbl = ((b.getAttribute("aria-label") || "") + " " + (b.textContent || "")).trim();
          if (STOP_LABEL_RE.test(lbl) || (b.classList && (b.classList.contains("stop-button") || b.classList.contains("stop-generating")))) {
            return b;
          }
        }
      } catch {}
      return null;
    },

    captureComposerSnapshot() {
      const el = resolveEditor();
      return { draft: readEditorRawDraft(el), hasEditor: !!el };
    },

    _syncQuillAndHostEvents(el, str) {
      if (!el) return;
      const s = String(str || "");
      const isMultiline = /[\r\n]/.test(s);
      try {
        if (el.classList && typeof el.classList.remove === "function" && s.trim().length > 0) {
          el.classList.remove("ql-blank");
        }
      } catch {}
      try {
        if (typeof el.dispatchEvent === "function") {
          if (typeof InputEvent < "u" && !isMultiline) {
            el.dispatchEvent(
              new InputEvent("beforeinput", {
                bubbles: true,
                cancelable: true,
                composed: true,
                inputType: "insertText",
                data: s,
              })
            );
            el.dispatchEvent(
              new InputEvent("input", {
                bubbles: true,
                composed: true,
                inputType: "insertText",
                data: s,
              })
            );
          } else if (typeof InputEvent < "u") {
            el.dispatchEvent(
              new InputEvent("input", {
                bubbles: true,
                composed: true,
                inputType: "insertFromPaste",
                data: null,
              })
            );
          } else {
            el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
          }
          el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
          if (typeof KeyboardEvent < "u") {
            el.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true, composed: true }));
          }
        }
      } catch {}
      try {
        const host = el.closest && el.closest("rich-textarea, .input-area-container, input-area-v2");
        if (host && host !== el && typeof host.dispatchEvent === "function") {
          host.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
          host.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        }
      } catch {}
    },

    async insertText(text, opts) {
      if (opts && opts.source === "instructions") return false;
      const str = String(text ?? "").replace(/\r\n?/g, "\n");
      if (!str.trim()) return false;
      const el = resolveEditor();
      if (!el) {
        this._lastInsertDiagnostics = { ok: false, reason: "editor_not_found" };
        return false;
      }
      const currentDraft = readEditorRawDraft(el);
      if (currentDraft.trim().length > 0 && !(opts && opts.forceOverwriteDraft === true)) {
        this._lastInsertDiagnostics = { ok: false, reason: "draft_not_empty", draftLen: currentDraft.trim().length };
        return false;
      }
      const wasBusyBefore = !!this.findVisibleStopControl(document);
      const hasNewline = str.includes("\n");
      const lines = str.split("\n");
      let lastPara = null;
      try { if (typeof el.focus === "function") el.focus(); } catch {}
      if ("value" in el) {
        el.value = str;
      } else {
        // Place DOM Selection/Range inside .ql-editor so single-line execCommand or Quill Delta sync starts cleanly
        try {
          if (
            !hasNewline &&
            typeof window < "u" &&
            typeof window.getSelection === "function" &&
            typeof document.createRange === "function"
          ) {
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(el);
            range.deleteContents();
            if (sel && typeof sel.removeAllRanges === "function" && typeof sel.addRange === "function") {
              sel.removeAllRanges();
              sel.addRange(range);
            }
          }
        } catch {}
        let applied = false;
        // CRITICAL: Never pass multiline strings containing '\n' to document.execCommand('insertText'),
        // because Chromium Blink converts '\n' into InsertParagraphSeparator (inputType: 'insertParagraph'),
        // which Gemini Web's Quill/rich-textarea intercepts as unmodified Enter -> immediate Send of line 1 only!
        if (!hasNewline) {
          try {
            if (typeof document.execCommand === "function") {
              applied = document.execCommand("insertText", false, str) === true && readEditorRawDraft(el).trim().length > 0;
            }
          } catch {}
        }
        if (!applied) {
          if ("_text" in el) {
            el._text = str;
            try { if ("innerText" in el) el.innerText = str; } catch {}
            applied = true;
          } else if (
            ((el.classList && typeof el.classList.contains === "function" && el.classList.contains("ql-editor")) || hasNewline) &&
            typeof document.createElement === "function" &&
            typeof el.appendChild === "function"
          ) {
            try {
              if (typeof el.removeChild === "function") {
                while (el.firstChild) {
                  el.removeChild(el.firstChild);
                }
              } else {
                el.textContent = "";
              }
              for (const line of lines) {
                const p = document.createElement("p");
                if (line.length > 0) {
                  p.textContent = line;
                } else {
                  p.appendChild(document.createElement("br"));
                }
                el.appendChild(p);
                lastPara = p;
              }
              applied = readEditorRawDraft(el).trim().length > 0;
            } catch {}
          }
          if (!applied && !("_text" in el)) {
            el.textContent = str;
            try { if ("innerText" in el) el.innerText = str; } catch {}
          }
        }
      }
      if (lastPara && typeof lastPara.dispatchEvent === "function") {
        try {
          lastPara.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
          lastPara.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        } catch {}
      }
      this._syncQuillAndHostEvents(el, str);
      const afterDraft = readEditorRawDraft(el).replace(/\r\n?/g, "\n");
      const prematureSubmit = !wasBusyBefore && !!this.findVisibleStopControl(document);
      let lastNonEmptyLine = "";
      for (let i = lines.length - 1; i >= 0; i--) {
        const t = lines[i].trim();
        if (t) { lastNonEmptyLine = t; break; }
      }
      const tailAnchor = lastNonEmptyLine.slice(-Math.min(80, lastNonEmptyLine.length));
      const tailVerified = !tailAnchor || afterDraft.includes(tailAnchor);
      this._lastInsertDiagnostics = {
        ok: !prematureSubmit && tailVerified && afterDraft.trim().length > 0,
        expectedLen: str.length,
        actualLen: afterDraft.length,
        expectedLines: lines.length,
        prematureSubmit,
        tailVerified,
      };
      if (prematureSubmit || !tailVerified || afterDraft.trim().length === 0) {
        return false;
      }
      return true;
    },

    _findActionableSendButton() {
      try {
        for (const btn of document.querySelectorAll(SEND_BTN_SELECTOR)) {
          if (!isActionableBtn(btn)) continue;
          const lbl = ((btn.getAttribute("aria-label") || "") + " " + (btn.textContent || "")).trim();
          if (
            STOP_LABEL_RE.test(lbl) ||
            (btn.classList && (btn.classList.contains("stop-button") || btn.classList.contains("stop-generating")))
          ) {
            continue;
          }
          return btn;
        }
      } catch {}
      return null;
    },

    async submitForm() {
      if (this.findVisibleStopControl(document)) return false;
      const pendingAttach = this._pendingAttachState;
      this._pendingAttachState = null;
      if (pendingAttach && Date.now() - Number(pendingAttach.injectedAt || 0) < 30000) {
        const waitDeadline = Date.now() + 15000;
        for (let poll = 0; poll < 75 && Date.now() < waitDeadline; poll++) {
          if (this.findVisibleStopControl(document)) return true;
          if (this._findActionableSendButton()) break;
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      let btn = this._findActionableSendButton();
      if (btn) {
        btn.click();
        return true;
      }
      const el = resolveEditor();
      const draft = readEditorRawDraft(el);
      if (!el || !draft.trim()) return false;

      // Background tab recovery: re-pump Quill/Angular input events and wait briefly for Send button aria-disabled unlock
      this._syncQuillAndHostEvents(el, draft);
      for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise((r) => setTimeout(r, 50));
        if (this.findVisibleStopControl(document)) return true;
        btn = this._findActionableSendButton();
        if (btn) {
          btn.click();
          return true;
        }
      }

      // Final Enter-key fallback on .ql-editor when Angular keeps send button locked in background tab:
      // NEVER treat preventDefault() alone as proof of send; require draft clearance or visible Stop button.
      try {
        if (typeof el.focus === "function") el.focus();
        if (typeof KeyboardEvent < "u" && typeof el.dispatchEvent === "function") {
          for (const evType of ["keydown", "keypress", "keyup"]) {
            const kev = new KeyboardEvent(evType, {
              key: "Enter",
              code: "Enter",
              keyCode: 13,
              which: 13,
              shiftKey: false,
              ctrlKey: false,
              bubbles: true,
              cancelable: true,
              composed: true,
            });
            el.dispatchEvent(kev);
          }
          await new Promise((r) => setTimeout(r, 150));
          const curEl = resolveEditor() || el;
          if (readEditorRawDraft(curEl).trim().length === 0 || !!this.findVisibleStopControl(document)) {
            return true;
          }
        }
      } catch {}
      return false;
    },

    async attachMediaFiles(files) {
      const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
      if (list.length === 0) return false;
      const el = resolveEditor();
      try {
        if (typeof DataTransfer < "u") {
          const dt = new DataTransfer();
          for (const f of list) { if (dt.items && typeof dt.items.add === "function") dt.items.add(f); }
          const fileInput = document.querySelector('input[type="file"]');
          if (fileInput) {
            fileInput.files = dt.files;
            if (typeof fileInput.dispatchEvent === "function") fileInput.dispatchEvent(new Event("change", { bubbles: true }));
            this._pendingAttachState = { count: list.length, injectedAt: Date.now() };
            this._lastAttachDiagnostics = { strategy: "file_input", count: list.length };
            return true;
          }
          if (el && typeof el.dispatchEvent === "function" && typeof ClipboardEvent < "u") {
            el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
            this._pendingAttachState = { count: list.length, injectedAt: Date.now() };
            this._lastAttachDiagnostics = { strategy: "clipboard_paste", count: list.length };
            return true;
          }
        }
      } catch (err) {
        this._lastAttachDiagnostics = { strategy: "error", error: String(err && err.message ? err.message : err) };
      }
      return false;
    },
  };

  if (typeof window < "u" && window) {
    window.__mcpSilentAdapter = GeminiSilentDomAdapter;
  }
  if (typeof globalThis < "u" && globalThis) {
    globalThis.__mcpSilentAdapter = GeminiSilentDomAdapter;
  }
})();
