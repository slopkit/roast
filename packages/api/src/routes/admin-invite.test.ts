import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createAdminRoutes, createInviteRoutes } from "./admin.js";
import { Invitations } from "../invitations.js";
import { ProjectMembers } from "../members.js";
import { ProjectStore } from "../projects.js";
import { UserStore } from "../users.js";

const KEY = "test-encryption-key";

function makeApp(signupDisabled = false) {
  const dir = mkdtempSync(join(tmpdir(), "roast-admin-invite-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const userStore = new UserStore(path);
  const members = new ProjectMembers(path);
  const invitations = new Invitations(path, members);

  const app = new Hono();
  app.route("/admin/api", createAdminRoutes(store, userStore, members, invitations, { signupDisabled }));
  app.route("/admin/invite", createInviteRoutes(store, invitations));
  return { app, store, userStore, members, invitations };
}

async function seedSite(fixture: ReturnType<typeof makeApp>) {
  const site = fixture.store.createSite(
    { id: "quickpage", allowedOrigins: [], siteTokenHash: "hash", config: { name: "Quickpage" } },
    "owner-1",
  );
  const invitation = fixture.invitations.createInvitation(site.id, "commenter", "owner-1");
  return { site, invitation };
}

test("the invite page shows the form for a valid token and none for a used one", async () => {
  const fixture = makeApp();
  const { invitation } = await seedSite(fixture);

  const valid = await fixture.app.request(`/admin/invite/${invitation.token}`);
  assert.equal(valid.status, 200);
  const validHtml = await valid.text();
  assert.ok(validHtml.includes('id="signin-form"'));
  assert.ok(validHtml.includes('id="signup-form"'));
  assert.ok(validHtml.includes("Join Quickpage"));

  // Consume the invitation, then the same token renders an error page.
  const member = await fixture.userStore.create({
    email: "member@example.com",
    name: "Member",
    password: "password123",
  });
  fixture.invitations.acceptInvitation(invitation.token, member.id);

  const used = await fixture.app.request(`/admin/invite/${invitation.token}`);
  assert.equal(used.status, 200);
  const usedHtml = await used.text();
  assert.equal(usedHtml.includes('id="signin-form"'), false);
  assert.ok(usedHtml.includes("Invitation unavailable"));
});

test("sign-up through a valid invitation works when signup is disabled", async () => {
  const fixture = makeApp(true);
  const { invitation } = await seedSite(fixture);

  const response = await fixture.app.request(
    `/admin/api/invitations/${invitation.token}/signup`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "newbie@example.com", name: "Newbie", password: "password123" }),
    },
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok: boolean; siteName: string };
  assert.equal(body.siteName, "Quickpage");

  const user = fixture.userStore.getByEmail("newbie@example.com");
  assert.ok(user);
  assert.equal(fixture.members.get("quickpage", user!.id), "commenter");
});

test("sign-up without an invitation still honors SIGNUP_DISABLED", async () => {
  const fixture = makeApp(true);
  await seedSite(fixture);

  const response = await fixture.app.request("/admin/api/signup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "outsider@example.com", password: "password123" }),
  });
  assert.equal(response.status, 403);
});

test("sign-in through a valid invitation adds the existing user as a member", async () => {
  const fixture = makeApp();
  const { invitation } = await seedSite(fixture);
  const user = await fixture.userStore.create({
    email: "existing@example.com",
    name: "Existing",
    password: "password123",
  });

  const response = await fixture.app.request(
    `/admin/api/invitations/${invitation.token}/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "existing@example.com", password: "password123" }),
    },
  );
  assert.equal(response.status, 200);
  assert.equal(fixture.members.get("quickpage", user.id), "commenter");
});

test("sign-in with a bad password through a valid invitation is refused", async () => {
  const fixture = makeApp();
  const { invitation } = await seedSite(fixture);
  await fixture.userStore.create({
    email: "existing@example.com",
    name: "Existing",
    password: "password123",
  });

  const response = await fixture.app.request(
    `/admin/api/invitations/${invitation.token}/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "existing@example.com", password: "wrong-password" }),
    },
  );
  assert.equal(response.status, 401);
});
