import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createAdminRoutes } from "./routes/admin.js";
import { createReviewRoutes } from "./routes/review.js";
import { ProjectStore } from "./projects.js";
import { UserStore } from "./users.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "../../..");

const port = Number(process.env.PORT || 8787);
const databasePath = process.env.DATABASE_PATH || join(repoRoot, "data", "viber-review.db");
const adminPassword = process.env.ADMIN_PASSWORD || "changeme";
const encryptionKey = process.env.ADMIN_ENCRYPTION_KEY || "dev-encryption-key-change-me";
const signupDisabled = process.env.SIGNUP_DISABLED === "true";

mkdirSync(dirname(databasePath), { recursive: true });

const store = new ProjectStore(databasePath, encryptionKey);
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

app.get("/health", (c) => c.json({ ok: true, service: "viber-review" }));

app.route("/v1", createReviewRoutes(store));
app.route("/admin/api", createAdminRoutes(store, userStore, { adminPassword, signupDisabled }));

const adminDir = join(repoRoot, "packages/admin");
const toolbarDir = join(repoRoot, "packages/toolbar");
const landingDir = join(repoRoot, "packages/landing");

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
app.get("/toolbar.js", serveStatic({ root: toolbarDir, path: "toolbar.js" }));
app.get("/toolbar.css", serveStatic({ root: toolbarDir, path: "toolbar.css" }));

console.log(`Viber Review API listening on http://localhost:${port}`);
console.log(`Landing:  http://localhost:${port}/`);
console.log(`Admin UI: http://localhost:${port}/admin/`);

serve({ fetch: app.fetch, port });
