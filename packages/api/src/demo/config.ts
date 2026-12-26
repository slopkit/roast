import type { ProjectRecord } from "@slopkit/roast-providers";
import { defaultGitLabUrl } from "../gitlab-oauth.js";
import type { SlopkitAccountConfig } from "./slopkit-account.js";

export interface DemoTarget {
  /** Exists in memory only: no route can list, open or change it. */
  project: ProjectRecord;
  changeRequestId: string;
}

export interface DemoConfig {
  /** Null while the demo has no change request to post to. */
  target: DemoTarget | null;
  slopkitAccount: SlopkitAccountConfig | null;
  /** Header the CDN in front of this server sets to the visitor's address. */
  clientAddressHeader: string;
}

const DEFAULT_ISSUER = "https://clerk.slopkit.dev";

export function readDemoConfig(env: NodeJS.ProcessEnv = process.env): DemoConfig {
  const read = (name: string) => env[name]?.trim() || "";
  const token = read("DEMO_ACCESS_TOKEN");
  const remoteProjectId = read("DEMO_PROJECT_ID");
  const projectPath = read("DEMO_PROJECT_PATH");
  const changeRequestId = read("DEMO_CHANGE_REQUEST_ID");
  const clientId = read("SLOPKIT_ACCOUNT_CLIENT_ID");
  const clientSecret = read("SLOPKIT_ACCOUNT_CLIENT_SECRET");
  const complete = token && remoteProjectId && projectPath && changeRequestId;
  const startedAt = new Date().toISOString();

  return {
    target: complete
      ? {
          changeRequestId,
          project: {
            id: "public-demo",
            provider: "gitlab",
            remoteUrl: read("DEMO_REMOTE_URL") || defaultGitLabUrl(),
            remoteProjectId,
            projectPath,
            accessToken: token,
            allowedOrigins: [],
            reviewSecret: "",
            routeMap: {},
            automationWebhookUrl: null,
            cursorBotUsername: "",
            createdAt: startedAt,
            updatedAt: startedAt,
          },
        }
      : null,
    slopkitAccount:
      clientId && clientSecret
        ? {
            issuer: (read("SLOPKIT_ACCOUNT_ISSUER") || DEFAULT_ISSUER).replace(/\/$/, ""),
            clientId,
            clientSecret,
          }
        : null,
    clientAddressHeader: read("DEMO_CLIENT_ADDRESS_HEADER").toLowerCase(),
  };
}
