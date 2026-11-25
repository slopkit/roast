import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { ProjectMembers } from "./members.js";
import { ProjectStore } from "./projects.js";
import { ReviewStore } from "./reviews.js";
import { UserStore } from "./users.js";
import { createSiteToken } from "./site-tokens.js";
import { fetchRuntimeClient } from "./runtime-client.js";
import { Uploads } from "./uploads.js";
import { createSiteRoutes } from "./routes/sites.js";
import { SitePages, parseAuthorEmail } from "./site-pages.js";

test("parseAuthorEmail accepts a session id and hostname", () => {
  assert.deepEqual(parseAuthorEmail("abc-123@rig.example.com"), {
    sessionId: "abc-123",
    host: "rig.example.com",
  });
});

test("parseAuthorEmail accepts a host with a port", () => {
  assert.deepEqual(parseAuthorEmail("s@localhost:7443"), {
    sessionId: "s",
    host: "localhost:7443",
  });
});

test("parseAuthorEmail rejects a missing @", () => {
  assert.equal(parseAuthorEmail("no-at-sign"), null);
});

test("parseAuthorEmail rejects an empty or overlong session id", () => {
  assert.equal(parseAuthorEmail("@rig.example.com"), null);
  assert.equal(parseAuthorEmail(`${"a".repeat(65)}@rig.example.com`), null);
});

test("parseAuthorEmail rejects session ids with disallowed characters", () => {
  assert.equal(parseAuthorEmail("bad_char@rig.example.com"), null);
  assert.equal(parseAuthorEmail("bad space@rig.example.com"), null);
});

test("parseAuthorEmail rejects a malformed host", () => {
  assert.equal(parseAuthorEmail("s@"), null);
  assert.equal(parseAuthorEmail("s@host_with_underscore"), null);
  assert.equal(parseAuthorEmail("s@[::1]"), null);
});

test("parseAuthorEmail rejects a port above 65535", () => {
  assert.equal(parseAuthorEmail("s@rig.example.com:99999"), null);
});

test("SitePages.register wins first and returns the stored agent", () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-site-pages-"));
  const pages = new SitePages(join(dir, "test.db"));
  try {
    const first = pages.register({
      siteId: "quickpage",
      pagePath: "/p/a",
      sessionId: "sess-1",
      runtimeHost: "rig.example.com",
      agent: "echo",
      commitSha: "abc123",
    });
    assert.equal(first.registered, true);
    assert.equal(first.agent, "echo");

    const second = pages.register({
      siteId: "quickpage",
      pagePath: "/p/a",
      sessionId: "sess-2",
      runtimeHost: "rig.example.com",
      agent: "other",
      commitSha: "def456",
    });
    assert.equal(second.registered, false);
    assert.equal(second.agent, "echo");

    const row = pages.get("quickpage", "/p/a");
    assert.equal(row?.sessionId, "sess-1");
    assert.equal(row?.agent, "echo");
    assert.equal(row?.commitSha, "abc123");
  } finally {
    pages.close();
  }
});

test("SitePages stores null agent and separates sites and paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-site-pages-"));
  const pages = new SitePages(join(dir, "test.db"));
  try {
    pages.register({
      siteId: "quickpage",
      pagePath: "/p/b",
      sessionId: null,
      runtimeHost: null,
      agent: null,
      commitSha: null,
    });
    assert.equal(pages.get("quickpage", "/p/b")?.agent, null);
    assert.equal(pages.get("quickpage", "/p/other"), null);
    assert.equal(pages.get("other-site", "/p/b"), null);
  } finally {
    pages.close();
  }
});

// --- Route-level registration (R3.1), against a fake runtime server. ---

const KEY = "test-encryption-key";

interface FakeRuntime {
  url: string;
  requests: string[];
  close(): Promise<void>;
}

function startFakeRuntime(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<FakeRuntime> {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    handler(req, res);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () =>
          new Promise<void>((resolveClose) => server.close(() => resolveClose())),
      });
    });
  });
}

async function makeRegistrationApp(runtimeUrl?: string) {
  const dir = mkdtempSync(join(tmpdir(), "roast-pages-route-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const reviewStore = new ReviewStore(path);
  const members = new ProjectMembers(path);
  const userStore = new UserStore(path);
  const sitePages = new SitePages(path);
  const uploads = new Uploads(path);
  const { token: siteToken, hash } = createSiteToken();
  const config = runtimeUrl
    ? {
        name: "Quickpage",
        runtimes: [{ host: "rig.example.com", url: runtimeUrl, token: "runtime-secret" }],
      }
    : { name: "Quickpage" };
  store.createSite(
    { id: "quickpage", allowedOrigins: [], siteTokenHash: hash, config },
    "owner-1",
  );

  const app = new Hono();
  app.route(
    "/v1/sites",
    createSiteRoutes(store, reviewStore, members, userStore, {
      sitePages,
      runtimeClient: fetchRuntimeClient(),
      uploads,
      roastUrl: "https://roast.example",
    }),
  );
  return { app, siteToken };
}

async function postPages(
  app: Hono,
  body: unknown,
  token?: string,
): Promise<{ status: number; body: { registered?: boolean; agent?: string | null; error?: string } }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await app.request("/v1/sites/quickpage/pages", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as { registered?: boolean; agent?: string | null } };
}

test("POST /pages resolves the agent from a listed runtime", async () => {
  const runtime = await startFakeRuntime((req, res) => {
    if (req.url === "/v1/sessions/sess-1") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "sess-1", agent: "echo", status: "idle" }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
  const { app, siteToken } = await makeRegistrationApp(runtime.url);
  const result = await postPages(
    app,
    { pagePath: "/p/2026-11-24/weekly", authorEmail: "sess-1@rig.example.com", commit: "abc123" },
    siteToken,
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { registered: true, agent: "echo" });
  assert.ok(runtime.requests.includes("GET /v1/sessions/sess-1"));
  await runtime.close();
});

test("POST /pages stores null and never contacts an unlisted host", async () => {
  const runtime = await startFakeRuntime(() => {});
  const { app, siteToken } = await makeRegistrationApp(runtime.url);
  const result = await postPages(
    app,
    { pagePath: "/p/a", authorEmail: "sess-1@evil.example.com", commit: "abc" },
    siteToken,
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { registered: true, agent: null });
  assert.equal(runtime.requests.length, 0);
  await runtime.close();
});

test("POST /pages stores null for a malformed author email", async () => {
  const runtime = await startFakeRuntime(() => {});
  const { app, siteToken } = await makeRegistrationApp(runtime.url);
  const result = await postPages(
    app,
    { pagePath: "/p/a", authorEmail: "not-an-email", commit: "abc" },
    siteToken,
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { registered: true, agent: null });
  assert.equal(runtime.requests.length, 0);
  await runtime.close();
});

test("a second registration for a path does not overwrite", async () => {
  const runtime = await startFakeRuntime((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ id: "sess-1", agent: "echo", status: "idle" }));
  });
  const { app, siteToken } = await makeRegistrationApp(runtime.url);
  const first = await postPages(
    app,
    { pagePath: "/p/a", authorEmail: "sess-1@rig.example.com", commit: "abc" },
    siteToken,
  );
  const second = await postPages(
    app,
    { pagePath: "/p/a", authorEmail: "sess-2@rig.example.com", commit: "def" },
    siteToken,
  );
  assert.deepEqual(first.body, { registered: true, agent: "echo" });
  assert.deepEqual(second.body, { registered: false, agent: "echo" });
  await runtime.close();
});

test("POST /pages requires a valid site token", async () => {
  const runtime = await startFakeRuntime(() => {});
  const { app } = await makeRegistrationApp(runtime.url);
  const missing = await postPages(app, { pagePath: "/p/a", authorEmail: "sess-1@rig.example.com" });
  assert.equal(missing.status, 401);

  const wrong = await postPages(
    app,
    { pagePath: "/p/a", authorEmail: "sess-1@rig.example.com" },
    "wrong-token",
  );
  assert.equal(wrong.status, 401);

  const another = await postPages(
    app,
    { pagePath: "/p/a", authorEmail: "sess-1@rig.example.com" },
    createSiteToken().token,
  );
  assert.equal(another.status, 401);
  assert.equal(runtime.requests.length, 0);
  await runtime.close();
});
