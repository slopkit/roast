import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectMembers } from "./members.js";
import { ProjectStore } from "./projects.js";
import { UserStore } from "./users.js";

const KEY = "test-encryption-key";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "roast-members-"));
  const path = join(dir, "test.db");
  const store = new ProjectStore(path, KEY);
  const userStore = new UserStore(path);
  const members = new ProjectMembers(path);
  return { store, userStore, members, path };
}

test("add, get, list and remove members", async () => {
  const { store, userStore, members } = setup();
  const project = store.create(
    {
      provider: "gitlab",
      remoteUrl: "https://gitlab.example.com",
      remoteProjectId: "291",
      projectPath: "group/site",
      accessToken: "glpat-secret",
    },
    "user-owner",
  );

  const alice = await userStore.create({ email: "alice@example.com", name: "Alice", password: "password123" });
  const bob = await userStore.create({ email: "bob@example.com", name: "Bob", password: "password123" });

  assert.equal(members.get(project.id, alice.id), null);

  members.add(project.id, alice.id, "commenter");
  members.add(project.id, bob.id, "admin");

  assert.equal(members.get(project.id, alice.id), "commenter");
  assert.equal(members.get(project.id, bob.id), "admin");

  const listed = members.list(project.id);
  const byId = new Map(listed.map((m) => [m.userId, m]));
  assert.equal(byId.get(alice.id)?.name, "Alice");
  assert.equal(byId.get(alice.id)?.email, "alice@example.com");
  assert.equal(byId.get(bob.id)?.role, "admin");

  members.remove(project.id, alice.id);
  assert.equal(members.get(project.id, alice.id), null);
});

test("the project owner always resolves to admin", () => {
  const { store, members } = setup();
  const project = store.create(
    {
      provider: "gitlab",
      remoteUrl: "https://gitlab.example.com",
      remoteProjectId: "292",
      projectPath: "group/owner",
      accessToken: "glpat-secret",
    },
    "user-owner",
  );
  assert.equal(members.get(project.id, "user-owner"), "admin");
  assert.equal(members.list(project.id).some((m) => m.userId === "user-owner" && m.role === "admin"), true);
});

test("adding a member again updates their role in place", () => {
  const { store, members } = setup();
  const project = store.create(
    {
      provider: "gitlab",
      remoteUrl: "https://gitlab.example.com",
      remoteProjectId: "293",
      projectPath: "group/role",
      accessToken: "glpat-secret",
    },
    "user-owner",
  );
  members.add(project.id, "user-2", "commenter");
  members.add(project.id, "user-2", "admin");
  assert.equal(members.get(project.id, "user-2"), "admin");
  assert.equal(members.list(project.id).filter((m) => m.userId === "user-2").length, 1);
});

test("an invalid role is rejected", () => {
  const { store, members } = setup();
  const project = store.create(
    {
      provider: "gitlab",
      remoteUrl: "https://gitlab.example.com",
      remoteProjectId: "294",
      projectPath: "group/bad-role",
      accessToken: "glpat-secret",
    },
    "user-owner",
  );
  assert.throws(() => members.add(project.id, "user-2", "moderator" as never), /Invalid role/);
});
