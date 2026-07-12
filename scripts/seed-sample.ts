import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSampleProject } from "../packages/api/src/ensure-sample.js";
import { ProjectStore } from "../packages/api/src/projects.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..");

const port = Number(process.env.PORT || 8787);
const databasePath = process.env.DATABASE_PATH || join(repoRoot, "data", "slopkit-roast.db");
const encryptionKey = process.env.ADMIN_ENCRYPTION_KEY || "dev-encryption-key-change-me";
const publicOrigin =
  process.env.SLOPKIT_ROAST_PUBLIC_URL?.replace(/\/$/, "") || `http://localhost:${port}`;

const store = new ProjectStore(databasePath, encryptionKey);
const config = ensureSampleProject(store, { databasePath, publicOrigin });

console.log("Sample project ready.");
console.log(`  Admin:   ${config.apiUrl}/admin/`);
console.log(`  Sample:  ${config.apiUrl}/sample/`);
console.log(`  Project: ${config.projectPath} (remote id ${config.projectId})`);
console.log(`  MR:      !${config.changeRequestId}`);
console.log("");
console.log("Start the server: npm run dev");
