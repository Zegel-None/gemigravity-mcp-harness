/**
 * Recursively strip `structuredContent` from Streamable HTTP MCP JSON-RPC responses
 * (such as `edit_file` results) while preserving `content` and all other fields intact.
 */
export function stripStructuredContent<T>(mcpPayload: T): T {
  if (mcpPayload === null || typeof mcpPayload !== 'object') {
    return mcpPayload;
  }
  if (Array.isArray(mcpPayload)) {
    return mcpPayload.map((item) => stripStructuredContent(item)) as unknown as T;
  }
  const source = mcpPayload as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === 'structuredContent') {
      continue;
    }
    cleaned[key] = stripStructuredContent(value);
  }
  return cleaned as T;
}

/**
 * Parse SSE blocks and recursively strip `structuredContent` from JSON `data:` lines
 * while preserving `event:`, non-JSON `data:` lines, comments, and blank-line frame boundaries.
 */
export function stripStructuredContentFromSse(sseText: string): string {
  if (!sseText) {
    return sseText;
  }
  const lineEnding = sseText.includes('\r\n') ? '\r\n' : '\n';
  const blocks = sseText.split(/\r?\n\r?\n/);

  const processedBlocks = blocks.map((block) => {
    if (block.length === 0) {
      return block;
    }
    const lines = block.split(/\r?\n/);
    const dataLineIndices: number[] = [];

    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].startsWith('data:')) {
        dataLineIndices.push(i);
      }
    }

    if (dataLineIndices.length === 0) {
      return lines.join(lineEnding);
    }

    // First try stripping each individual `data:` line if it is standalone JSON.
    let allStandaloneJson = true;
    const rewrittenLines = [...lines];

    for (const idx of dataLineIndices) {
      const line = lines[idx];
      const hasSpaceAfterColon = line.startsWith('data: ');
      const prefix = hasSpaceAfterColon ? 'data: ' : 'data:';
      const rawData = line.slice(prefix.length);
      const trimmed = rawData.trim();
      if (trimmed.length === 0) {
        allStandaloneJson = false;
        continue;
      }
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const cleaned = stripStructuredContent(parsed);
        rewrittenLines[idx] = `${prefix}${JSON.stringify(cleaned)}`;
      } catch {
        allStandaloneJson = false;
      }
    }

    if (allStandaloneJson) {
      return rewrittenLines.join(lineEnding);
    }

    // Fallback: if multiple `data:` lines together form one JSON payload, strip and re-emit.
    if (dataLineIndices.length > 1) {
      const combinedPayload = dataLineIndices
        .map((idx) => {
          const line = lines[idx];
          return line.startsWith('data: ') ? line.slice(6) : line.slice(5);
        })
        .join('\n')
        .trim();
      try {
        const parsed = JSON.parse(combinedPayload) as unknown;
        const cleaned = stripStructuredContent(parsed);
        const firstDataIdx = dataLineIndices[0];
        const dataIdxSet = new Set(dataLineIndices);
        const merged: string[] = [];
        for (let i = 0; i < lines.length; i += 1) {
          if (i === firstDataIdx) {
            merged.push(`data: ${JSON.stringify(cleaned)}`);
          } else if (!dataIdxSet.has(i)) {
            merged.push(lines[i]);
          }
        }
        return merged.join(lineEnding);
      } catch {
        // Not valid JSON even when combined; preserve rewritten/original lines verbatim.
      }
    }

    return rewrittenLines.join(lineEnding);
  });

  return processedBlocks.join(`${lineEnding}${lineEnding}`);
}

export interface StreamableHttpUpstreamRequest {
  method: 'POST' | 'DELETE';
  body?: string;
  sessionId?: string;
  accept?: string;
  contentType?: string;
}

export interface StreamableHttpUpstreamResponse {
  status: number;
  contentType: string;
  sessionId?: string;
  body: string;
}

export interface StreamableHttpUpstream {
  forward(input: StreamableHttpUpstreamRequest): Promise<StreamableHttpUpstreamResponse>;
}

/**
 * Create a Streamable HTTP (JSON + SSE) upstream client for real supergateway (:17881/mcp) servers.
 */
export function createStreamableHttpUpstream(
  upstreamUrl: string,
  fetchImpl: typeof fetch = fetch,
): StreamableHttpUpstream {
  return {
    async forward(input: StreamableHttpUpstreamRequest): Promise<StreamableHttpUpstreamResponse> {
      const headers: Record<string, string> = {
        accept:
          input.accept &&
          input.accept.includes('application/json') &&
          input.accept.includes('text/event-stream')
            ? input.accept
            : 'application/json, text/event-stream',
      };

      if (input.sessionId) {
        headers['mcp-session-id'] = input.sessionId;
      }

      if (input.method === 'POST') {
        headers['content-type'] = input.contentType || 'application/json';
      }

      const upstreamRes = await fetchImpl(upstreamUrl, {
        method: input.method,
        headers,
        body: input.method === 'POST' ? (input.body ?? '') : undefined,
      });

      const contentType = upstreamRes.headers.get('content-type') ?? '';
      const sessionId = upstreamRes.headers.get('mcp-session-id') ?? undefined;
      const rawText = await upstreamRes.text();

      let body = rawText;
      const lowerCt = contentType.toLowerCase();
      if (lowerCt.includes('text/event-stream')) {
        body = stripStructuredContentFromSse(rawText);
      } else if (lowerCt.includes('application/json') && rawText.trim().length > 0) {
        try {
          const parsed = JSON.parse(rawText) as unknown;
          body = JSON.stringify(stripStructuredContent(parsed));
        } catch {
          body = rawText;
        }
      }

      return {
        status: upstreamRes.status,
        contentType,
        sessionId,
        body,
      };
    },
  };
}

export async function forwardMcpRequest(
  upstreamMcpHandler: (jsonRpcReq: unknown) => Promise<unknown>,
  jsonRpcReq: unknown,
): Promise<unknown> {
  const upstreamResponse = await upstreamMcpHandler(jsonRpcReq);
  return stripStructuredContent(upstreamResponse);
}
