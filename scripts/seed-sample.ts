import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { issueChangeRequestToken } from "@slopkit-roast/providers";
import { ProjectStore } from "../packages/api/src/projects.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..");

const port = Number(process.env.PORT || 8787);
const databasePath = process.env.DATABASE_PATH || join(repoRoot, "data", "slopkit-roast.db");
const encryptionKey = process.env.ADMIN_ENCRYPTION_KEY || "dev-encryption-key-change-me";

const SAMPLE = {
  remoteProjectId: process.env.SAMPLE_PROJECT_ID || "999999",
  projectPath: process.env.SAMPLE_PROJECT_PATH || "local/sample-site",
  remoteUrl: process.env.SAMPLE_GITLAB_URL || "https://gitlab.com",
  changeRequestId: process.env.SAMPLE_MR || "42",
  accessToken: process.env.SAMPLE_GITLAB_TOKEN || "glpat-local-dev-placeholder",
};

const apiUrl = process.env.SAMPLE_API_URL || `http://localhost:${port}`;
const origin = new URL(apiUrl).origin;

const store = new ProjectStore(databasePath, encryptionKey);

let project = store.getByRemoteProjectId(SAMPLE.remoteProjectId);

if (project) {
  store.update(project.id, {
    remoteUrl: SAMPLE.remoteUrl,
    projectPath: SAMPLE.projectPath,
    accessToken: SAMPLE.accessToken,
    allowedOrigins: [origin],
  });
  project = store.get(project.id)!;
} else {
  project = store.create({
    provider: "gitlab",
    remoteUrl: SAMPLE.remoteUrl,
    remoteProjectId: SAMPLE.remoteProjectId,
    projectPath: SAMPLE.projectPath,
    accessToken: SAMPLE.accessToken,
    allowedOrigins: [origin],
    routeMap: {},
    automationWebhookUrl: null,
    cursorBotUsername: "agentpol-bot",
  });
}

const reviewToken = issueChangeRequestToken(
  project.reviewSecret,
  project.remoteProjectId,
  SAMPLE.changeRequestId,
);

const config = {
  apiUrl,
  projectId: project.remoteProjectId,
  changeRequestId: SAMPLE.changeRequestId,
  remoteUrl: project.remoteUrl,
  projectPath: project.projectPath,
  reviewToken,
  projectDbId: project.id,
};

const configPath = join(repoRoot, "data", "sample-config.json");
mkdirSync(dirname(configPath), { recursive: true });
writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

console.log("Sample project ready.");
console.log(`  Admin:   ${origin}/admin/`);
console.log(`  Sample:  ${origin}/sample/`);
console.log(`  Project: ${project.projectPath} (remote id ${project.remoteProjectId})`);
console.log(`  MR:      !${SAMPLE.changeRequestId}`);
console.log("");
console.log("Start the server: npm run dev");
