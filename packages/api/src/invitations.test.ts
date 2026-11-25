import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Invitations, InvitationError, INVITATION_TTL_MS } from "./invitations.js";
import { ProjectMembers } from "./members.js";
import { ProjectStore } from "./projects.js";
import { UserStore } from "./users.js";

const KEY = "test-encryption-key";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "roast-invitations-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const userStore = new UserStore(path);
  const members = new ProjectMembers(path);
  const invitations = new Invitations(path, members);
  return { store, userStore, members, invitations, path };
}

test("createInvitation stores only a hash and acceptInvitation adds the member", async () => {
  const { store, userStore, members, invitations, path } = setup();
  const project = store.createSite(
    {
      id: "quickpage",
      allowedOrigins: [],
      siteTokenHash: "hash",
      config: { name: "Quickpage" },
    },
    "owner-1",
  );
  const user = await userStore.create({
    email: "member@example.com",
    name: "Member",
    password: "password123",
  });

  const { token, url } = invitations.createInvitation(project.id, "commenter", "owner-1", {
    baseUrl: "https://roast.example",
  });
  assert.ok(token.length > 20);
  assert.equal(url, `https://roast.example/admin/invite/${token}`);

  // Only the hash is stored; the plain token is never persisted.
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(path);
  const row = raw.prepare("SELECT token_hash, role, expires_at FROM invitations").get() as {
    token_hash: string;
    role: string;
    expires_at: number;
  };
  raw.close();
  assert.equal(row.token_hash.includes(token), false);
  assert.equal(row.role, "commenter");
  assert.ok(row.expires_at > Date.now());

  const result = invitations.acceptInvitation(token, user.id);
  assert.deepEqual(result, { projectId: project.id, role: "commenter" });
  assert.equal(members.get(project.id, user.id), "commenter");
});

test("an invitation is single-use", async () => {
  const { store, userStore, invitations, members } = setup();
  const project = store.createSite(
    { id: "quickpage", allowedOrigins: [], siteTokenHash: "hash", config: { name: "Quickpage" } },
    "owner-1",
  );
  const alice = await userStore.create({ email: "alice@example.com", name: "Alice", password: "password123" });
  const bob = await userStore.create({ email: "bob@example.com", name: "Bob", password: "password123" });

  const { token } = invitations.createInvitation(project.id, "commenter", "owner-1");
  invitations.acceptInvitation(token, alice.id);
  assert.throws(() => invitations.acceptInvitation(token, bob.id), InvitationError);
  assert.equal(members.get(project.id, bob.id), null);
});

test("an invitation expires after 7 days", async () => {
  const { store, userStore, invitations } = setup();
  const project = store.createSite(
    { id: "quickpage", allowedOrigins: [], siteTokenHash: "hash", config: { name: "Quickpage" } },
    "owner-1",
  );
  const user = await userStore.create({ email: "late@example.com", name: "Late", password: "password123" });

  const now = new Date("2026-01-01T00:00:00Z");
  const { token } = invitations.createInvitation(project.id, "commenter", "owner-1", { now });
  assert.throws(
    () => invitations.acceptInvitation(token, user.id, new Date(now.getTime() + INVITATION_TTL_MS + 1000)),
    /expired/,
  );
});

test("an unknown token cannot be accepted", () => {
  const { invitations } = setup();
  assert.throws(() => invitations.acceptInvitation("not-a-real-token", "user-1"), /not found/);
});

test("the invited role is carried through acceptance", async () => {
  const { store, userStore, invitations, members } = setup();
  const project = store.createSite(
    { id: "quickpage", allowedOrigins: [], siteTokenHash: "hash", config: { name: "Quickpage" } },
    "owner-1",
  );
  const user = await userStore.create({ email: "admin@example.com", name: "Admin", password: "password123" });

  const { token } = invitations.createInvitation(project.id, "admin", "owner-1");
  const result = invitations.acceptInvitation(token, user.id);
  assert.equal(result.role, "admin");
  assert.equal(members.get(project.id, user.id), "admin");
});
