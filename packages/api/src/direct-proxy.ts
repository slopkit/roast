import type { Context } from "hono";

/**
 * Reverse-proxy the Rust direct-agent service. The two processes share one
 * SQLite database; this keeps a single public port and origin. Enabled only
 * when `DIRECT_API_URL` is set, so dev and tests run Node alone.
 */
export function directApiProxy(baseUrl: string) {
  const base = baseUrl.replace(/\/$/, "");
  return async (c: Context): Promise<Response> => {
    const url = new URL(c.req.url);
    const target = `${base}${url.pathname}${url.search}`;
    const headers = new Headers(c.req.raw.headers);
    headers.delete("host");
    headers.delete("content-length");
    const init: RequestInit & { duplex?: string } = {
      method: c.req.method,
      headers,
      redirect: "manual",
    };
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      init.body = await c.req.raw.arrayBuffer();
      init.duplex = "half";
    }
    let response: Response;
    try {
      response = await fetch(target, init);
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : "direct API unavailable" },
        502,
      );
    }
    const outHeaders = new Headers(response.headers);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: outHeaders,
    });
  };
}

/** Paths owned by the Rust service. */
export const DIRECT_API_PATHS = [
  "/auth",
  "/token",
  "/register",
  "/revoke",
  "/oauth/*",
  "/.well-known/*",
  "/v1/agent-sessions",
  "/v1/agent-sessions/*",
  "/admin/oauth/*",
];
