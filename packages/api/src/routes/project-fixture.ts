import type { ProjectRecord } from "@slopkit/roast-providers";

/** The GitLab project the route tests share. */
export const project: ProjectRecord = {
  id: "p1",
  provider: "gitlab",
  remoteUrl: "https://gitlab.example.com",
  remoteProjectId: "291",
  projectPath: "group/site",
  accessToken: "glpat-x",
  allowedOrigins: [],
  reviewSecret: "secret",
  routeMap: {},
  automationWebhookUrl: null,
  cursorBotUsername: "agentpol-bot",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

export function fakeStore() {
  return {
    get: (id: string) => (id === "p1" ? project : null),
    getByRemoteProjectId: (id: string) => (id === "291" ? project : null),
  } as never;
}
