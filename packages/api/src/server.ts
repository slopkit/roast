import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeWebSocket } from "@hono/node-ws";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { RigAcpClient } from "@slopkit/roast-providers";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createAcpRoutes, handleReviewWsMessage } from "./routes/acp.js";
import { createAdminRoutes } from "./routes/admin.js";
import { createOpenRoutes } from "./routes/open.js";
import { createReviewRoutes } from "./routes/review.js";
import {
  authorizeChangeRequest,
  getBearerToken,
  jsonResponse,
  resolveReviewContext,
} from "./review-auth.js";
import { ReviewStore } from "./reviews.js";
import { ensureSampleProject, sampleConfigPath } from "./ensure-sample.js";
import { formatGitLabOAuthStartupLog } from "./gitlab-oauth.js";
import { ProjectStore } from "./projects.js";
import { createAcpRuntime } from "./services/acp.js";
import { createReviewHub } from "./services/review-hub.js";
import { UserStore } from "./users.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "../../..");

const isProduction = process.env.NODE_ENV === "production";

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

mkdirSync(dirname(databasePath), { recursive: true });

const store = new ProjectStore(databasePath, encryptionKey);
const reviewStore = new ReviewStore(databasePath);
const userStore = new UserStore(databasePath);

ensureSampleProject(store, { databasePath, publicOrigin });

const hub = createReviewHub();
const acpRuntime = createAcpRuntime({
  reviewStore,
  hub,
  clientFor: (settings) => new RigAcpClient(settings),
});

const app = new Hono();
const { upgradeWebSocket, injectWebSocket } = createNodeWebSocket({ app });

app.use(
  "/v1/*",
  cors({
    origin: (origin) => {
      if (!origin) {
        return "*";
      }
      return origin;
    },
    allowHeaders: ["Authorization", "Content-Type"],
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  }),
);

app.get("/health", (c) => c.json({ ok: true, service: "slopkit-roast" }));

app.route("/v1", createReviewRoutes(store, reviewStore, { runtime: acpRuntime }));
app.route("/v1", createAcpRoutes({ store, reviewStore, hub, runtime: acpRuntime }));

// The WS URL carries `?projectId=<remote project id>&t=<token>`; the project id
// is required to resolve the review secret before verifying the token.
app.get(
  "/v1/reviews/:id/ws",
  async (c, next) => {
    const token = c.req.query("t") || getBearerToken(c);
    const ctx = resolveReviewContext(store, c.req.query("projectId") || "", token);
    if ("error" in ctx) return jsonResponse({ error: ctx.error }, ctx.status);
    const review = reviewStore.getReview(c.req.param("id") ?? "");
    if (!review || review.projectId !== ctx.project.id) {
      return jsonResponse({ error: "Review not found" }, 404);
    }
    const authz = authorizeChangeRequest(ctx.auth, ctx.project, review.changeRequestId);
    if (!authz.ok) return jsonResponse({ error: authz.error }, authz.status);
    await next();
  },
  upgradeWebSocket((c) => {
    const reviewId = c.req.param("id") ?? "";
    let unsubscribe: (() => void) | null = null;
    return {
      onOpen(_event, ws) {
        unsubscribe = hub.subscribe(reviewId, (message) => {
          ws.send(JSON.stringify(message));
        });
        for (const event of reviewStore.listSessionEvents(reviewId)) {
          ws.send(JSON.stringify({ type: "event", event }));
        }
      },
      onMessage(event, ws) {
        handleReviewWsMessage(
          { store, reviewStore, hub, runtime: acpRuntime },
          reviewId,
          ws,
          String(event.data),
        );
      },
      onClose() {
        unsubscribe?.();
        unsubscribe = null;
      },
    };
  }),
);

app.route("/open", createOpenRoutes(store, databasePath));
app.route("/admin/api", createAdminRoutes(store, userStore, { signupDisabled }));

const adminDir = join(repoRoot, "packages/admin");
const toolbarDir = join(repoRoot, "packages/toolbar");
const landingDir = join(repoRoot, "packages/landing");
const sampleDir = join(repoRoot, "packages/sample");
const sampleConfigFile = sampleConfigPath(databasePath);

app.get("/", serveStatic({ root: landingDir, path: "index.html" }));
app.use(
  "/landing/*",
  serveStatic({
    root: landingDir,
    rewriteRequestPath: (path) => path.replace(/^\/landing\/?/, "") || "index.html",
  }),
);
app.get("/landing.css", serveStatic({ root: landingDir, path: "landing.css" }));
app.get("/landing.js", serveStatic({ root: landingDir, path: "landing.js" }));
app.get("/og-image.png", serveStatic({ root: landingDir, path: "og-image.png" }));

app.use(
  "/admin/*",
  serveStatic({
    root: adminDir,
    rewriteRequestPath: (path) => path.replace(/^\/admin\/?/, "") || "index.html",
  }),
);
app.get("/admin", (c) => c.redirect("/admin/"));
app.use(
  "/toolbar/*",
  serveStatic({
    root: toolbarDir,
    rewriteRequestPath: (path) => path.replace(/^\/toolbar\/?/, "") || "toolbar.js",
  }),
);
app.get("/toolbar.js", (c) => c.redirect("/toolbar/toolbar.js"));
app.get("/toolbar.css", serveStatic({ root: toolbarDir, path: "toolbar.css" }));

app.get("/sample", (c) => c.redirect("/sample/"));
app.get("/sample/", serveStatic({ root: sampleDir, path: "index.html" }));
app.get("/sample/sample.css", serveStatic({ root: sampleDir, path: "sample.css" }));
app.get("/sample/sample.js", serveStatic({ root: sampleDir, path: "sample.js" }));
app.get("/sample/config.json", (c) => {
  try {
    const config = readFileSync(sampleConfigFile, "utf8");
    return c.json(JSON.parse(config));
  } catch {
    return c.json({ error: "Sample config unavailable" }, 503);
  }
});

console.log(`Slopkit Roast API listening on http://localhost:${port}`);
console.log(`Landing:  http://localhost:${port}/`);
console.log(`Admin UI: http://localhost:${port}/admin/`);
console.log(`Sample:   http://localhost:${port}/sample/`);
console.log(formatGitLabOAuthStartupLog(publicOrigin));

const server = serve({ fetch: app.fetch, port });
injectWebSocket(server);
