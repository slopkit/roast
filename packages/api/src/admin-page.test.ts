import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { mountAdminPage } from "./admin-page.ts";

function adminApp(): Hono {
  const app = new Hono();
  mountAdminPage(app, fileURLToPath(new URL("../../admin", import.meta.url)));
  return app;
}

test("/admin leads to /admin/, where the page finds its files", async () => {
  const app = adminApp();

  const bare = await app.request("http://roast.test/admin");
  assert.equal(bare.status, 302);
  assert.equal(bare.headers.get("location"), "/admin/");

  const page = await app.request("http://roast.test/admin/");
  assert.equal(page.status, 200);
  const files = [...(await page.text()).matchAll(/(?:src|href)="(admin\.(?:js|css)\?v=\d+)"/g)];
  assert.equal(files.length, 2, "the page should load admin.js and admin.css");
  for (const [, file] of files) {
    const response = await app.request(new URL(file!, "http://roast.test/admin/"));
    assert.equal(response.status, 200, `${file} was not served`);
  }
});
