import { ZodError, type ZodTypeAny, type z } from 'zod';

export interface HttpRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  query: Record<string, string | undefined>;
  body: string | null;
  sourceIp?: string;
}

export interface HttpResponse {
  status: number;
  headers?: Record<string, string>;
  body: unknown;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const MAX_BODY_BYTES = 64 * 1024;

export function parseBody<S extends ZodTypeAny>(req: HttpRequest, schema: S): z.infer<S> {
  if (req.body && Buffer.byteLength(req.body) > MAX_BODY_BYTES) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Body exceeds 64 KB');
  let json: unknown = {};
  if (req.body) {
    try {
      json = JSON.parse(req.body);
    } catch {
      throw new ApiError(400, 'INVALID_JSON', 'Body is not valid JSON');
    }
  }
  const res = schema.safeParse(json);
  if (!res.success) throw new ApiError(400, 'VALIDATION_FAILED', 'Request validation failed', formatZod(res.error));
  return res.data;
}

export function formatZod(e: ZodError) {
  return e.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

type Handler = (req: HttpRequest, params: Record<string, string>) => Promise<HttpResponse>;

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
}

/** Tiny path router (`/requests/:id/hold`). Keeps the Lambda bundle small and the logic framework-free. */
export class Router {
  private routes: Route[] = [];

  add(method: string, path: string, handler: Handler) {
    const keys: string[] = [];
    const pattern = new RegExp(
      '^' + path.replace(/\/:([a-zA-Z]+)/g, (_, k: string) => (keys.push(k), '/([^/]+)')) + '/?$',
    );
    this.routes.push({ method, pattern, keys, handler });
    return this;
  }

  async handle(req: HttpRequest): Promise<HttpResponse> {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = req.path.match(r.pattern);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== req.method) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)]));
      return r.handler(req, params);
    }
    if (pathMatched) throw new ApiError(405, 'METHOD_NOT_ALLOWED', `${req.method} not allowed on ${req.path}`);
    throw new ApiError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`);
  }
}

export const ok = (body: unknown, status = 200): HttpResponse => ({ status, body });
