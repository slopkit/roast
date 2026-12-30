import type { Context, Env } from "hono";
import {
  acpPlugin,
  acpSettingsSchema,
  createProvider,
  getPluginDefinition,
  gitlabPlugin,
  gitlabSettingsSchema,
  issueChangeRequestToken,
  listAccessibleGitLabProjects,
  listAccessiblePileProjects,
  normalizeGitLabUrl,
  pilePlugin,
  pileSettingsSchema,
} from "@slopkit/roast-providers";
import type { PluginRef, ProjectPlugins } from "@slopkit/roast-providers";
import { sessionUserIdFromContext } from "../../admin-auth.ts";
import type { ProjectStore } from "../../projects.ts";
import { jsonResponse } from "../../review-auth.ts";
import { generateConnectorToken } from "../../crypto.ts";
import { buildReviewOpenPath } from "../../review-link.ts";
import {
  consumePendingOAuthToken,
  defaultGitLabUrl,
  peekPendingOAuthToken,
} from "../../gitlab-oauth.ts";

interface SettingsField {
  required?: boolean;
  secret?: boolean;
}

function settingsSchemaFor(pluginId: string): Record<string, SettingsField> | undefined {
  if (pluginId === gitlabPlugin.id) return gitlabSettingsSchema;
  if (pluginId === acpPlugin.id) return acpSettingsSchema;
  if (pluginId === pilePlugin.id) return pileSettingsSchema;
  return undefined;
}

function secretKeysFor(pluginId: string): string[] {
  const schema = settingsSchemaFor(pluginId);
  if (!schema) return ["token"];
  return Object.entries(schema)
    .filter(([, field]) => field.secret === true)
    .map(([key]) => key);
}

function requiredNonSecretKeysFor(ref: PluginRef): string[] {
  const schema = settingsSchemaFor(ref.plugin);
  if (!schema) return [];
  if (ref.plugin === acpPlugin.id && ref.settings.transport === "connector") return [];
  return Object.entries(schema)
    .filter(([, field]) => field.required === true && field.secret !== true)
    .map(([key]) => key);
}

function redactPlugins(plugins: ProjectPlugins | undefined): ProjectPlugins | undefined {
  if (!plugins) return undefined;
  const redact = (ref: PluginRef): PluginRef => {
    const secretKeys = secretKeysFor(ref.plugin);
    return {
      ...ref,
      settings: Object.fromEntries(
        Object.entries(ref.settings).filter(([key]) => !secretKeys.includes(key)),
      ),
    };
  };
  return {
    ...plugins,
    host: plugins.host ? redact(plugins.host) : undefined,
    status: plugins.status ? redact(plugins.status) : undefined,
    preview: plugins.preview ? redact(plugins.preview) : undefined,
    files: plugins.files ? redact(plugins.files) : undefined,
    stateSync: plugins.stateSync ? redact(plugins.stateSync) : undefined,
    tokenIssuer: plugins.tokenIssuer ? redact(plugins.tokenIssuer) : undefined,
    sinks: (plugins.sinks ?? []).map(redact),
  };
}

interface PluginBaseSettings {
  remoteUrl: string;
  remoteProjectId: string;
  projectPath: string;
}

function validatePluginRef(
  role: string,
  ref: PluginRef,
  base: PluginBaseSettings,
): string | null {
  if (!getPluginDefinition(ref.plugin)) {
    return `Unknown plugin "${ref.plugin}" for ${role}`;
  }
  for (const key of requiredNonSecretKeysFor(ref)) {
    const configured = String(ref.settings[key] ?? "");
    const fallback =
      ref.plugin === gitlabPlugin.id || ref.plugin === pilePlugin.id
        ? String(base[key as keyof PluginBaseSettings] ?? "")
        : "";
    if (!configured && !fallback) {
      return `Missing required setting "${key}" for ${role}`;
    }
  }
  return null;
}

const MISSING_GITLAB_TOKEN_ERROR = "Connect with GitLab or enter an access token.";
const MISSING_PILE_TOKEN_ERROR = "Enter the token of Roast's agent in Pile.";
const PILE_NOT_CONFIGURED_ERROR = "Pile is not configured on this server";

/** The origins of what somebody entered, which may be whole addresses. */
function readOrigins(value: unknown): string[] | Error | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return new Error("allowedOrigins has to be a list of addresses.");
  const origins = new Set<string>();
  for (const entry of value) {
    const text = String(entry).trim();
    if (text === "*") {
      origins.add(text);
      continue;
    }
    const url = URL.parse(text);
    if (!url || !/^https?:$/.test(url.protocol)) {
      return new Error(`${text} is not the address of a site. It begins with https://.`);
    }
    origins.add(url.origin);
  }
  return [...origins];
}

function resolveGitLabAccessToken(
  userId: string,
  bodyToken: string,
  bodyRemoteUrl: string,
): { accessToken: string; remoteUrl: string; fromPending: boolean } | null {
  const provided = bodyToken.trim();
  if (provided) {
    return {
      accessToken: provided,
      remoteUrl: normalizeGitLabUrl(bodyRemoteUrl || defaultGitLabUrl()),
      fromPending: false,
    };
  }
  const pending = peekPendingOAuthToken(userId);
  if (!pending) {
    return null;
  }
  // Never pair the pending token with a caller-supplied host: the token was
  // issued for the URL stored alongside it during the OAuth callback.
  return {
    accessToken: pending.accessToken,
    remoteUrl: normalizeGitLabUrl(pending.remoteUrl),
    fromPending: true,
  };
}

interface ProjectHandlerDeps {
  store: ProjectStore;
  pileUrl: string;
  /** Whose projects these are. Without it, the account of the admin session. */
  callerId?: (c: Context) => string;
}

export function createProjectHandlers(deps: ProjectHandlerDeps) {
  const { store, pileUrl, callerId = (c: Context) => sessionUserIdFromContext(c)! } = deps;

  return {
    pluginCatalog: () => {
      return jsonResponse({
        ok: true,
        plugins: [
          {
            id: gitlabPlugin.id,
            capabilities: gitlabPlugin.capabilities,
            settingsSchema: gitlabSettingsSchema,
          },
          {
            id: acpPlugin.id,
            capabilities: acpPlugin.capabilities,
            settingsSchema: acpSettingsSchema,
          },
          ...(pileUrl
            ? [
                {
                  id: pilePlugin.id,
                  capabilities: pilePlugin.capabilities,
                  settingsSchema: pileSettingsSchema,
                },
              ]
            : []),
        ],
      });
    },
    projectPlugins: (c: Context<Env, "/projects/:id/plugins">) => {
      const userId = sessionUserIdFromContext(c)!;
      const project = store.get(c.req.param("id"), userId);
      if (!project) {
        return jsonResponse({ error: "Project not found" }, 404);
      }
      return jsonResponse({ ok: true, plugins: redactPlugins(project.plugins) });
    },
    updateProjectPlugins: async (c: Context<Env, "/projects/:id/plugins">) => {
      const userId = sessionUserIdFromContext(c)!;
      const body = await c.req.json<{
        plugins?: ProjectPlugins;
        secrets?: Record<string, Record<string, unknown>>;
      }>();
      if (body.plugins && !Array.isArray(body.plugins.sinks)) {
        return jsonResponse({ error: "plugins.sinks must be an array" }, 400);
      }
      const project = store.get(c.req.param("id"), userId);
      if (!project) {
        return jsonResponse({ error: "Project not found" }, 404);
      }
      if (body.plugins) {
        const base: PluginBaseSettings = {
          remoteUrl: project.remoteUrl,
          remoteProjectId: project.remoteProjectId,
          projectPath: project.projectPath,
        };
        const roles: Array<[string, PluginRef | undefined]> = [
          ["host", body.plugins.host],
          ["status", body.plugins.status],
          ["preview", body.plugins.preview],
          ["files", body.plugins.files],
          ["stateSync", body.plugins.stateSync],
          ["tokenIssuer", body.plugins.tokenIssuer],
        ];
        for (const [role, ref] of roles) {
          if (!ref) continue;
          const message = validatePluginRef(role, ref, base);
          if (message) {
            return jsonResponse({ error: message }, 400);
          }
        }
        for (const [index, ref] of body.plugins.sinks.entries()) {
          const message = validatePluginRef(`sinks[${index}]`, ref, base);
          if (message) {
            return jsonResponse({ error: message }, 400);
          }
        }
      }
      const updated = store.update(
        c.req.param("id"),
        { plugins: body.plugins, pluginSecrets: body.secrets },
        userId,
      );
      if (!updated) {
        return jsonResponse({ error: "Project not found" }, 404);
      }
      return jsonResponse({ ok: true, plugins: redactPlugins(updated.plugins) });
    },
    listProjects: (c: Context<Env, "/projects">) => {
      const userId = sessionUserIdFromContext(c)!;
      const projects = store.list(userId).map((project) => ({
        id: project.id,
        provider: project.provider,
        remoteUrl: project.remoteUrl,
        remoteProjectId: project.remoteProjectId,
        projectPath: project.projectPath,
        allowedOrigins: project.allowedOrigins,
        routeMap: project.routeMap,
        automationWebhookUrl: project.automationWebhookUrl,
        cursorBotUsername: project.cursorBotUsername,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        hasAccessToken: true,
      }));
      return jsonResponse({ ok: true, projects });
    },
    listGitLabProjects: async (c: Context<Env, "/gitlab/projects">) => {
      const userId = sessionUserIdFromContext(c)!;
      const body = await c.req
        .json<{ remoteUrl?: string; accessToken?: string }>()
        .catch(() => ({} as { remoteUrl?: string; accessToken?: string }));
      const resolved = resolveGitLabAccessToken(
        userId,
        String(body.accessToken || ""),
        String(body.remoteUrl || ""),
      );
      if (!resolved) {
        return jsonResponse({ error: MISSING_GITLAB_TOKEN_ERROR }, 400);
      }

      try {
        const projects = await listAccessibleGitLabProjects(
          resolved.remoteUrl,
          resolved.accessToken,
        );
        return jsonResponse({ ok: true, remoteUrl: resolved.remoteUrl, projects });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to load GitLab projects";
        return jsonResponse({ error: message }, 400);
      }
    },
    listPileProjects: async (c: Context<Env, "/pile/projects">) => {
      if (!pileUrl) {
        return jsonResponse({ error: PILE_NOT_CONFIGURED_ERROR }, 503);
      }
      const body = await c.req
        .json<{ accessToken?: string }>()
        .catch(() => ({} as { accessToken?: string }));
      const accessToken = String(body.accessToken || "").trim();
      if (!accessToken) {
        return jsonResponse({ error: MISSING_PILE_TOKEN_ERROR }, 400);
      }
      try {
        const projects = await listAccessiblePileProjects(pileUrl, accessToken);
        return jsonResponse({ ok: true, remoteUrl: pileUrl, projects });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to load Pile repositories";
        return jsonResponse({ error: message }, 400);
      }
    },
    createProject: async (c: Context<Env, "/projects">) => {
      const userId = callerId(c);
      const body = await c.req.json<Record<string, unknown>>();
      const allowedOrigins = readOrigins(body.allowedOrigins);
      if (allowedOrigins instanceof Error) {
        return jsonResponse({ error: allowedOrigins.message }, 400);
      }
      const onPile = body.provider === "pile";
      if (onPile && !pileUrl) {
        return jsonResponse({ error: PILE_NOT_CONFIGURED_ERROR }, 503);
      }
      const givenToken = String(body.accessToken || "").trim();
      // The address of Pile is the server's to say, so a token goes nowhere else.
      const resolved = onPile
        ? givenToken && { accessToken: givenToken, remoteUrl: pileUrl, fromPending: false }
        : resolveGitLabAccessToken(userId, givenToken, String(body.remoteUrl || ""));
      if (!resolved) {
        return jsonResponse(
          { error: onPile ? MISSING_PILE_TOKEN_ERROR : MISSING_GITLAB_TOKEN_ERROR },
          400,
        );
      }
      try {
        const project = store.create(
          {
            provider: onPile ? "pile" : "gitlab",
            remoteUrl: resolved.remoteUrl,
            remoteProjectId: String(body.remoteProjectId || ""),
            projectPath: String(body.projectPath || ""),
            accessToken: resolved.accessToken,
            allowedOrigins: allowedOrigins ?? [],
            routeMap: {},
            automationWebhookUrl: null,
            cursorBotUsername: "agentpol-bot",
          },
          userId,
        );

        const provider = createProvider(project);
        const validation = await provider.validateCredentials();
        if (!validation.ok) {
          store.delete(project.id);
          return jsonResponse({ error: validation.error || "Invalid credentials" }, 400);
        }

        // A manual-token create does not touch an unrelated pending OAuth link.
        if (resolved.fromPending) {
          consumePendingOAuthToken(userId);
        }

        return jsonResponse({
          ok: true,
          project: {
            id: project.id,
            provider: project.provider,
            remoteUrl: project.remoteUrl,
            remoteProjectId: project.remoteProjectId,
            projectPath: project.projectPath,
            allowedOrigins: project.allowedOrigins,
            routeMap: project.routeMap,
            automationWebhookUrl: project.automationWebhookUrl,
            cursorBotUsername: project.cursorBotUsername,
            reviewSecret: project.reviewSecret,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Create failed";
        return jsonResponse({ error: message }, 400);
      }
    },
    updateProject: async (c: Context<Env, "/projects/:id">) => {
      const userId = callerId(c);
      const id = c.req.param("id");
      const body = await c.req.json<Record<string, unknown>>();
      const allowedOrigins = readOrigins(body.allowedOrigins);
      if (allowedOrigins instanceof Error) {
        return jsonResponse({ error: allowedOrigins.message }, 400);
      }
      const project = store.get(id, userId);
      if (!project) {
        return jsonResponse({ error: "Project not found" }, 404);
      }
      const changes = {
        ...(body.remoteUrl && project.provider !== "pile"
          ? { remoteUrl: normalizeGitLabUrl(String(body.remoteUrl)) }
          : {}),
        ...(body.remoteProjectId ? { remoteProjectId: String(body.remoteProjectId) } : {}),
        ...(body.projectPath ? { projectPath: String(body.projectPath) } : {}),
        ...(body.accessToken ? { accessToken: String(body.accessToken) } : {}),
        ...(allowedOrigins ? { allowedOrigins } : {}),
      };

      // Checked before it is saved, so a refused token does not replace a working one.
      const provider = createProvider({ ...project, ...changes });
      const validation = await provider.validateCredentials();
      if (!validation.ok) {
        return jsonResponse({ error: validation.error || "Invalid credentials" }, 400);
      }

      const updated = store.update(id, changes, userId);
      if (!updated) {
        return jsonResponse({ error: "Project not found" }, 404);
      }

      return jsonResponse({
        ok: true,
        project: {
          id: updated.id,
          provider: updated.provider,
          remoteUrl: updated.remoteUrl,
          remoteProjectId: updated.remoteProjectId,
          projectPath: updated.projectPath,
          allowedOrigins: updated.allowedOrigins,
          routeMap: updated.routeMap,
          automationWebhookUrl: updated.automationWebhookUrl,
          cursorBotUsername: updated.cursorBotUsername,
          updatedAt: updated.updatedAt,
        },
      });
    },
    deleteProject: (c: Context<Env, "/projects/:id">) => {
      const userId = sessionUserIdFromContext(c)!;
      const deleted = store.delete(c.req.param("id"), userId);
      if (!deleted) {
        return jsonResponse({ error: "Project not found" }, 404);
      }
      return jsonResponse({ ok: true });
    },
    rotateSecret: (c: Context<Env, "/projects/:id/rotate-secret">) => {
      const userId = sessionUserIdFromContext(c)!;
      const secret = store.rotateSecret(c.req.param("id"), userId);
      if (!secret) {
        return jsonResponse({ error: "Project not found" }, 404);
      }
      return jsonResponse({ ok: true, reviewSecret: secret });
    },
    createConnectorToken: (c: Context<Env, "/projects/:id/connector-token">) => {
      const userId = sessionUserIdFromContext(c)!;
      const project = store.get(c.req.param("id"), userId);
      if (!project) {
        return jsonResponse({ error: "Project not found" }, 404);
      }
      const token = generateConnectorToken();
      store.setConnectorToken(project.id, token);
      return jsonResponse({ ok: true, token });
    },
    getConnector: (c: Context<Env, "/projects/:id/connector">) => {
      const userId = sessionUserIdFromContext(c)!;
      const project = store.get(c.req.param("id"), userId);
      if (!project) {
        return jsonResponse({ error: "Project not found" }, 404);
      }
      return jsonResponse({ ok: true, configured: Boolean(store.getConnectorToken(project.id)) });
    },
    getSecret: (c: Context<Env, "/projects/:id/secret">) => {
      const userId = sessionUserIdFromContext(c)!;
      const project = store.get(c.req.param("id"), userId);
      if (!project) {
        return jsonResponse({ error: "Project not found" }, 404);
      }
      return jsonResponse({ ok: true, reviewSecret: project.reviewSecret });
    },
    getReviewLink: async (c: Context<Env, "/projects/:id/review-link">) => {
      const userId = sessionUserIdFromContext(c)!;
      const project = store.get(c.req.param("id"), userId);
      if (!project) {
        return jsonResponse({ error: "Project not found" }, 404);
      }

      const changeRequestId = String(
        c.req.query("mr") || c.req.query("mrIid") || c.req.query("changeRequestId") || "",
      );
      if (!changeRequestId) {
        return jsonResponse({ error: "mr query parameter is required" }, 400);
      }

      const token = issueChangeRequestToken(
        project.reviewSecret,
        project.remoteProjectId,
        changeRequestId,
      );
      const origin = new URL(c.req.url).origin;
      const path = buildReviewOpenPath(project.id, changeRequestId, token);
      const url = `${origin}${path}`;

      const provider = createProvider(project);
      const meta = {
        projectId: project.remoteProjectId,
        mrIid: changeRequestId,
        gitlabUrl: project.remoteUrl,
        remoteUrl: project.remoteUrl,
        projectPath: project.projectPath,
      };

      try {
        const preview = await provider.fetchPreviewInfo(meta);
        return jsonResponse({
          ok: true,
          url,
          token,
          changeRequestId,
          mrIid: changeRequestId,
          previewUrl: preview.previewUrl,
          previewStatus: preview.status,
          deployed: preview.deployed,
          title: preview.title,
          branch: preview.branch,
          mrUrl: preview.mrUrl,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Preview lookup failed";
        return jsonResponse({
          ok: true,
          url,
          token,
          changeRequestId,
          mrIid: changeRequestId,
          previewError: message,
        });
      }
    },
  };
}
