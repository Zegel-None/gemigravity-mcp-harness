export interface HttpRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface HttpTransportResponse {
  status: number;
  headers?: Record<string, string>;
  body: unknown;
}

export interface HttpTransport {
  request(input: HttpRequest): Promise<HttpTransportResponse>;
}

export interface BridgeOptions {
  http: HttpTransport;
  dryRun?: boolean;
  now?: () => number;
}

export type MockRouteHandler = (req: HttpRequest) => HttpTransportResponse | Promise<HttpTransportResponse>;

export class MockHttpTransport implements HttpTransport {
  readonly calls: HttpRequest[] = [];
  private readonly handlers: Array<{
    match: (req: HttpRequest) => boolean;
    handle: MockRouteHandler;
  }> = [];

  on(
    match: (req: HttpRequest) => boolean,
    handle: MockRouteHandler,
  ): this {
    this.handlers.push({match, handle});
    return this;
  }

  async request(input: HttpRequest): Promise<HttpTransportResponse> {
    this.calls.push({
      method: input.method,
      url: input.url,
      headers: input.headers ? {...input.headers} : undefined,
      body: input.body,
    });
    for (const entry of this.handlers) {
      if (entry.match(input)) {
        return entry.handle(input);
      }
    }
    return {status: 200, body: {}};
  }
}

export class FetchHttpTransport implements HttpTransport {
  private readonly accessTokenProvider?: () => Promise<string> | string;

  constructor(accessTokenProvider?: () => Promise<string> | string) {
    this.accessTokenProvider = accessTokenProvider;
  }

  async request(input: HttpRequest): Promise<HttpTransportResponse> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...(input.headers ?? {}),
    };
    if (this.accessTokenProvider && !headers.authorization && !headers.Authorization) {
      const token = await this.accessTokenProvider();
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(input.url, {
      method: input.method,
      headers,
      body: input.body !== undefined ? JSON.stringify(input.body) : undefined,
    });

    const text = await res.text();
    let parsedBody: unknown = null;
    if (text.length > 0) {
      try {
        parsedBody = JSON.parse(text);
      } catch {
        parsedBody = text;
      }
    }

    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      responseHeaders[key.toLowerCase()] = value;
    });

    return {
      status: res.status,
      headers: responseHeaders,
      body: parsedBody,
    };
  }
}
