import assert from "node:assert/strict";
import { When, Then, type Context } from "@slopkit/hunt";

interface AdminModule {
  file: string;
  status: number;
  source: string;
}

interface AdminPageState {
  version: string;
  base: string;
  modules: AdminModule[];
  imports: { file: string; specifier: string }[];
}

function baseUrl(): string {
  const url = process.env.HUNT_BASE_URL?.trim();
  if (!url) {
    throw new Error("HUNT_BASE_URL is not set");
  }
  return url.replace(/\/$/, "");
}

function pageOf(ctx: Context): AdminPageState {
  return ctx.state.adminPage as AdminPageState;
}

When("a visitor opens the admin page", async (ctx) => {
  const base = baseUrl();
  const response = await ctx.fetch(`${base}/admin/`);
  assert.equal(response.status, 200, "the admin page was not served");
  const html = await response.text();
  const script = /<script type="module" src="admin\.js\?v=(\d+)"><\/script>/.exec(html);
  assert.ok(script, "the admin page has no versioned admin.js module script");

  const version = script[1];
  const modules: AdminModule[] = [];
  const imports: { file: string; specifier: string }[] = [];
  const seen = new Set<string>();
  const queue = [`${base}/admin/admin.js?v=${version}`];

  while (queue.length > 0) {
    const url = queue.shift()!;
    const file = new URL(url).pathname.replace(/^\/admin\//, "");
    if (seen.has(file)) continue;
    seen.add(file);
    const moduleResponse = await ctx.fetch(url);
    const source = await moduleResponse.text();
    modules.push({ file, status: moduleResponse.status, source });
    if (moduleResponse.status !== 200) continue;
    for (const [, specifier] of source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']+)["']/g)) {
      imports.push({ file, specifier });
      const target = specifier.replace(/^\.\//, "");
      queue.push(`${base}/admin/${target}`);
    }
  }

  ctx.state.adminPage = { version, base, modules, imports };
});

Then("the admin page script and every module it imports carry the same version", (ctx) => {
  const page = pageOf(ctx);
  assert.ok(page.imports.length > 0, "the admin entry imports no concern modules");
  assert.ok(page.modules.length > 1, "the admin entry reached no concern modules");
  for (const { file, specifier } of page.imports) {
    const match = /^\.\/[\w.-]+\.js\?v=(\d+)$/.exec(specifier);
    assert.ok(match, `${file} imports ${specifier} without a numeric ?v=`);
    assert.equal(match[1], page.version, `${file} imports ${specifier}, not admin.js?v=${page.version}`);
  }
});

Then("every admin module the page loads answers 200", (ctx) => {
  const page = pageOf(ctx);
  for (const { file, status } of page.modules) {
    assert.equal(status, 200, `/admin/${file} answered ${status}`);
  }
});

Then("the admin page loads the module {string}", (ctx, name: string) => {
  const page = pageOf(ctx);
  assert.ok(
    page.modules.some((module) => module.file === name),
    `the admin page did not load /admin/${name}`,
  );
});
