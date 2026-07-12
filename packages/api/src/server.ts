import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createAdminRoutes } from "./routes/admin.js";
import { createOpenRoutes } from "./routes/open.js";
import { createReviewRoutes } from "./routes/review.js";
import { DraftStore } from "./drafts.js";
import { formatGitLabOAuthStartupLog } from "./gitlab-oauth.js";
import { ProjectStore } from "./projects.js";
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
const adminPassword = isProduction
  ? (process.env.ADMIN_PASSWORD?.trim() ?? "")
  : (process.env.ADMIN_PASSWORD || "changeme");
const encryptionKey = requireEnv(
  "ADMIN_ENCRYPTION_KEY",
  process.env.ADMIN_ENCRYPTION_KEY,
  "dev-encryption-key-change-me",
);
const signupDisabled = process.env.SIGNUP_DISABLED === "true";

mkdirSync(dirname(databasePath), { recursive: true });

const store = new ProjectStore(databasePath, encryptionKey);
const draftStore = new DraftStore(databasePath);
const userStore = new UserStore(databasePath);
const app = new Hono();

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

app.route("/v1", createReviewRoutes(store, draftStore));
app.route("/open", createOpenRoutes(store, repoRoot));
app.route("/admin/api", createAdminRoutes(store, userStore, { adminPassword, signupDisabled }));

const adminDir = join(repoRoot, "packages/admin");
const toolbarDir = join(repoRoot, "packages/toolbar");
const landingDir = join(repoRoot, "packages/landing");
const sampleDir = join(repoRoot, "packages/sample");
const sampleConfigPath = join(repoRoot, "data", "sample-config.json");

function sampleEnabled() {
  return process.env.NODE_ENV !== "production" || process.env.ENABLE_SAMPLE === "true";
}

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
  if (!sampleEnabled()) {
    return c.json({ error: "Sample page disabled in production" }, 404);
  }
  try {
    const config = readFileSync(sampleConfigPath, "utf8");
    return c.json(JSON.parse(config));
  } catch {
    return c.json({ error: "Run npm run sample:seed first" }, 503);
  }
});

console.log(`Slopkit Roast API listening on http://localhost:${port}`);
console.log(`Landing:  http://localhost:${port}/`);
console.log(`Admin UI: http://localhost:${port}/admin/`);
console.log(formatGitLabOAuthStartupLog(publicOrigin));
if (sampleEnabled()) {
  console.log(`Sample:   http://localhost:${port}/sample/`);
}

serve({ fetch: app.fetch, port });
