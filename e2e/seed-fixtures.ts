/**
 * Seed the review projects the Hunt suite needs but the admin API cannot
 * configure yet: projects with a non-empty allowedOrigins list.
 *
 * Run against the database file of the server under test before starting it:
 *
 *   DATABASE_PATH=/tmp/roast-e2e/a.db node e2e/seed-fixtures.ts listed
 *   DATABASE_PATH=/tmp/roast-e2e/b.db node e2e/seed-fixtures.ts wildcard
 *
 * Pass one or more of `listed` and `wildcard`; no argument seeds both.
 * It prints the `export HUNT_FIXTURE_...` lines the suite reads (see README.md).
 */
import { ProjectStore } from "../packages/api/src/projects.ts";

const databasePath = process.env.DATABASE_PATH;
if (!databasePath) {
  console.error("DATABASE_PATH is required");
  process.exit(1);
}
const encryptionKey = process.env.ADMIN_ENCRYPTION_KEY || "dev-encryption-key-change-me";

const fixtures = [
  {
    env: "LISTED",
    remoteProjectId: "e2e-listed",
    projectPath: "hunt/listed-origin",
    allowedOrigins: ["https://site.example"],
  },
  {
    env: "WILDCARD",
    remoteProjectId: "e2e-wildcard",
    projectPath: "hunt/wildcard-origin",
    allowedOrigins: ["*"],
  },
] as const;

const requested = process.argv.slice(2).map((value) => value.toLowerCase());
const selected = requested.length
  ? fixtures.filter((fixture) => requested.includes(fixture.env.toLowerCase()))
  : fixtures;
if (selected.length === 0) {
  console.error(`Unknown fixture; use listed or wildcard`);
  process.exit(1);
}

const store = new ProjectStore(databasePath, encryptionKey);
const exports: string[] = [];
try {
  for (const fixture of selected) {
    let project = store.getByRemoteProjectId(fixture.remoteProjectId);
    if (project) {
      project = store.update(project.id, { allowedOrigins: [...fixture.allowedOrigins] });
    } else {
      project = store.create({
        provider: "gitlab",
        remoteUrl: "https://gitlab.example.com",
        remoteProjectId: fixture.remoteProjectId,
        projectPath: fixture.projectPath,
        accessToken: "glpat-hunt-fixture",
        allowedOrigins: [...fixture.allowedOrigins],
      });
    }
    if (!project) throw new Error(`could not update ${fixture.remoteProjectId}`);
    exports.push(`export HUNT_FIXTURE_${fixture.env}_PROJECT_ID=${project.remoteProjectId}`);
    exports.push(`export HUNT_FIXTURE_${fixture.env}_PROJECT_SECRET=${project.reviewSecret}`);
  }
} finally {
  store.close();
}
console.log(exports.join("\n"));
