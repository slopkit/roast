import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
// @ts-expect-error the toolbar is plain JS outside this package's tsconfig rootDir
import { createSiteApiClient } from "../../../toolbar/api.js";
// @ts-expect-error the toolbar is plain JS outside this package's tsconfig rootDir
import { clearViewerToken, getViewerToken, setViewerToken } from "../../../toolbar/state.js";

function read(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../toolbar/${name}`, import.meta.url)), "utf8");
}

const toolbar = read("toolbar.js");
const pageShell = read("page-shell.js");
const apiSource = read("api.js");
const stateSource = read("state.js");

interface FakeCall {
  url: string;
  init?: Record<string, unknown>;
}

function fakeFetch(json: unknown, ok = true, status = 200) {
  const calls: FakeCall[] = [];
  const fn = async (url: string | URL, init?: Record<string, unknown>) => {
    calls.push({ url: String(url), init });
    return {
      ok,
      status,
      async json() {
        return json;
      },
    } as unknown as Response;
  };
  return { fn, calls };
}

describe("page mode bootstrap", () => {
  test("routes data-mode=page to the page shell and leaves direct and review modes intact", () => {
    assert.match(toolbar, /bootstrapPageShell/);
    assert.match(toolbar, /readPageConfig/);
    assert.match(toolbar, /"page"/);
    assert.match(toolbar, /bootstrapDirectShell/);
    assert.match(toolbar, /bootstrapReviewShell/);
  });

  test("page shell reads the stable data attributes", () => {
    assert.match(pageShell, /ds\.roastUrl/);
    assert.match(pageShell, /ds\.siteId/);
    assert.match(pageShell, /ds\.pagePath/);
    assert.match(pageShell, /readPageConfig/);
  });

  test("page shell isolates its chrome in a shadow root", () => {
    assert.match(pageShell, /attachShadow/);
  });

  test("sign-in opens the viewer login popup and accepts the roast-viewer message", () => {
    assert.match(pageShell, /viewer\/login\?site=/);
    assert.match(pageShell, /roast-viewer/);
    assert.match(pageShell, /window\.open/);
    assert.match(pageShell, /addEventListener\("message"/);
  });

  test("the viewer token is held in memory only, never in storage", () => {
    assert.doesNotMatch(pageShell, /localStorage|sessionStorage/);
    assert.match(pageShell, /setViewerToken/);
    assert.match(pageShell, /getViewerToken/);
  });

  test("the dock is read-only without a token", () => {
    assert.match(pageShell, /getViewerToken/);
    assert.match(pageShell, /disabled/);
  });

  test("setPage reloads the thread list for the new path", () => {
    assert.match(pageShell, /setPage/);
    assert.match(pageShell, /listThreads/);
    assert.match(pageShell, /config\.pagePath/);
  });

  test("threads show the author role badge, time and attachments", () => {
    assert.match(pageShell, /authorRole/);
    assert.match(pageShell, /role-agent/);
    assert.match(pageShell, /createdAt|formatTime/);
    assert.match(pageShell, /attachments/);
  });

  test("an @ in the composer suggests @author", () => {
    assert.match(pageShell, /@author/);
    assert.match(pageShell, /mention/);
  });

  test("the API client and state carry the site methods and the memory token", () => {
    assert.match(apiSource, /createSiteApiClient/);
    assert.match(apiSource, /\/v1\/sites\//);
    assert.match(stateSource, /setViewerToken/);
    assert.match(stateSource, /getViewerToken/);
    assert.match(stateSource, /clearViewerToken/);
  });
});

describe("createSiteApiClient", () => {
  const config = { roastUrl: "https://roast.example.com/", siteId: "quickpage" };
  const original = globalThis.fetch;

  test("listThreads fetches the public threads route for a page path", async () => {
    const { fn, calls } = fakeFetch({ threads: [] });
    globalThis.fetch = fn as typeof fetch;
    try {
      const api = createSiteApiClient(config);
      await api.listThreads("/p/2026-11-24/weekly");
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      "https://roast.example.com/v1/sites/quickpage/threads?path=%2Fp%2F2026-11-24%2Fweekly",
    );
    assert.equal(calls[0].init?.method, "GET");
    assert.equal((calls[0].init?.headers as Record<string, string> | undefined)?.Authorization, undefined);
  });

  test("addComment posts JSON with the bearer token and upload ids", async () => {
    const { fn, calls } = fakeFetch({ comment: {}, thread: {} });
    globalThis.fetch = fn as typeof fetch;
    try {
      const api = createSiteApiClient(config, { getToken: () => "viewer-token" });
      await api.addComment({
        pagePath: "/",
        body: "hello",
        parentCommentId: "c-1",
        uploadIds: ["up-1"],
      });
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(calls[0].url, "https://roast.example.com/v1/sites/quickpage/comments");
    assert.equal(calls[0].init?.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].init?.body as string), {
      pagePath: "/",
      body: "hello",
      parentCommentId: "c-1",
      uploadIds: ["up-1"],
    });
    assert.equal(
      (calls[0].init?.headers as Record<string, string> | undefined)?.Authorization,
      "Bearer viewer-token",
    );
  });

  test("resolveThread and reopenThread hit the right routes", async () => {
    const { fn, calls } = fakeFetch({ thread: {} });
    globalThis.fetch = fn as typeof fetch;
    try {
      const api = createSiteApiClient(config, { getToken: () => "tok" });
      await api.resolveThread("t-1");
      await api.reopenThread("t-1");
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(calls[0].url, "https://roast.example.com/v1/sites/quickpage/threads/t-1/resolve");
    assert.equal(calls[0].init?.method, "POST");
    assert.equal(calls[1].url, "https://roast.example.com/v1/sites/quickpage/threads/t-1/reopen");
    assert.equal(calls[1].init?.method, "POST");
  });

  test("upload sends the file as multipart with the bearer token", async () => {
    const { fn, calls } = fakeFetch({ id: "up-1", url: "/v1/sites/quickpage/uploads/up-1" }, true, 201);
    globalThis.fetch = fn as typeof fetch;
    try {
      const api = createSiteApiClient(config, { getToken: () => "tok" });
      const file = new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" });
      await api.upload(file);
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(calls[0].url, "https://roast.example.com/v1/sites/quickpage/uploads");
    assert.equal(calls[0].init?.method, "POST");
    assert.equal(
      (calls[0].init?.headers as Record<string, string> | undefined)?.Authorization,
      "Bearer tok",
    );
    const form = calls[0].init?.body as FormData;
    assert.ok(form instanceof FormData);
    assert.ok(form.get("file") instanceof File);
  });

  test("a non-ok response throws with the server error", async () => {
    const { fn } = fakeFetch({ error: "Forbidden" }, false, 403);
    globalThis.fetch = fn as typeof fetch;
    try {
      const api = createSiteApiClient(config, { getToken: () => "tok" });
      await assert.rejects(() => api.me(), /Forbidden/);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("viewer token memory", () => {
  test("is held in module memory and clears", () => {
    clearViewerToken();
    assert.equal(getViewerToken(), "");
    setViewerToken("abc");
    assert.equal(getViewerToken(), "abc");
    clearViewerToken();
    assert.equal(getViewerToken(), "");
  });

  test("state never routes the token through storage helpers", () => {
    // The token helpers are module-scoped and defined before the storage
    // helpers, and never reference storage in that span.
    const beforeStorage = stateSource.slice(0, stateSource.indexOf("storageKeys"));
    assert.match(beforeStorage, /let viewerToken = "";/);
    assert.doesNotMatch(beforeStorage, /localStorage|sessionStorage/);
  });
});
