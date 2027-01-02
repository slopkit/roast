import { serveStatic } from "@hono/node-server/serve-static";
import type { Hono } from "hono";

/** Serves the admin page and its files from `root` under `/admin/`. */
export function mountAdminPage(app: Hono, root: string): void {
  // First, because `/admin/*` matches `/admin` too. Without the slash the page
  // would look for admin.js and admin.css at the site root.
  app.get("/admin", (c) => c.redirect("/admin/"));
  app.use(
    "/admin/*",
    serveStatic({
      root,
      rewriteRequestPath: (path) => path.replace(/^\/admin\/?/, "") || "index.html",
    }),
  );
}
