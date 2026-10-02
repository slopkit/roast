import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { issueChangeRequestToken, type ProjectPlugins } from "@slopkit/roast-providers";
import type { ProjectStore } from "./projects.js";

export const SAMPLE_REMOTE_PROJECT_ID = "999999";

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

export function ensureSampleProject(
  store: ProjectStore,
  options: { databasePath: string; publicOrigin: string },
) {
  const { databasePath, publicOrigin } = options;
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
    project = store.get(project.id)!;
  } else {
    project = store.create({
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

  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

  return config;
}
