/* MCP SuperAssistant G — MAIN-world read-only NetworkStreamTap + Token Usage Tap (AI Studio Build & Gemini Web) */
(() => {
  if (window.__mcpTokenTapInstalled) return;
  window.__mcpTokenTapInstalled = true;

  // Set window.__mcpNetTapMode = "token_only" to instantly roll back to Patch-9 token-only behavior.
  const isNetTapEnabled = () => String(window.__mcpNetTapMode || 'full').toLowerCase() !== 'token_only';

  const HISTORY_RE = /alkalimakersuite.*LoadCodeAssistantInteractionHistory/i;
  // Track ONLY generation/creation RPCs for stream lifecycle (exclude generic UI batchexecute & history reads)
  const STREAM_RE = /(?:alkalimakersuite.*(?:StreamRunAgentTask|CodeAssistantOffline|CreateApplet|GenerateContent)|(?:BardFrontendService\/|BardChatUi\/[^\s?]*\/)StreamGenerate)/i;
  const RPC_RE = /(?:alkalimakersuite.*(?:LoadCodeAssistantInteractionHistory|StreamRunAgentTask|CodeAssistantOffline|CreateApplet|GenerateContent)|(?:BardFrontendService\/|BardChatUi\/[^\s?]*\/)StreamGenerate)/i;
  // Verified live against MakerSuiteService/LoadCodeAssistantInteractionHistory:
  //   Turn 1: "models/gemini-4-hydrogen",null,["16141","133"]           -> uncached=16141, out=133, cached=0   (total=16141)
  //   Turn 2: "models/gemini-4-hydrogen",null,["13871","23","2597"]     -> uncached=13871, out=23,  cached=2597 (total=16468)
  //   Turn 47:"models/gemini-4-hydrogen",null,["21617","5459","129411"] -> uncached=21617, out=5459,cached=129411(total=151028)
  const PROTO_USAGE_RE = /"(models\/[a-z0-9._-]+)"\s*,\s*(?:null|"[^"]*"|\d+)\s*,\s*\[\s*"?(\d{2,9})"?(?:\s*,\s*"?(\d{1,9})"?(?:\s*,\s*"?(\d{1,9})"?)?)?\s*\]/gi;
  const JSON_PROMPT_RE = /"promptTokenCount"\s*:\s*"?(\d{2,9})"?/gi;
  const JSON_CAND_RE = /"candidatesTokenCount"\s*:\s*"?(\d{1,9})"?/gi;
  const JSON_CACHED_RE = /"cachedContentTokenCount"\s*:\s*"?(\d{1,9})"?/gi;
  const JSON_THOUGHTS_RE = /"thoughtsTokenCount"\s*:\s*"?(\d{1,9})"?/gi;
  const JSON_TOOL_RE = /"toolUsePromptTokenCount"\s*:\s*"?(\d{1,9})"?/gi;
  const JSON_THOUGHT_PART_RE = /"text"\s*:\s*"((?:\\.|[^"\\]){1,12000})"[^\{\}]{0,120}"thought"\s*:\s*true/gi;
  const JSON_THOUGHT_PART_REV_RE = /"thought"\s*:\s*true[^\{\}]{0,120}"text"\s*:\s*"((?:\\.|[^"\\]){1,12000})"/gi;
  const JSON_ANY_TEXT_PART_RE = /"text"\s*:\s*"((?:\\.|[^"\\]){1,24000})"/gi;
  const PROTO_THOUGHT_PART_RE = /\[\s*(?:null|\d+)\s*,\s*"((?:\\.|[^"\\]){1,12000})"(?:\s*,\s*(?:null|"[^"]*"|\d+|\[[^\]]*\]|\{[^\}]*\}|true|false)){9,11}\s*,\s*true\s*[,\]]/gi;
  const PROTO_REPLY_PART_RE = /\[\s*(?:null|\d+)\s*,\s*"((?:\\.|[^"\\]){1,24000})"(?:\s*,\s*(?:null|"[^"]*"|\d+|\[[^\]]*\]|\{[^\}]*\}|true|false)){9,11}\s*,\s*(?:false|null)\s*[,\]]/gi;
  const JSON_THOUGHT_KEY_PRE_RE = /"thought"\s*:\s*true/i;
  const JSON_TEXT_KEY_PRE_RE = /"text"\s*:\s*"/i;
  const PROTO_HEAD_PRE_RE = /\[\s*(?:null|\d+)\s*,\s*"/;
  const PROTO_THOUGHT_TAIL_PRE_RE = /,\s*true\s*[,\]]/i;
  const PROTO_REPLY_TAIL_PRE_RE = /,\s*(?:false|null)\s*[,\]]/i;

  let lastHistoryReq = null;
  let lastRefreshAt = 0;
  let latestAuthHeaders = {};
  let latestStreamModel = '';
  let localNetSeq = 0;
  let nextStreamId = 0;
  // Map<streamId, { rpcMethod, startedAt, finalize }> so we can prune stale streams & finalize stuck XHRs (R2-H11)
  const inflightStreams = new Map();
  const MODEL_NAME_RE = /"(models\/gemini-[a-z0-9._-]+)"/gi;

  const estimateThoughtReplyChars = (text) => {
    if (!text || text.length < 16) return { thoughtChars: 0, replyChars: 0 };
    const scan = text.length > 600000 ? text.slice(-600000) : text;
    // W4-2 + P1-4: Zero-backtracking O(N) anchor pre-filter supporting multi-line whitespace & case variants,
    // while skipping heavy 9..11-slot PROTO_REPLY_PART_RE on string-less `,null` control frames.
    if (scan.indexOf('"') === -1) return { thoughtChars: 0, replyChars: 0 };
    const hasTextKey = JSON_TEXT_KEY_PRE_RE.test(scan);
    const hasThoughtKey = hasTextKey && JSON_THOUGHT_KEY_PRE_RE.test(scan);
    const hasProtoHead = PROTO_HEAD_PRE_RE.test(scan);
    const hasProtoTrue = hasProtoHead && PROTO_THOUGHT_TAIL_PRE_RE.test(scan);
    const hasProtoReply = hasProtoHead && PROTO_REPLY_TAIL_PRE_RE.test(scan);
    if (!hasThoughtKey && !hasTextKey && !hasProtoTrue && !hasProtoReply) {
      return { thoughtChars: 0, replyChars: 0 };
    }
    let thoughtChars = 0;
    let replyChars = 0;
    try {
      let m;
      const thoughtSeen = new Set();
      const thoughtRegexes = [];
      if (hasThoughtKey && hasTextKey) {
        thoughtRegexes.push(JSON_THOUGHT_PART_RE, JSON_THOUGHT_PART_REV_RE);
      }
      if (hasProtoTrue) {
        thoughtRegexes.push(PROTO_THOUGHT_PART_RE);
      }
      for (const re of thoughtRegexes) {
        re.lastIndex = 0;
        let guard = 0;
        while ((m = re.exec(scan)) !== null && guard < 400) {
          guard += 1;
          const s = m[1] || '';
          const key = s.slice(0, 64) + ':' + s.length;
          if (!thoughtSeen.has(key)) {
            thoughtSeen.add(key);
            thoughtChars += s.length;
          }
        }
      }
      // R2-H3: Measure ONLY structured non-thought text parts — NEVER raw wire scaffolding length!
      const replySeen = new Set();
      const replyRegexes = [];
      if (hasTextKey) replyRegexes.push(JSON_ANY_TEXT_PART_RE);
      if (hasProtoReply) replyRegexes.push(PROTO_REPLY_PART_RE);
      for (const re of replyRegexes) {
        re.lastIndex = 0;
        let guard = 0;
        while ((m = re.exec(scan)) !== null && guard < 600) {
          guard += 1;
          const s = m[1] || '';
          const key = s.slice(0, 64) + ':' + s.length;
          if (!thoughtSeen.has(key) && !replySeen.has(key)) {
            replySeen.add(key);
            replyChars += s.length;
          }
        }
      }
    } catch {}
    return { thoughtChars, replyChars };
  };

  const extractUrlStr = (input) => {
    if (typeof input === 'string') return input;
    if (typeof URL !== 'undefined' && input instanceof URL) return input.href;
    if (input && typeof input.url === 'string') return input.url;
    if (input && typeof input.href === 'string') return input.href;
    return '';
  };

  const extractBodyStr = (body) => {
    if (typeof body === 'string') return body;
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return body.toString();
    return '';
  };

  const extractRpcName = (url) => {
    const m = String(url || '').match(/\/([A-Za-z0-9_]+)(?:\?|$)/);
    return m ? m[1] : 'ai_rpc';
  };

  const detectQuotaHint = (status, bodyText) => {
    const txt = String(bodyText || '');
    const low = txt.toLowerCase();
    if (status === 429 || /quota|rate[_\s-]?limit|resource_exhausted|reached your (?:daily|usage) limit|每日限额|配额已用完/i.test(txt)) {
      let kind = 'short';
      if (/daily|per_day|perday|try again tomorrow|每日限额/i.test(low)) kind = 'daily';
      else if (/per_min|perminute|rpm|tpm/i.test(low)) kind = 'minute';
      else if (/resets?\s+in|reached your usage limit/i.test(low)) kind = 'plan';
      else if (/limit:\s*0\b/i.test(low)) kind = 'zero_limit';
      return { quotaKind: kind, quotaDetail: txt.slice(0, 280) };
    }
    return { quotaKind: '', quotaDetail: '' };
  };

  const hasActivePrimaryStream = (excludeId) => {
    const now = Date.now();
    for (const [id, meta] of inflightStreams.entries()) {
      if (now - Number((meta && meta.startedAt) || 0) > 180000) {
        inflightStreams.delete(id);
        continue;
      }
      if (id !== excludeId) return true;
    }
    return false;
  };

  const publishNetSignal = (sig, fullReplyText = '') => {
    if (!isNetTapEnabled()) return;
    try {
      // Do not clobber active streaming state when an overlapping background RPC (e.g. CodeAssistantOffline)
      // completes (H14c), but NEVER drop StreamRunAgentTask's own completion (R2-H11).
      if (sig.phase === 'completed' && sig.rpcMethod !== 'StreamRunAgentTask' && hasActivePrimaryStream(sig.streamId || 0)) return;
      localNetSeq += 1;
      const payload = {
        source: 'main_tap',
        rpcMethod: sig.rpcMethod || '',
        phase: sig.phase || 'unknown',
        httpStatus: typeof sig.httpStatus === 'number' ? sig.httpStatus : null,
        retryAfterSec: typeof sig.retryAfterSec === 'number' ? sig.retryAfterSec : null,
        quotaKind: sig.quotaKind || '',
        quotaDetail: sig.quotaDetail || '',
        bytesReceived: Math.max(0, Number(sig.bytesReceived || 0)),
        lastChunkAt: Number(sig.lastChunkAt || 0),
        streamCompletedAt: Number(sig.streamCompletedAt || 0),
        fullReplyLen: fullReplyText ? fullReplyText.length : Math.max(0, Number(sig.fullReplyLen || 0)),
        pageSeq: localNetSeq,
        eventSeq: localNetSeq,
        requestSizeBytes: Math.max(0, Number(sig.requestSizeBytes || 0)),
        errorMessage: sig.errorMessage || '',
      };
      if (sig.usage && typeof sig.usage === 'object') payload.usage = sig.usage;
      if (typeof sig.durationMs === 'number' && sig.durationMs >= 0) payload.durationMs = Math.round(sig.durationMs);
      if (typeof sig.thoughtChars === 'number' && sig.thoughtChars > 0) payload.thoughtChars = Math.round(sig.thoughtChars);
      if (typeof sig.replyChars === 'number' && sig.replyChars > 0) payload.replyChars = Math.round(sig.replyChars);
      if (typeof sig.streamId === 'number' && sig.streamId > 0) payload.streamId = sig.streamId;
      if (sig.model) payload.model = String(sig.model);
      if (document.documentElement && payload.phase !== 'usage_update') {
        document.documentElement.dataset.mcpNetSignal = JSON.stringify(payload);
      }
      window.dispatchEvent(new CustomEvent('mcp-net-event', { detail: JSON.stringify({ signal: payload, fullReplyText: fullReplyText || '' }) }));
    } catch {}
  };

  const isFreshAuthHeader = (k) => /^(?:authorization|x-goog-|x-browser-|x-client-|x-origin|x-referer)/i.test(String(k || ''));

  const absorbFreshHeaders = (hdrs) => {
    if (!hdrs) return;
    try {
      const entries = (typeof Headers !== 'undefined' && hdrs instanceof Headers)
        ? Array.from(hdrs.entries())
        : (Array.isArray(hdrs) ? hdrs : Object.entries(hdrs));
      for (const [k, v] of entries) {
        if (isFreshAuthHeader(k) && v) latestAuthHeaders[String(k).toLowerCase()] = [String(k), String(v)];
      }
    } catch {}
  };

  const publishStreamModelFromRequest = (reqBody) => {
    if (!reqBody || typeof reqBody !== 'string' || !document.documentElement) return;
    try {
      // Only inspect the leading RPC metadata header (first 2KB), never assistant reply prose.
      const head = reqBody.length > 2048 ? reqBody.slice(0, 2048) : reqBody;
      MODEL_NAME_RE.lastIndex = 0;
      const m = MODEL_NAME_RE.exec(head);
      if (m && m[1]) {
        latestStreamModel = m[1];
        document.documentElement.dataset.mcpStreamModel = JSON.stringify({
          model: m[1],
          appletId: currentAppletId(),
          ts: Date.now(),
        });
      }
    } catch {}
  };

  const markExistingUsageStale = (statusCode) => {
    if (!document.documentElement || !document.documentElement.dataset) return;
    try {
      const raw = document.documentElement.dataset.mcpTokenUsage;
      if (!raw) return;
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        obj.stale = true;
        obj.lastRefreshStatus = statusCode;
        document.documentElement.dataset.mcpTokenUsage = JSON.stringify(obj);
      }
    } catch {}
  };

  window.addEventListener('mcp-token-tap-reset', () => {
    lastHistoryReq = null;
    lastRefreshAt = 0;
    try {
      if (document.documentElement) {
        document.documentElement.removeAttribute('data-mcp-token-usage');
        document.documentElement.removeAttribute('data-mcp-stream-model');
        document.documentElement.removeAttribute('data-mcp-net-signal');
      }
      publishNetSignal({ rpcMethod: 'reset', phase: 'idle', httpStatus: null });
    } catch {}
  });

  const currentAppletId = () => {
    try {
      const m = String(location.pathname || '').match(/\/(?:app\/)?apps\/([^/?#]+)/i);
      return m ? m[1] : '';
    } catch { return ''; }
  };

  const parseUsageFromText = (text, url) => {
    if (!text || text.length < 24) return null;
    // Scan up to 1.5MB from tail so long Build histories (turn 66-102+) never clip token tuples
    const scan = text.length > 1500000 ? text.slice(-1500000) : text;
    let lastProto = null;
    PROTO_USAGE_RE.lastIndex = 0;
    let m;
    while ((m = PROTO_USAGE_RE.exec(scan)) !== null) {
      const uncached = Number(m[2]);
      const outTok = m[3] !== undefined ? Number(m[3]) : null;
      const cached = m[4] !== undefined ? Number(m[4]) : 0;
      const totalPrompt = uncached + (Number.isFinite(cached) ? cached : 0);
      if (Number.isFinite(totalPrompt) && totalPrompt >= 10 && totalPrompt <= 5000000) {
        lastProto = {
          model: m[1],
          promptTokens: totalPrompt,
          uncachedInputTokens: uncached,
          cachedInputTokens: Number.isFinite(cached) ? cached : 0,
          outputTokens: outTok,
        };
      }
    }
    if (lastProto) {
      return {
        ...lastProto,
        appletId: currentAppletId(),
        rpc: extractRpcName(url),
        ts: Date.now(),
      };
    }
    let lastPrompt = null;
    JSON_PROMPT_RE.lastIndex = 0;
    while ((m = JSON_PROMPT_RE.exec(scan)) !== null) {
      const v = Number(m[1]);
      if (Number.isFinite(v) && v >= 10 && v <= 5000000) lastPrompt = v;
    }
    if (lastPrompt !== null) {
      let lastCand = null;
      let lastCached = 0;
      let lastThoughts = 0;
      let lastToolToks = 0;
      JSON_CAND_RE.lastIndex = 0;
      while ((m = JSON_CAND_RE.exec(scan)) !== null) lastCand = Number(m[1]);
      JSON_CACHED_RE.lastIndex = 0;
      while ((m = JSON_CACHED_RE.exec(scan)) !== null) lastCached = Number(m[1]);
      JSON_THOUGHTS_RE.lastIndex = 0;
      while ((m = JSON_THOUGHTS_RE.exec(scan)) !== null) lastThoughts = Number(m[1]);
      JSON_TOOL_RE.lastIndex = 0;
      while ((m = JSON_TOOL_RE.exec(scan)) !== null) lastToolToks = Number(m[1]);
      return {
        model: latestStreamModel || '',
        promptTokens: lastPrompt,
        uncachedInputTokens: Math.max(0, lastPrompt - lastCached),
        cachedInputTokens: lastCached,
        outputTokens: lastCand,
        thoughtsTokens: lastThoughts,
        toolUsePromptTokens: lastToolToks,
        appletId: currentAppletId(),
        rpc: extractRpcName(url),
        ts: Date.now(),
      };
    }
    return null;
  };

  const publishUsage = (usage) => {
    if (!usage || !document.documentElement) return;
    try {
      document.documentElement.dataset.mcpTokenUsage = JSON.stringify(usage);
    } catch {}
  };

  const refreshHistoryReadOnly = () => {
    try {
      if (!lastHistoryReq || !lastHistoryReq.url || !lastHistoryReq.body) return;
      const curApp = currentAppletId();
      if (lastHistoryReq.appletId && curApp && lastHistoryReq.appletId !== curApp) return;
      const now = Date.now();
      if (now - lastRefreshAt < 2500) return;
      lastRefreshAt = now;
      const req = new XMLHttpRequest();
      req.__mcpInternalRefresh = true;
      origOpen.call(req, lastHistoryReq.method || 'POST', lastHistoryReq.url, true);
      if (lastHistoryReq.withCredentials) req.withCredentials = true;
      const merged = {};
      for (const [k, v] of Object.entries(lastHistoryReq.headers || {})) {
        merged[String(k).toLowerCase()] = [k, v];
      }
      for (const [lk, pair] of Object.entries(latestAuthHeaders || {})) {
        merged[lk] = pair;
      }
      for (const [, [k, v]] of Object.entries(merged)) {
        try { origSetHeader.call(req, k, v); } catch {}
      }
      req.addEventListener('load', () => {
        try {
          if (req.status >= 200 && req.status < 300 && typeof req.responseText === 'string') {
            const usage = parseUsageFromText(req.responseText, lastHistoryReq.url);
            if (usage) {
              usage.stale = false;
              publishUsage(usage);
              publishNetSignal({
                rpcMethod: extractRpcName(lastHistoryReq.url),
                phase: 'usage_update',
                httpStatus: req.status || 200,
                lastChunkAt: Date.now() / 1000,
                usage,
                model: usage.model || latestStreamModel || '',
              });
            } else {
              // 200 OK without parseable usage -> mark existing cached RPC count stale so Python falls back cleanly
              markExistingUsageStale(req.status || 200);
            }
          } else {
            markExistingUsageStale(req.status || -1);
          }
        } catch {}
      });
      req.addEventListener('error', () => { markExistingUsageStale(-2); });
      origSend.call(req, lastHistoryReq.body);
    } catch {}
  };

  const origOpen = XMLHttpRequest.prototype.open;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url) {
    try {
      this.__mcpTapMethod = String(method || 'POST');
      this.__mcpTapUrl = String(url || '');
      this.__mcpTapHeaders = {};
    } catch {}
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function(k, v) {
    try {
      if (this.__mcpTapHeaders && k) this.__mcpTapHeaders[String(k)] = String(v);
    } catch {}
    return origSetHeader.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function(body) {
    try {
      if (!this.__mcpInternalRefresh && this.__mcpTapUrl && RPC_RE.test(this.__mcpTapUrl)) {
        const tapUrl = this.__mcpTapUrl;
        const rpcName = extractRpcName(tapUrl);
        const isHistory = HISTORY_RE.test(tapUrl);
        const isStream = STREAM_RE.test(tapUrl);
        const bodyStr = extractBodyStr(body);
        const reqBytes = bodyStr.length;
        absorbFreshHeaders(this.__mcpTapHeaders);
        if (isStream && bodyStr) publishStreamModelFromRequest(bodyStr);
        if (isHistory && bodyStr.length > 0 && bodyStr.length < 4096) {
          lastHistoryReq = {
            method: this.__mcpTapMethod || 'POST',
            url: tapUrl,
            headers: { ...(this.__mcpTapHeaders || {}) },
            body: bodyStr,
            withCredentials: !!this.withCredentials,
            appletId: currentAppletId(),
          };
        }
        let lastProgressEmit = 0;
        let lastProgressAt = 0;
        let lastProgressBytes = 0;
        let quiesceTimer = null;
        const streamStartMs = Date.now();
        const streamId = isStream ? (++nextStreamId) : 0;
        let capturedInResp = false;
        let capturedUsage = null;
        let doneEmitted = false;
        const finalizeXhr = (reason) => {
          try {
            if (doneEmitted) return;
            if (reason === 'xhr_event' && this.readyState !== 4) return;
            doneEmitted = true;
            if (quiesceTimer) { clearTimeout(quiesceTimer); quiesceTimer = null; }
            if (streamId) inflightStreams.delete(streamId);
            let status = Number(this.status || 0);
            if (status === 0 && (reason === 'quiescent' || reason === 'next_stream' || reason === 'dom_quiescent') && lastProgressBytes > 0) {
              status = 200;
            }
            let txt = '';
            try {
              if ((!this.responseType || this.responseType === 'text') && typeof this.responseText === 'string') {
                txt = this.responseText;
              }
            } catch {}
            if (txt) {
              const usage = parseUsageFromText(txt, tapUrl);
              if (usage) {
                capturedInResp = true;
                capturedUsage = usage;
                usage.stale = false;
                publishUsage(usage);
              }
            }
            if (isStream) {
              const endMs = (reason === 'quiescent' || reason === 'next_stream') && lastProgressAt > streamStartMs ? lastProgressAt : Date.now();
              const nowSec = endMs / 1000;
              const durMs = Math.max(0, endMs - streamStartMs);
              const tr = estimateThoughtReplyChars(txt);
              let retryAfter = null;
              try {
                const ra = this.getResponseHeader && this.getResponseHeader('retry-after');
                if (ra && !Number.isNaN(Number(ra))) retryAfter = Number(ra);
              } catch {}
              const qh = detectQuotaHint(status, status >= 400 ? txt : '');
              const byteLen = Math.max(txt.length, lastProgressBytes);
              if (status === 0) {
                publishNetSignal({ rpcMethod: rpcName, phase: 'network_failed', bytesReceived: txt.length, lastChunkAt: nowSec, requestSizeBytes: reqBytes, durationMs: durMs, streamId, errorMessage: 'XHR status 0 / network error' });
              } else if (status >= 400 || qh.quotaKind) {
                publishNetSignal({ rpcMethod: rpcName, phase: 'http_error', httpStatus: status || 429, retryAfterSec: retryAfter, quotaKind: qh.quotaKind, quotaDetail: qh.quotaDetail, bytesReceived: txt.length, lastChunkAt: nowSec, requestSizeBytes: reqBytes, durationMs: durMs, streamId, errorMessage: 'XHR HTTP ' + status });
              } else {
                publishNetSignal({ rpcMethod: rpcName, phase: 'completed', httpStatus: status, bytesReceived: byteLen, lastChunkAt: nowSec, streamCompletedAt: nowSec, requestSizeBytes: reqBytes, durationMs: durMs, thoughtChars: tr.thoughtChars, replyChars: tr.replyChars, usage: capturedUsage, model: (capturedUsage && capturedUsage.model) || latestStreamModel, streamId });
              }
              if (!capturedInResp) {
                setTimeout(refreshHistoryReadOnly, 800);
              }
            }
          } catch (err) {
            try {
              if (document.documentElement) {
                document.documentElement.dataset.mcpTapDebug = String(err && err.message ? err.message : err).slice(0, 200);
              }
            } catch {}
          }
        };
        const armQuiesce = () => {
          if (!isStream || doneEmitted) return;
          if (quiesceTimer) clearTimeout(quiesceTimer);
          quiesceTimer = setTimeout(() => {
            if (doneEmitted) return;
            // Never finalize an open readyState===3 stream during 15-45s Deep Think pauses;
            // open streams finalize on readyState===4, mcp-turn-quiescent, or next_stream.
            if (this.readyState === 4) {
              finalizeXhr('poll_ready4');
            }
          }, 4500);
        };
        if (isStream) {
          // R2-H11: Finalize any prior open StreamRunAgentTask that already received bytes before starting the next turn
          if (rpcName === 'StreamRunAgentTask') {
            for (const [prevId, meta] of Array.from(inflightStreams.entries())) {
              if (meta && meta.rpcMethod === 'StreamRunAgentTask' && typeof meta.finalizeIfReceived === 'function') {
                meta.finalizeIfReceived('next_stream');
              }
            }
          }
          inflightStreams.set(streamId, {
            rpcMethod: rpcName,
            startedAt: streamStartMs,
            finalizeIfReceived: (why) => { if (!doneEmitted && lastProgressBytes > 0) finalizeXhr(why); },
          });
          publishNetSignal({ rpcMethod: rpcName, phase: 'request_sent', lastChunkAt: streamStartMs / 1000, requestSizeBytes: reqBytes, streamId, model: latestStreamModel });
          this.addEventListener('progress', () => {
            try {
              const nowMs = Date.now();
              const sz = typeof this.responseText === 'string' ? this.responseText.length : 0;
              if (sz > lastProgressBytes) {
                lastProgressBytes = sz;
                lastProgressAt = nowMs;
              }
              armQuiesce();
              if (nowMs - lastProgressEmit < 500) return;
              lastProgressEmit = nowMs;
              publishNetSignal({ rpcMethod: rpcName, phase: 'streaming', httpStatus: this.status || 200, bytesReceived: sz, lastChunkAt: nowMs / 1000, requestSizeBytes: reqBytes, streamId });
            } catch {}
          });
        }
        const onDone = () => finalizeXhr('xhr_event');
        this.addEventListener('readystatechange', onDone);
        this.addEventListener('load', onDone);
        this.addEventListener('error', onDone);
        this.addEventListener('abort', onDone);
        this.addEventListener('loadend', onDone);
      }
    } catch {}
    return origSend.apply(this, arguments);
  };

  window.addEventListener('mcp-turn-quiescent', () => {
    try {
      for (const [, meta] of Array.from(inflightStreams.entries())) {
        if (meta && typeof meta.finalizeIfReceived === 'function') meta.finalizeIfReceived('dom_quiescent');
      }
    } catch {}
  });

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function(input, init) {
      const reqUrl = extractUrlStr(input);
      const isStream = !!(reqUrl && STREAM_RE.test(reqUrl));
      const isHistory = !!(reqUrl && HISTORY_RE.test(reqUrl));
      const rpcName = extractRpcName(reqUrl);
      const bodyStr = extractBodyStr(init && init.body);
      const reqBytes = bodyStr.length;
      const streamStartMs = Date.now();
      const streamId = isStream ? (++nextStreamId) : 0;
      if (isStream) {
        inflightStreams.set(streamId, { rpcMethod: rpcName, startedAt: streamStartMs });
        publishNetSignal({ rpcMethod: rpcName, phase: 'request_sent', lastChunkAt: streamStartMs / 1000, requestSizeBytes: reqBytes, streamId, model: latestStreamModel });
      }
      const p = origFetch.apply(this, arguments);
      if (reqUrl && RPC_RE.test(reqUrl)) {
        if (init && init.headers) absorbFreshHeaders(init.headers);
        if (input && typeof input === 'object' && input.headers) absorbFreshHeaders(input.headers);
        if (isStream && bodyStr) publishStreamModelFromRequest(bodyStr);
        if (isHistory && bodyStr.length > 0 && bodyStr.length < 4096) {
          const hdrObj = {};
          try {
            const rawH = (init && init.headers) || (input && input.headers) || null;
            if (rawH) {
              const entries = (typeof Headers !== 'undefined' && rawH instanceof Headers)
                ? Array.from(rawH.entries())
                : (Array.isArray(rawH) ? rawH : Object.entries(rawH));
              for (const [k, v] of entries) hdrObj[String(k)] = String(v);
            }
          } catch {}
          lastHistoryReq = {
            method: (init && init.method) || (input && input.method) || 'POST',
            url: reqUrl,
            headers: hdrObj,
            body: bodyStr,
            withCredentials: !((init && init.credentials === 'omit') || (input && input.credentials === 'omit')),
            appletId: currentAppletId(),
          };
        }
        p.then((res) => {
          try {
            if (!res || typeof res.clone !== 'function') {
              if (streamId) inflightStreams.delete(streamId);
              return;
            }
            const status = Number(res.status || 0);
            let retryAfter = null;
            try {
              const ra = res.headers && res.headers.get && res.headers.get('retry-after');
              if (ra && !Number.isNaN(Number(ra))) retryAfter = Number(ra);
            } catch {}
            const cloned = res.clone();
            if (isStream && cloned.body && typeof cloned.body.getReader === 'function' && status >= 200 && status < 400) {
              const reader = cloned.body.getReader();
              const dec = new TextDecoder();
              let totalBytes = 0;
              let lastEmit = 0;
              let tailChunks = '';
              const pump = () => reader.read().then(({ done, value }) => {
                if (done) {
                  if (streamId) inflightStreams.delete(streamId);
                  tailChunks += dec.decode();
                  const nowSec = Date.now() / 1000;
                  const durMs = Math.max(0, Date.now() - streamStartMs);
                  const tr = estimateThoughtReplyChars(tailChunks);
                  const usage = parseUsageFromText(tailChunks, reqUrl);
                  if (usage) { usage.stale = false; publishUsage(usage); }
                  else { setTimeout(refreshHistoryReadOnly, 800); }
                  publishNetSignal({ rpcMethod: rpcName, phase: 'completed', httpStatus: status, bytesReceived: totalBytes, lastChunkAt: nowSec, streamCompletedAt: nowSec, requestSizeBytes: reqBytes, durationMs: durMs, thoughtChars: tr.thoughtChars, replyChars: tr.replyChars, usage, model: (usage && usage.model) || latestStreamModel, streamId });
                  return;
                }
                if (value) {
                  totalBytes += value.byteLength || value.length || 0;
                  tailChunks += dec.decode(value, { stream: true });
                  if (tailChunks.length > 1550000) tailChunks = tailChunks.slice(-1500000);
                  const nowMs = Date.now();
                  if (nowMs - lastEmit >= 500) {
                    lastEmit = nowMs;
                    publishNetSignal({ rpcMethod: rpcName, phase: 'streaming', httpStatus: status, bytesReceived: totalBytes, lastChunkAt: nowMs / 1000, requestSizeBytes: reqBytes });
                  }
                }
                return pump();
              }).catch((err) => {
                if (streamId) inflightStreams.delete(streamId);
                const nowSec = Date.now() / 1000;
                const isAbort = !!(err && (err.name === 'AbortError' || /abort/i.test(String(err.message || ''))));
                publishNetSignal({
                  rpcMethod: rpcName,
                  phase: isAbort ? 'idle' : 'network_failed',
                  httpStatus: status,
                  bytesReceived: totalBytes,
                  lastChunkAt: nowSec,
                  requestSizeBytes: reqBytes,
                  errorMessage: isAbort ? 'stream_aborted' : (err && err.message ? String(err.message) : 'stream_read_error'),
                });
              });
              pump();
              return;
            }
            cloned.text().then((txt) => {
              if (streamId) inflightStreams.delete(streamId);
              const nowSec = Date.now() / 1000;
              if (status >= 400) {
                const qh = detectQuotaHint(status, txt);
                if (isStream) {
                  publishNetSignal({ rpcMethod: rpcName, phase: 'http_error', httpStatus: status, retryAfterSec: retryAfter, quotaKind: qh.quotaKind, quotaDetail: qh.quotaDetail, bytesReceived: txt.length, lastChunkAt: nowSec, requestSizeBytes: reqBytes, errorMessage: 'fetch HTTP ' + status });
                }
                return;
              }
              const usage = parseUsageFromText(txt, reqUrl);
              if (usage) {
                usage.stale = false;
                publishUsage(usage);
              } else if (isStream) {
                setTimeout(refreshHistoryReadOnly, 800);
              }
              if (isStream) {
                const durMs = Math.max(0, Date.now() - streamStartMs);
                const tr = estimateThoughtReplyChars(txt);
                publishNetSignal({ rpcMethod: rpcName, phase: 'completed', httpStatus: status, bytesReceived: txt.length, lastChunkAt: nowSec, streamCompletedAt: nowSec, requestSizeBytes: reqBytes, durationMs: durMs, thoughtChars: tr.thoughtChars, replyChars: tr.replyChars, usage, model: (usage && usage.model) || latestStreamModel, streamId });
              }
            }).catch(() => { if (streamId) inflightStreams.delete(streamId); });
          } catch { if (streamId) inflightStreams.delete(streamId); }
        }).catch((err) => {
          if (streamId) inflightStreams.delete(streamId);
          if (isStream) {
            publishNetSignal({ rpcMethod: rpcName, phase: 'network_failed', lastChunkAt: Date.now() / 1000, requestSizeBytes: reqBytes, errorMessage: err && err.message ? String(err.message) : 'fetch_failed' });
          }
        });
      }
      return p;
    };
  }

  // Issue #10: MAIN-world Angular composer sync bridge for AI Studio Build contenteditable DIV
  // Record ms-autocomplete-textarea valueChange listeners via WeakMap (zero leak, O(1))
  const _mcpValueChangeListeners = new WeakMap();
  try {
    const _origAddEL = EventTarget.prototype.addEventListener;
    if (typeof _origAddEL === 'function' && !_origAddEL.__mcpTracked) {
      const _wrappedAddEL = function (type, listener, options) {
        try {
          if (type === 'valueChange' && this instanceof Element && this.tagName === 'MS-AUTOCOMPLETE-TEXTAREA' && (typeof listener === 'function' || (listener && typeof listener.handleEvent === 'function'))) {
            let set = _mcpValueChangeListeners.get(this);
            if (!set) { set = new Set(); _mcpValueChangeListeners.set(this, set); }
            set.add(listener);
          }
        } catch {}
        return _origAddEL.call(this, type, listener, options);
      };
      _wrappedAddEL.__mcpTracked = true;
      EventTarget.prototype.addEventListener = _wrappedAddEL;
    }
  } catch {}

  const _findBuildComposerEl = () => {
    const selList = [
      'ms-code-assistant-chat .input-container textarea',
      'ms-code-assistant-chat textarea',
      'ms-autosize-textarea textarea',
      'ms-prompt-input-wrapper textarea',
      'ms-code-assistant-chat [role="textbox"][contenteditable]',
      'ms-applet-generator-form ms-autocomplete-textarea [role="textbox"][contenteditable]',
      'ms-applet-generator-form [role="textbox"][contenteditable]',
      'ms-autocomplete-textarea [role="textbox"][contenteditable]',
      'textarea',
    ];
    for (const s of selList) {
      const hits = document.querySelectorAll(s);
      for (const hit of hits) {
        if (!hit || hit.closest('.monaco-editor')) continue;
        if (hit.closest('#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar')) continue;
        const r = hit.getBoundingClientRect ? hit.getBoundingClientRect() : null;
        if (r && (r.width === 0 || r.height === 0)) continue;
        return hit;
      }
    }
    return null;
  };
  const _findBuildSendBtn = () => {
    const STOP_RE = /\b(stop|cancel)\b|停止|取消生成/i;
    const cands = document.querySelectorAll(
      'ms-code-assistant-chat button.send-button, ms-applet-generator-form button.send-button, ms-run-button button, button.send-button, button[data-test-id="send-button"], button[data-testid="send-button"], button[aria-label*="发送"], button[aria-label*="Send" i]'
    );
    for (const b of cands) {
      if (!b || b.closest('#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar')) continue;
      const r = b.getBoundingClientRect ? b.getBoundingClientRect() : null;
      if (r && (r.width === 0 || r.height === 0)) continue;
      const lbl = String((b.getAttribute && b.getAttribute('aria-label')) || '') + ' ' + String(b.textContent || '');
      if (STOP_RE.test(lbl) || (b.classList && (b.classList.contains('stop-button') || b.classList.contains('stop-generating')))) continue;
      return b;
    }
    return null;
  };
  const _syncComposerMainWorld = (forceNudge) => {
    const diag = { found: false, tag: '', ce: false, len: 0, execCmdOk: false, ariaBefore: '', ariaAfter: '' };
    try {
      const el = _findBuildComposerEl();
      if (!el) return diag;
      const isTa = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
      const isCe = !isTa && (Boolean(el.isContentEditable) || String(el.getAttribute('contenteditable') || '').toLowerCase() === 'true' || el.getAttribute('role') === 'textbox');
      const readTxt = () => isTa ? String(el.value || '') : String(el.innerText || el.textContent || '');
      const txt = readTxt();
      diag.found = true;
      diag.tag = String(el.tagName || '').toLowerCase();
      diag.ce = isCe;
      diag.len = txt.trim().length;
      const btn0 = _findBuildSendBtn();
      diag.ariaBefore = btn0 ? String(btn0.getAttribute('aria-disabled') || '') : 'no_btn';
      if (!txt.trim()) return diag;
      const isBtnEnabled = () => {
        const b = _findBuildSendBtn();
        return !!(b && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
      };
      if (!forceNudge && isBtnEnabled()) {
        diag.ariaAfter = diag.ariaBefore;
        return diag;
      }
      try { el.focus(); } catch {}
      if (isTa) {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const valDesc = Object.getOwnPropertyDescriptor(proto, 'value');
        const setVal = valDesc && typeof valDesc.set === 'function' ? (v) => valDesc.set.call(el, v) : (v) => { el.value = v; };
        try {
          setVal(txt + ' ');
          el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: ' ' }));
          setVal(txt);
          el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'deleteContentBackward', data: null }));
        } catch {}
      } else if (isCe) {
        // Contenteditable / ProseMirror / ms-autocomplete-textarea: use real execCommand text mutation at end
        try {
          const sel = window.getSelection && window.getSelection();
          if (sel && document.createRange) {
            const range = document.createRange();
            range.selectNodeContents(el);
            range.collapse(false);
            sel.removeAllRanges();
            sel.addRange(range);
          }
          if (typeof document.execCommand === 'function') {
            const ok1 = document.execCommand('insertText', false, ' ');
            const ok2 = document.execCommand('delete', false);
            diag.execCmdOk = Boolean(ok1 || ok2);
          }
        } catch {}
      }
      try { el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, composed: true, cancelable: true, inputType: 'insertText', data: ' ' })); } catch {}
      try { el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: ' ' })); } catch {}
      try { el.dispatchEvent(new Event('input', { bubbles: true, composed: true })); } catch {}
      try { el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: '' })); } catch {}
      try { el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, composed: true })); } catch {}
      try { el.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, composed: true })); } catch {}
      try { el.dispatchEvent(new Event('change', { bubbles: true, composed: true })); } catch {}
      // Walk ancestors for any Angular valueChange listeners (ms-autocomplete-textarea, ms-prompt-input-wrapper, etc.)
      if (!isBtnEnabled()) {
        let cur = el;
        for (let d = 0; cur && d < 6; d++, cur = cur.parentElement) {
          const vcSet = _mcpValueChangeListeners.get(cur);
          if (vcSet && vcSet.size > 0) {
            for (const l of vcSet) {
              try {
                if (typeof l === 'function') l(txt);
                else if (l && typeof l.handleEvent === 'function') l.handleEvent(txt);
              } catch {}
            }
          }
        }
      }
      if (!isBtnEnabled()) {
        try { el.blur(); } catch {}
        try { el.dispatchEvent(new FocusEvent('blur', { bubbles: false, composed: true })); } catch {}
        try { el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true })); } catch {}
      }
      const btn1 = _findBuildSendBtn();
      diag.ariaAfter = btn1 ? String(btn1.getAttribute('aria-disabled') || '') : 'no_btn';
    } catch {}
    return diag;
  };
  window.addEventListener('mcp-main-sync-composer', () => _syncComposerMainWorld(false));
  window.addEventListener('mcp-main-force-click-send', () => {
    try {
      const syncDiag = _syncComposerMainWorld(true);
      const btn = _findBuildSendBtn();
      const fcDiag = { ...syncDiag, btnFound: Boolean(btn), btnTag: btn ? btn.tagName : '', btnClasses: btn ? String(btn.className || '').slice(0, 120) : '', btnDisabled: btn ? Boolean(btn.disabled) : null, btnAria: btn ? String(btn.getAttribute('aria-disabled') || '') : '', clicked: false, enterSent: false };
      if (btn) {
        const r = btn.getBoundingClientRect ? btn.getBoundingClientRect() : null;
        const cx = r ? Math.round(r.left + r.width / 2) : 0;
        const cy = r ? Math.round(r.top + r.height / 2) : 0;
        const evBase = { bubbles: true, cancelable: true, composed: true, view: window, clientX: cx, clientY: cy, button: 0 };
        const clickTargets = [btn];
        try {
          const inner = btn.querySelector('.mat-mdc-button-touch-target, mat-icon, .material-symbols-outlined, span');
          if (inner) clickTargets.unshift(inner);
        } catch {}
        try { btn.focus(); } catch {}
        for (const t of clickTargets) {
          try { t.dispatchEvent(new PointerEvent('pointerdown', { ...evBase, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch {}
          try { t.dispatchEvent(new MouseEvent('mousedown', { ...evBase, buttons: 1 })); } catch {}
          try { t.dispatchEvent(new PointerEvent('pointerup', { ...evBase, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch {}
          try { t.dispatchEvent(new MouseEvent('mouseup', { ...evBase, buttons: 0 })); } catch {}
        }
        try { btn.click(); fcDiag.clicked = true; } catch {}
        // Also try Enter & Ctrl+Enter on composer as mechanical fallback
        const el = _findBuildComposerEl();
        if (el) {
          const isTa = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
          const curTxt = isTa ? String(el.value || '') : String(el.innerText || el.textContent || '');
          if (curTxt.trim().length > 0) {
            try { el.focus(); } catch {}
            try { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, ctrlKey: true, bubbles: true, cancelable: true, composed: true })); fcDiag.enterSent = true; } catch {}
            try { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true })); } catch {}
          }
        }
      }
      try {
        if (document.documentElement && document.documentElement.dataset) {
          document.documentElement.dataset.mcpForceClickDiag = JSON.stringify(fcDiag);
        }
      } catch {}
    } catch {}
  });

  // --- v0.5.1 MAIN-World Armed ZIP Blob Tap + Background Export Unfreeze (AI Studio Build) ---
  try {
    const _zipBlobRegistry = new Map(); // blobUrl -> { blob, createdAt }
    const _pruneZipBlobs = () => {
      const now = Date.now();
      for (const [k, v] of _zipBlobRegistry.entries()) {
        if (now - v.createdAt > 45000 || _zipBlobRegistry.size > 16) _zipBlobRegistry.delete(k);
      }
    };
    let _zipArm = { active: false, requestId: "", armedUntil: 0, suppressNativeDownload: true, timer: null };
    const _isZipArmed = () => Boolean(_zipArm.active && Date.now() <= _zipArm.armedUntil);
    const _disarmZip = () => {
      _zipArm.active = false;
      _zipArm.armedUntil = 0;
      if (_zipArm.timer) { clearTimeout(_zipArm.timer); _zipArm.timer = null; }
    };

    // Temporary visibility/rAF unfreeze ONLY during an armed <=16s export window on backgrounded tabs
    try {
      const docProto = Object.getPrototypeOf(document) || Document.prototype;
      const hidDesc = Object.getOwnPropertyDescriptor(docProto, "hidden") || Object.getOwnPropertyDescriptor(document, "hidden");
      const visDesc = Object.getOwnPropertyDescriptor(docProto, "visibilityState") || Object.getOwnPropertyDescriptor(document, "visibilityState");
      if (hidDesc && typeof hidDesc.get === "function") {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          get() { return _isZipArmed() ? false : Boolean(hidDesc.get.call(document)); },
        });
      }
      if (visDesc && typeof visDesc.get === "function") {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get() { return _isZipArmed() ? "visible" : visDesc.get.call(document); },
        });
      }
      const origRaf = typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame.bind(window) : null;
      if (origRaf) {
        window.requestAnimationFrame = function(cb) {
          if (_isZipArmed() && hidDesc && typeof hidDesc.get === "function" && hidDesc.get.call(document)) {
            return setTimeout(() => { try { cb(performance.now()); } catch {} }, 16);
          }
          return origRaf(cb);
        };
      }
    } catch {}

    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      const _origCreateObjUrl = URL.createObjectURL.bind(URL);
      URL.createObjectURL = function(obj) {
        const url = _origCreateObjUrl(obj);
        try {
          if (obj && typeof Blob !== "undefined" && obj instanceof Blob) {
            _pruneZipBlobs();
            if (_isZipArmed() || /zip|octet-stream/i.test(String(obj.type || "")) || obj.size >= 22) {
              _zipBlobRegistry.set(String(url), { blob: obj, createdAt: Date.now() });
            }
          }
        } catch {}
        return url;
      };
    }

    const _uint8ToBase64 = (bytes) => {
      const CHUNK = 0x8000;
      const parts = [];
      for (let i = 0; i < bytes.length; i += CHUNK) {
        parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
      }
      return btoa(parts.join(""));
    };

    const _emitZipCaptured = (detail) => {
      try {
        window.dispatchEvent(new CustomEvent("__mcp_zip_blob_captured", { detail }));
      } catch {}
    };

    if (typeof HTMLAnchorElement !== "undefined" && HTMLAnchorElement.prototype && typeof HTMLAnchorElement.prototype.click === "function") {
      const _origAnchorClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function() {
        try {
          const href = String(this.href || this.getAttribute("href") || "");
          const dlAttr = String(this.download || this.getAttribute("download") || "").trim();
          if (_isZipArmed() && (href.startsWith("blob:") || /.zip$/i.test(dlAttr))) {
            const reqId = _zipArm.requestId;
            const suppress = Boolean(_zipArm.suppressNativeDownload);
            const rec = _zipBlobRegistry.get(href);
            const blobPromise = rec && rec.blob
              ? Promise.resolve(rec.blob)
              : (href.startsWith("blob:") ? fetch(href).then((r) => r.blob()) : Promise.resolve(null));
            _disarmZip();
            blobPromise.then(async (blob) => {
              if (!blob) {
                _emitZipCaptured({ requestId: reqId, ok: false, error: "zip_blob_handle_missing", href, fileName: dlAttr });
                return;
              }
              const ab = await blob.arrayBuffer();
              const bytes = new Uint8Array(ab);
              const magicHex = Array.from(bytes.slice(0, 4)).map((b) => b.toString(16).padStart(2, "0")).join("");
              if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
                _emitZipCaptured({ requestId: reqId, ok: false, error: "non_zip_blob_intercepted", byteLength: bytes.length, magicHex, fileName: dlAttr });
                return;
              }
              if (bytes.length > 22 * 1024 * 1024) {
                _emitZipCaptured({ requestId: reqId, ok: false, error: "zip_blob_exceeds_22mb_rpc_cap", byteLength: bytes.length, magicHex, fileName: dlAttr });
                return;
              }
              const dataBase64 = _uint8ToBase64(bytes);
              _emitZipCaptured({
                requestId: reqId,
                ok: true,
                fileName: dlAttr || "aistudio-build-export.zip",
                byteLength: bytes.length,
                mimeType: blob.type || "application/zip",
                magicHex,
                dataBase64,
              });
            }).catch((err) => {
              _emitZipCaptured({ requestId: reqId, ok: false, error: "zip_blob_read_failed:" + String(err && err.message || err) });
            });
            if (suppress && rec && rec.blob && rec.blob.size <= 22 * 1024 * 1024) {
              return;
            }
          }
        } catch {}
        return _origAnchorClick.apply(this, arguments);
      };
    }

    window.addEventListener("__mcp_arm_zip_capture", (ev) => {
      try {
        const d = (ev && ev.detail) || {};
        if (d.disarm) { _disarmZip(); return; }
        const timeoutMs = Math.max(1000, Math.min(25000, Number(d.timeoutMs) || 15000));
        if (_zipArm.timer) clearTimeout(_zipArm.timer);
        _zipArm = {
          active: true,
          requestId: String(d.requestId || "zip_" + Date.now()),
          armedUntil: Date.now() + timeoutMs,
          suppressNativeDownload: d.suppressNativeDownload !== false,
          timer: setTimeout(() => _disarmZip(), timeoutMs + 250),
        };
      } catch {}
    });
    try { if (document.documentElement) document.documentElement.dataset.mcpZipTapReady = "1"; } catch {}
    document.addEventListener("DOMContentLoaded", () => {
      try { if (document.documentElement) document.documentElement.dataset.mcpZipTapReady = "1"; } catch {}
    }, { once: true });
  } catch {}
})();
