import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdminRoutes } from "./admin.js";
import { createAdminSession, SESSION_COOKIE } from "../admin-auth.js";
import { Invitations } from "../invitations.js";
import { ProjectMembers } from "../members.js";
import { ProjectStore } from "../projects.js";
import { UserStore } from "../users.js";

const KEY = "test-encryption-key";
const BASE = "http://roast.test";

interface Fixture {
  app: ReturnType<typeof createAdminRoutes>;
  store: ProjectStore;
  userStore: UserStore;
  members: ProjectMembers;
  invitations: Invitations;
}

function makeFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "roast-admin-members-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const userStore = new UserStore(path);
  const members = new ProjectMembers(path);
  const invitations = new Invitations(path, members);
  const app = createAdminRoutes(store, userStore, members, invitations);
  return { app, store, userStore, members, invitations };
}

function sessionFor(userId: string) {
  return { Cookie: `${SESSION_COOKIE}=${createAdminSession(userId)}` };
}

async function seedSite(fixture: Fixture, ownerId: string) {
  const site = fixture.store.createSite(
    {
      id: "quickpage",
      allowedOrigins: [],
      siteTokenHash: "hash",
      config: { name: "Quickpage" },
    },
    ownerId,
  );
  const user = await fixture.userStore.create({
    email: `${ownerId}@example.com`,
    name: ownerId,
    password: "password123",
  });
  return { site, user };
}

function invitationTokenFromUrl(url: string): string {
  const match = /\/admin\/invite\/([^/]+)$/.exec(url);
  assert.ok(match, `no token in url ${url}`);
  return match![1];
}

test("an admin creates an invitation that accepts into membership", async () => {
  const fixture = makeFixture();
  await seedSite(fixture, "owner-1");

  const created = await fixture.app.request(`${BASE}/projects/quickpage/invitations`, {
    method: "POST",
    headers: { ...sessionFor("owner-1"), "Content-Type": "application/json" },
    body: JSON.stringify({ role: "commenter" }),
  });
  assert.equal(created.status, 200);
  const url = ((await created.json()) as { url: string }).url;

  const invitee = await fixture.userStore.create({
    email: "invitee@example.com",
    name: "Invitee",
    password: "password123",
  });
  const accepted = await fixture.app.request(
    `${BASE}/invitations/${invitationTokenFromUrl(url)}/accept`,
    { method: "POST", headers: sessionFor(invitee.id) },
  );
  assert.equal(accepted.status, 200);
  assert.equal(fixture.members.get("quickpage", invitee.id), "commenter");
});

test("a non-admin cannot create invitations or list members", async () => {
  const fixture = makeFixture();
  await seedSite(fixture, "owner-1");
  const commenter = await fixture.userStore.create({
    email: "commenter@example.com",
    name: "Commenter",
    password: "password123",
  });
  fixture.members.add("quickpage", commenter.id, "commenter");

  const create = await fixture.app.request(`${BASE}/projects/quickpage/invitations`, {
    method: "POST",
    headers: { ...sessionFor(commenter.id), "Content-Type": "application/json" },
    body: JSON.stringify({ role: "commenter" }),
  });
  assert.equal(create.status, 403);

  const list = await fixture.app.request(`${BASE}/projects/quickpage/members`, {
    headers: sessionFor(commenter.id),
  });
  assert.equal(list.status, 403);
});

test("an invalid role is rejected", async () => {
  const fixture = makeFixture();
  await seedSite(fixture, "owner-1");

  const created = await fixture.app.request(`${BASE}/projects/quickpage/invitations`, {
    method: "POST",
    headers: { ...sessionFor("owner-1"), "Content-Type": "application/json" },
    body: JSON.stringify({ role: "moderator" }),
  });
  assert.equal(created.status, 400);
});

test("list and remove members", async () => {
  const fixture = makeFixture();
  await seedSite(fixture, "owner-1");
  const commenter = await fixture.userStore.create({
    email: "commenter@example.com",
    name: "Commenter",
    password: "password123",
  });
  fixture.members.add("quickpage", commenter.id, "commenter");

  const list = await fixture.app.request(`${BASE}/projects/quickpage/members`, {
    headers: sessionFor("owner-1"),
  });
  assert.equal(list.status, 200);
  const members = ((await list.json()) as { members: Array<{ userId: string; role: string }> }).members;
  assert.ok(members.some((m) => m.userId === commenter.id && m.role === "commenter"));
  assert.ok(members.some((m) => m.userId === "owner-1" && m.role === "admin"));

  const removed = await fixture.app.request(
    `${BASE}/projects/quickpage/members/${commenter.id}`,
    { method: "DELETE", headers: sessionFor("owner-1") },
  );
  assert.equal(removed.status, 200);
  assert.equal(fixture.members.get("quickpage", commenter.id), null);
});

test("an admin cannot remove the last admin", async () => {
  const fixture = makeFixture();
  await seedSite(fixture, "owner-1");

  // The owner is the only admin; removing them is refused.
  const removed = await fixture.app.request(`${BASE}/projects/quickpage/members/owner-1`, {
    method: "DELETE",
    headers: sessionFor("owner-1"),
  });
  assert.equal(removed.status, 400);
  assert.equal(fixture.members.get("quickpage", "owner-1"), "admin");
});

test("accepting a used invitation returns 409", async () => {
  const fixture = makeFixture();
  await seedSite(fixture, "owner-1");

  const created = await fixture.app.request(`${BASE}/projects/quickpage/invitations`, {
    method: "POST",
    headers: { ...sessionFor("owner-1"), "Content-Type": "application/json" },
    body: JSON.stringify({ role: "commenter" }),
  });
  const url = ((await created.json()) as { url: string }).url;
  const token = invitationTokenFromUrl(url);

  const alice = await fixture.userStore.create({
    email: "alice@example.com",
    name: "Alice",
    password: "password123",
  });
  const bob = await fixture.userStore.create({
    email: "bob@example.com",
    name: "Bob",
    password: "password123",
  });

  const first = await fixture.app.request(`${BASE}/invitations/${token}/accept`, {
    method: "POST",
    headers: sessionFor(alice.id),
  });
  assert.equal(first.status, 200);

  const second = await fixture.app.request(`${BASE}/invitations/${token}/accept`, {
    method: "POST",
    headers: sessionFor(bob.id),
  });
  assert.equal(second.status, 409);
});
