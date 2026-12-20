import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { issueChangeRequestToken, type ProjectPlugins } from "@slopkit/roast-providers";
import type { ProjectStore } from "./projects.js";

export const SAMPLE_REMOTE_PROJECT_ID = "999999";
/** Ownership marker no admin user id can match, so no admin manages the sample project. */
export const SAMPLE_OWNER_ID = "sample-project-owner";

export interface SampleConfig {
  apiUrl: string;
  projectId: string;
  changeRequestId: string;
  remoteUrl: string;
  projectPath: string;
  reviewToken?: string;
  projectDbId: string;
}

const SAMPLE = {
  remoteProjectId: process.env.SAMPLE_PROJECT_ID || SAMPLE_REMOTE_PROJECT_ID,
  projectPath: process.env.SAMPLE_PROJECT_PATH || "local/sample-site",
  remoteUrl: process.env.SAMPLE_GITLAB_URL || process.env.DEFAULT_GITLAB_URL || "https://gitlab.com",
  changeRequestId: process.env.SAMPLE_MR || "42",
  accessToken: process.env.SAMPLE_GITLAB_TOKEN || "glpat-local-dev-placeholder",
};

export function sampleConfigPath(databasePath: string): string {
  return join(dirname(databasePath), "sample-config.json");
}

export function readSampleConfig(configPath: string, production: boolean): SampleConfig | null {
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8")) as SampleConfig;
    if (production) {
      delete config.reviewToken;
    }
    return config;
  } catch {
    return null;
  }
}

export function ensureSampleProject(
  store: ProjectStore,
  options: { databasePath: string; publicOrigin: string; production?: boolean },
) {
  const { databasePath, publicOrigin } = options;
  const production = options.production ?? process.env.NODE_ENV === "production";
  const configPath = sampleConfigPath(databasePath);
  const apiUrl = publicOrigin.replace(/\/$/, "");

  const plugins: ProjectPlugins = {
    host: {
      plugin: "gitlab",
      settings: {
        remoteUrl: SAMPLE.remoteUrl,
        remoteProjectId: SAMPLE.remoteProjectId,
        projectPath: SAMPLE.projectPath,
        cursorBotUsername: "agentpol-bot",
        automationWebhookUrl: "",
      },
    },
    status: { plugin: "gitlab", settings: {} },
    preview: { plugin: "gitlab", settings: {} },
    files: { plugin: "gitlab", settings: {} },
    stateSync: { plugin: "gitlab", settings: {} },
    tokenIssuer: { plugin: "gitlab", settings: {} },
    sinks: [{ plugin: "gitlab", settings: {} }],
  };

  let project: ReturnType<ProjectStore["getByRemoteProjectId"]>;
  try {
    project = store.getByRemoteProjectId(SAMPLE.remoteProjectId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `Sample project token could not be decrypted (${message}); recreating sample project.`,
    );
    store.deleteByRemoteProjectId(SAMPLE.remoteProjectId);
    project = null;
  }

  if (project) {
    store.update(project.id, {
      remoteUrl: SAMPLE.remoteUrl,
      projectPath: SAMPLE.projectPath,
      accessToken: SAMPLE.accessToken,
      allowedOrigins: [apiUrl],
      plugins,
      pluginSecrets: { gitlab: { accessToken: SAMPLE.accessToken } },
    });
    store.setOwner(project.id, SAMPLE_OWNER_ID);
    project = store.get(project.id)!;
  } else {
    project = store.create(
      {
        provider: "gitlab",
        remoteUrl: SAMPLE.remoteUrl,
        remoteProjectId: SAMPLE.remoteProjectId,
        projectPath: SAMPLE.projectPath,
        accessToken: SAMPLE.accessToken,
        allowedOrigins: [apiUrl],
        routeMap: {},
        automationWebhookUrl: null,
        cursorBotUsername: "agentpol-bot",
        plugins,
        pluginSecrets: { gitlab: { accessToken: SAMPLE.accessToken } },
      },
      SAMPLE_OWNER_ID,
    );
  }

  const config: SampleConfig = {
    apiUrl,
    projectId: project.remoteProjectId,
    changeRequestId: SAMPLE.changeRequestId,
    remoteUrl: project.remoteUrl,
    projectPath: project.projectPath,
    projectDbId: project.id,
  };
  if (!production) {
    config.reviewToken = issueChangeRequestToken(
      project.reviewSecret,
      project.remoteProjectId,
      SAMPLE.changeRequestId,
    );
  }

  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

  return config;
}
