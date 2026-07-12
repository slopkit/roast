import { Hono } from "hono";

const UI_ORIGIN = (process.env.SLOPKIT_UI_UPSTREAM || "https://ui.slopkit.dev").replace(
  /\/$/,
  "",
);
const MODULE_ASSET_RE = /\.(?:js|mjs|css|json|map|woff2?)$/i;

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Origin, Accept",
  };
}

export function createSlopkitUiProxy() {
  const app = new Hono();

  app.all("/*", async (c) => {
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204, corsHeaders());
    }

    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      return c.text("Method not allowed", 405);
    }

    const rawPath = c.req.path;
    const subpath = rawPath
      .replace(/^\/slopkit-ui\/?/, "")
      .replace(/^\/+/, "");
    const upstreamUrl = `${UI_ORIGIN}/${subpath || "index.html"}`;
    const upstream = await fetch(upstreamUrl, {
      method: c.req.method,
      headers: { Accept: c.req.header("accept") || "*/*" },
    });

    const headers = new Headers();
    const contentType = upstream.headers.get("content-type");
    if (contentType) {
      headers.set("Content-Type", contentType);
    }

    if (MODULE_ASSET_RE.test(subpath)) {
      for (const [name, value] of Object.entries(corsHeaders())) {
        headers.set(name, value);
      }
      headers.set("Cache-Control", "public, max-age=300");
    }

    return new Response(c.req.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      headers,
    });
  });

  return app;
}
