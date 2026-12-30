import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeWebSocket } from "@hono/node-ws";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { ConnectorAcpClient, createProvider, HttpAcpClient, MCP_ENDPOINT } from "@slopkit/roast-providers";
import { Hono } from "hono";
import type { Context } from "hono";
import {
  authorizeReviewWs,
  createAcpRoutes,
  handleReviewWsMessage,
  reviewWsOpen,
} from "./routes/acp.ts";
import { AuthRateLimiter } from "./auth-rate-limit.ts";
import { createAdminRoutes, createInviteRoutes } from "./routes/admin.ts";
import { authorizeConnector, isConnectorHello } from "./routes/connector.ts";
import { createManageRoutes } from "./routes/manage.ts";
import { createMcpRoutes } from "./routes/mcp.ts";
import { createOpenRoutes } from "./routes/open.ts";
import { createReviewRoutes } from "./routes/review.ts";
import { createToolbarAssets, toolbarContentType } from "./toolbar-assets.ts";
import { getBearerToken, jsonResponse } from "./review-auth.ts";
import { ReviewStore } from "./reviews.ts";
import { ensureSampleProject, readSampleConfig, sampleConfigPath } from "./ensure-sample.ts";
import { formatGitLabOAuthStartupLog } from "./gitlab-oauth.ts";
import {
  closeAdminSessions,
  configureAdminCookie,
  configureAdminSessions,
} from "./admin-auth.ts";
import { DIRECT_API_PATHS, directApiProxy } from "./direct-proxy.ts";
import { applyOriginPolicy } from "./origin-guard.ts";
import { ProjectStore } from "./projects.ts";
import { ProjectMembers } from "./members.ts";
import { Invitations } from "./invitations.ts";
import { preferIpv4Lookups } from "./ipv4-first.ts";
import { SitePages } from "./site-pages.ts";
import { fetchRuntimeClient } from "./runtime-client.ts";
import { Uploads } from "./uploads.ts";
import { createSiteRoutes } from "./routes/sites.ts";
import { createDemoRoutes } from "./routes/demo.ts";
import { readDemoConfig } from "./demo/config.ts";
import { DemoStore } from "./demo/store.ts";
import { createViewerRoutes } from "./routes/viewer.ts";
import { createAcpRuntime } from "./services/acp.ts";
import { createConnectorRegistry } from "./services/connector-registry.ts";
import { createReviewHub } from "./services/review-hub.ts";
import { UserStore } from "./users.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "../../..");

const isProduction = process.env.NODE_ENV === "production";

if (process.env.DNS_IPV4_FIRST === "true") {
  preferIpv4Lookups();
}

function requireEnv(name: string, value: string | undefined, devFallback: string): string {
  const trimmed = value?.trim();
  if (trimmed) {
    return trimmed;
  }
  if (isProduction) {
    console.error(`FATAL: ${name} must be set when NODE_ENV=production`);
    process.exit(1);
  }
  return devFallback;
}

const port = Number(process.env.PORT || 8787);
const publicOrigin =
  process.env.SLOPKIT_ROAST_PUBLIC_URL?.replace(/\/$/, "") || `http://localhost:${port}`;
const databasePath = process.env.DATABASE_PATH || join(repoRoot, "data", "slopkit-roast.db");
const encryptionKey = requireEnv(
  "ADMIN_ENCRYPTION_KEY",
  process.env.ADMIN_ENCRYPTION_KEY,
  "dev-encryption-key-change-me",
);
const signupDisabled = process.env.SIGNUP_DISABLED === "true";
const clientAddressHeader = process.env.CLIENT_ADDRESS_HEADER?.trim() || "";

mkdirSync(dirname(databasePath), { recursive: true });

const store = new ProjectStore(databasePath, encryptionKey);
const reviewStore = new ReviewStore(databasePath);
const userStore = new UserStore(databasePath);
const members = new ProjectMembers(databasePath);
const invitations = new Invitations(databasePath, members);
const sitePages = new SitePages(databasePath);
const uploads = new Uploads(databasePath);
const demoStore = new DemoStore(databasePath, { secret: encryptionKey });
const demoConfig = readDemoConfig();
configureAdminSessions(databasePath);
configureAdminCookie({ publicOrigin: process.env.SLOPKIT_ROAST_PUBLIC_URL ?? null });

ensureSampleProject(store, { databasePath, publicOrigin, production: isProduction });

const hub = createReviewHub();
const connectorRegistry = createConnectorRegistry();
const acpRuntime = createAcpRuntime({
  reviewStore,
  projectStore: store,
  hub,
  connectors: connectorRegistry,
  mcpUrl: `${publicOrigin}${MCP_ENDPOINT}`,
  clientFor: (settings, projectId) => {
    if (settings.transport === "connector") {
      const socket = connectorRegistry.socketFor(projectId);
      return socket ? new ConnectorAcpClient({ socket }) : null;
    }
    return new HttpAcpClient({ baseUrl: settings.baseUrl ?? "", token: settings.token ?? "" });
  },
});

const app = new Hono();
const nodeWebSocket = createNodeWebSocket({ app });
const { upgradeWebSocket } = nodeWebSocket;

const acpDeps = { store, reviewStore, hub, runtime: acpRuntime };

// Origin guard first, then CORS reflecting only allowed origins: site routes
// select by site id from the path, project routes by the verified token.
applyOriginPolicy(app, store, { publicOrigin });

app.get("/health", (c) => c.json({ ok: true, service: "slopkit-roast" }));

const directApiUrl = process.env.DIRECT_API_URL?.trim();
if (directApiUrl) {
  const proxy = directApiProxy(directApiUrl);
  for (const path of DIRECT_API_PATHS) {
    app.use(path, proxy);
  }
}

app.route("/", createMcpRoutes({ store, reviewStore, hub, runtime: acpRuntime }));

app.route("/v1/manage", createManageRoutes(store, userStore, { token: process.env.MANAGE_TOKEN, pileUrl: process.env.PILE_URL }));
app.route("/v1", createReviewRoutes(store, reviewStore, { runtime: acpRuntime }));
app.route("/v1", createAcpRoutes(acpDeps));
app.route("/v1/sites", createSiteRoutes(store, reviewStore, members, userStore, {
  sitePages,
  runtimeClient: fetchRuntimeClient(),
  uploads,
  roastUrl: publicOrigin,
}));

// The WS URL carries `?projectId=<remote project id>&t=<token>`; the project id
// is required to resolve the review secret before verifying the token.
app.get(
  "/v1/reviews/:id/ws",
  async (c, next) => {
    const result = authorizeReviewWs(acpDeps, {
      projectId: c.req.query("projectId") || "",
      token: c.req.query("t") || getBearerToken(c),
      reviewId: c.req.param("id") ?? "",
    });
    if (!result.ok) return jsonResponse({ error: result.error }, result.status);
    await next();
  },
  upgradeWebSocket((c) => {
    const reviewId = c.req.param("id") ?? "";
    let unsubscribe: (() => void) | null = null;
    return {
      onOpen(_event, ws) {
        unsubscribe = reviewWsOpen(acpDeps, reviewId, (data) => ws.send(data));
      },
      onMessage(event, ws) {
        handleReviewWsMessage(acpDeps, reviewId, ws, String(event.data));
      },
      onClose() {
        unsubscribe?.();
        unsubscribe = null;
      },
    };
  }),
);

app.get(
  "/v1/connector/ws",
  async (c, next) => {
    const auth = authorizeConnector(
      store,
      c.req.query("projectId") || "",
      c.req.query("token") || "",
    );
    if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);
    c.set("connectorProjectId", auth.projectId);
    await next();
  },
  upgradeWebSocket((c) => {
    const projectId = String(c.get("connectorProjectId") ?? c.req.query("projectId") ?? "");
    let registered = false;
    return {
      onMessage(event, ws) {
        const raw = String(event.data);
        if (!registered) {
          if (!isConnectorHello(raw)) {
            ws.close(4002, "protocol version mismatch");
            return;
          }
          connectorRegistry.register(projectId, ws);
          registered = true;
          return;
        }
        connectorRegistry.handleMessage(projectId, ws, raw);
      },
      onClose(_event, ws) {
        if (registered) connectorRegistry.handleClose(projectId, ws);
      },
    };
  }),
);

app.route("/open", createOpenRoutes(store, databasePath));
const authLimiter = new AuthRateLimiter();
app.route("/admin/api", createAdminRoutes(store, userStore, members, invitations, { signupDisabled, authLimiter, clientAddressHeader, pileUrl: process.env.PILE_URL }));
app.route("/admin/invite", createInviteRoutes(store, invitations));
app.route("/viewer", createViewerRoutes(store, userStore, members, { authLimiter, clientAddressHeader }));
app.route("/demo", createDemoRoutes(demoStore, { publicOrigin, config: demoConfig, clientAddressHeader }));

const adminDir = join(repoRoot, "packages/admin");
const toolbarDir = join(repoRoot, "packages/toolbar");
// The landing page is an Astro site in landing/; this serves its build.
const landingDir = join(repoRoot, "landing/dist");
const sampleDir = join(repoRoot, "packages/sample");
const sampleConfigFile = sampleConfigPath(databasePath);

app.use(
  "/admin/*",
  serveStatic({
    root: adminDir,
    rewriteRequestPath: (path) => path.replace(/^\/admin\/?/, "") || "index.html",
  }),
);
app.get("/admin", (c) => c.redirect("/admin/"));
// Toolbar assets are content-hashed: relative imports carry `?v=<hash>`, so
// their URLs are immutable and cached hard. The entry point itself is served
// with `no-store`, so a deploy reaches hosts without waiting out a cache.
const toolbarAssets = createToolbarAssets(toolbarDir);
function serveToolbar(c: Context, name: string) {
  const source = toolbarAssets.read(name);
  if (source === null) return c.notFound();
  const etag = `"${toolbarAssets.hash}:${name}"`;
  const versioned = c.req.query("v") === toolbarAssets.hash;
  // The un-versioned entry must never be held by a browser or a CDN; the
  // hashed modules are immutable and cached hard.
  const cacheControl = versioned ? "public, max-age=31536000, immutable" : "no-store";
  const headers: Record<string, string> = {
    "Content-Type": toolbarContentType(name),
    "Cache-Control": cacheControl,
    ETag: etag,
    // The toolbar is public code injected cross-origin by a dashboard, loaded
    // as a module script (always a CORS request). No credentials ride on it.
    "Access-Control-Allow-Origin": "*",
  };
  if (c.req.header("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(toolbarAssets.transform(name, source), { headers });
}
app.get("/toolbar.js", (c) => serveToolbar(c, "toolbar.js"));
app.get("/toolbar.css", (c) => serveToolbar(c, "toolbar.css"));
app.get("/toolbar", (c) => serveToolbar(c, "toolbar.js"));
app.get("/toolbar/:file", (c) => serveToolbar(c, c.req.param("file")));

app.get("/sample", (c) => c.redirect("/sample/"));
app.get("/sample/", serveStatic({ root: sampleDir, path: "index.html" }));
app.get("/sample/sample.css", serveStatic({ root: sampleDir, path: "sample.css" }));
app.get("/sample/sample.js", serveStatic({ root: sampleDir, path: "sample.js" }));
app.get("/sample/config.json", (c) => {
  const config = readSampleConfig(sampleConfigFile, isProduction);
  if (!config) return c.json({ error: "Sample config unavailable" }, 503);
  const { target } = demoConfig;
  return c.json({
    ...config,
    // What a visitor may know about the demo's change request: its public page.
    demo: target && {
      changeRequestId: target.changeRequestId,
      changeRequestUrl: createProvider(target.project).changeRequestUrl(target.changeRequestId),
    },
  });
});

// Everything no route above claims comes from the landing build: /, /brand/,
// /og-image.png, the icons and sitemap. A directory path serves its
// index.html; anything else missing gets the site's 404 page.
app.use(
  "*",
  serveStatic({
    root: landingDir,
    rewriteRequestPath: (path) => (path.endsWith("/") ? `${path}index.html` : path),
  }),
);
app.notFound((c) => {
  try {
    return c.html(readFileSync(join(landingDir, "404.html"), "utf8"), 404);
  } catch {
    return c.text("Not found", 404);
  }
});

console.log(`Slopkit Roast API listening on http://localhost:${port}`);
console.log(`Landing:  http://localhost:${port}/`);
console.log(`Admin UI: http://localhost:${port}/admin/`);
console.log(`Sample:   http://localhost:${port}/sample/`);
console.log(formatGitLabOAuthStartupLog(publicOrigin));
console.log(
  `Demo:     ${demoConfig.target ? "posts to its change request" : "off (set DEMO_* to enable)"}, SlopKit sign-in ${demoConfig.slopkitAccount ? "on" : "off"}`,
);

const server = serve({ fetch: app.fetch, port });
nodeWebSocket.injectWebSocket(server);

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Slopkit Roast shutting down (${signal})`);
  server.close(() => {
    try {
      reviewStore.close();
      userStore.close();
      members.close();
      invitations.close();
      sitePages.close();
      uploads.close();
      store.close();
      demoStore.close();
      closeAdminSessions();
    } finally {
      process.exit(0);
    }
  });
  setTimeout(() => process.exit(0), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
