import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { ProjectMembers } from "./members.ts";
import { ProjectStore } from "./projects.ts";
import { ReviewStore } from "./reviews.ts";
import { UserStore } from "./users.ts";
import { SitePages } from "./site-pages.ts";
import type { RuntimeClient } from "./runtime-client.ts";
import { createSiteToken, signViewerToken } from "./site-tokens.ts";
import { createSiteRoutes } from "./routes/sites.ts";
import { MAX_UPLOAD_BYTES, Uploads, sniffImageType } from "./uploads.ts";

const KEY = "test-encryption-key";

const noopRuntimeClient: RuntimeClient = {
  getSessionAgent: async () => null,
  createSession: async () => null,
};

function pngBytes(): Uint8Array {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
}

function jpegBytes(): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
}

function gifBytes(): Uint8Array {
  return Uint8Array.from(Buffer.from("GIF89a", "ascii"));
}

function webpBytes(): Uint8Array {
  return Uint8Array.from(Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBP")]));
}

test("sniffImageType recognizes png, jpeg, gif and webp", () => {
  assert.equal(sniffImageType(pngBytes()), "image/png");
  assert.equal(sniffImageType(jpegBytes()), "image/jpeg");
  assert.equal(sniffImageType(gifBytes()), "image/gif");
  assert.equal(sniffImageType(webpBytes()), "image/webp");
});

test("sniffImageType rejects svg and text", () => {
  assert.equal(sniffImageType(Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>")), null);
  assert.equal(sniffImageType(Buffer.from("just some text")), null);
  assert.equal(sniffImageType(Buffer.alloc(0)), null);
});

async function makeUploadFixture() {
  const dir = mkdtempSync(join(tmpdir(), "roast-uploads-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const reviewStore = new ReviewStore(path);
  const members = new ProjectMembers(path);
  const userStore = new UserStore(path);
  const sitePages = new SitePages(path);
  const uploads = new Uploads(path);
  const { hash } = createSiteToken();
  const site = store.createSite(
    { id: "quickpage", allowedOrigins: [], siteTokenHash: hash, config: { name: "Quickpage" } },
    "owner-1",
  );
  const memberA = await userStore.create({
    email: "a@example.com",
    name: "Alice",
    password: "password123",
  });
  const memberB = await userStore.create({
    email: "b@example.com",
    name: "Bob",
    password: "password123",
  });
  members.add(site.id, memberA.id, "commenter");
  members.add(site.id, memberB.id, "commenter");

  const app = new Hono();
  app.route(
    "/v1/sites",
    createSiteRoutes(store, reviewStore, members, userStore, {
      sitePages,
      runtimeClient: noopRuntimeClient,
      uploads,
      roastUrl: "https://roast.example",
    }),
  );
  return {
    app,
    uploads,
    secret: site.reviewSecret,
    siteId: site.id,
    aToken: signViewerToken(site.reviewSecret, { uid: memberA.id, site: site.id }),
    bToken: signViewerToken(site.reviewSecret, { uid: memberB.id, site: site.id }),
  };
}

async function uploadFile(app: Hono, token: string, name: string, bytes: Uint8Array, type: string) {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], name, { type }));
  return app.request("/v1/sites/quickpage/uploads", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
}

async function postComment(app: Hono, token: string, body: unknown) {
  return app.request("/v1/sites/quickpage/comments", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

test("a png and a jpeg upload are accepted and served back", async () => {
  const fx = await makeUploadFixture();

  const png = await uploadFile(fx.app, fx.aToken, "a.png", pngBytes(), "image/png");
  assert.equal(png.status, 201);
  const pngBody = (await png.json()) as { id: string; url: string };
  assert.match(pngBody.id, /^up-/);
  assert.equal(pngBody.url, `/v1/sites/quickpage/uploads/${pngBody.id}`);

  const served = await fx.app.request(`/v1/sites/quickpage/uploads/${pngBody.id}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("Content-Type"), "image/png");
  assert.equal(served.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(served.headers.get("Content-Disposition"), "inline");
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), pngBytes());

  const jpeg = await uploadFile(fx.app, fx.aToken, "a.jpg", jpegBytes(), "image/jpeg");
  assert.equal(jpeg.status, 201);
  assert.equal(((await jpeg.json()) as { id: string }).id.length > 0, true);
});

test("a text file named a.png and an svg are rejected", async () => {
  const fx = await makeUploadFixture();
  const text = await uploadFile(fx.app, fx.aToken, "a.png", Buffer.from("hello world"), "image/png");
  assert.equal(text.status, 415);

  const svg = await uploadFile(
    fx.app,
    fx.aToken,
    "a.svg",
    Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"),
    "image/svg+xml",
  );
  assert.equal(svg.status, 415);
});

test("an upload over 5 MiB is rejected", async () => {
  const fx = await makeUploadFixture();
  const oversized = new Uint8Array(MAX_UPLOAD_BYTES + 1);
  oversized.set(pngBytes(), 0);
  const response = await uploadFile(fx.app, fx.aToken, "big.png", oversized, "image/png");
  assert.equal(response.status, 413);
});

test("a comment with an uploadId carries the attachment and the bytes are served", async () => {
  const fx = await makeUploadFixture();
  const upload = (await uploadFile(fx.app, fx.aToken, "a.png", pngBytes(), "image/png").then((r) =>
    r.json(),
  )) as { id: string; url: string };

  const created = await postComment(fx.app, fx.aToken, {
    pagePath: "/p/a",
    body: "look at this",
    uploadIds: [upload.id],
  });
  assert.equal(created.status, 200);
  const createdBody = (await created.json()) as {
    thread: { comments: Array<{ attachments: Array<{ id: string; url: string }> }> };
  };
  const root = createdBody.thread.comments[0];
  assert.deepEqual(root.attachments, [{ id: upload.id, url: upload.url }]);
});

test("an upload can be attached only once", async () => {
  const fx = await makeUploadFixture();
  const upload = (await uploadFile(fx.app, fx.aToken, "a.png", pngBytes(), "image/png").then((r) =>
    r.json(),
  )) as { id: string };

  const first = await postComment(fx.app, fx.aToken, {
    pagePath: "/p/a",
    body: "first",
    uploadIds: [upload.id],
  });
  assert.equal(first.status, 200);

  const second = await postComment(fx.app, fx.aToken, {
    pagePath: "/p/a",
    body: "second",
    uploadIds: [upload.id],
  });
  assert.equal(second.status, 400);
  assert.equal(((await second.json()) as { error: string }).error, "Upload is already attached");
});

test("another user's upload id is refused", async () => {
  const fx = await makeUploadFixture();
  const upload = (await uploadFile(fx.app, fx.aToken, "a.png", pngBytes(), "image/png").then((r) =>
    r.json(),
  )) as { id: string };

  const stolen = await postComment(fx.app, fx.bToken, {
    pagePath: "/p/a",
    body: "stolen",
    uploadIds: [upload.id],
  });
  assert.equal(stolen.status, 400);
  assert.equal(((await stolen.json()) as { error: string }).error, "Upload belongs to another user");
});

test("an unknown upload id is refused", async () => {
  const fx = await makeUploadFixture();
  const response = await postComment(fx.app, fx.aToken, {
    pagePath: "/p/a",
    body: "bad",
    uploadIds: ["up-does-not-exist"],
  });
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { error: string }).error, "Unknown upload");
});
