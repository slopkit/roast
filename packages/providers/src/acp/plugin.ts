import type {
  AcpSettings,
  AcpSessionSpec,
} from "./types.js";
import type {
  CommentSink,
  PluginContext,
  ReviewPluginDefinition,
} from "../types.js";
import { renderReviewPrompt } from "./prompt.js";

export const ACP_PLUGIN_ID = "acp";

export const acpSettingsSchema = {
  baseUrl: { type: "string", required: true, label: "Rig runtime URL" },
  token: { type: "string", required: true, secret: true, label: "Runtime token" },
  agent: { type: "string", required: true, label: "Agent" },
  workdirMode: { type: "string", required: false, label: "Workdir mode" },
  repoUrl: { type: "string", required: false, label: "Repository URL" },
  workdirName: { type: "string", required: false, label: "Persistent workdir" },
  workdirPath: { type: "string", required: false, label: "Host workdir path" },
  turnTimeoutMs: { type: "number", required: false, label: "Turn timeout (ms)" },
} as const;

function settingsFrom(raw: Record<string, unknown>): AcpSettings {
  return {
    baseUrl: String(raw.baseUrl ?? ""),
    token: String(raw.token ?? ""),
    agent: String(raw.agent ?? ""),
    workdirMode:
      raw.workdirMode === "persistent" || raw.workdirMode === "host"
        ? raw.workdirMode
        : "clone",
    ...(raw.repoUrl ? { repoUrl: String(raw.repoUrl) } : {}),
    ...(raw.workdirName ? { workdirName: String(raw.workdirName) } : {}),
    ...(raw.workdirPath ? { workdirPath: String(raw.workdirPath) } : {}),
    ...(typeof raw.turnTimeoutMs === "number" ? { turnTimeoutMs: raw.turnTimeoutMs } : {}),
  };
}

export const acpPlugin: ReviewPluginDefinition = {
  id: ACP_PLUGIN_ID,
  capabilities: ["commentSink"],
  create(context: PluginContext) {
    const settings = settingsFrom(context.settings);
    const commentSink: CommentSink = {
      async deliver(review, comments) {
        if (!context.runtime) {
          return [{ plugin: ACP_PLUGIN_ID, ok: false, error: "ACP runtime unavailable" }];
        }
        const spec: AcpSessionSpec = {
          project: context.project,
          review,
          settings,
        };
        const prompt = renderReviewPrompt(review, comments, {
          repoUrl: settings.repoUrl ?? context.project.remoteUrl,
        });
        try {
          const { sessionId } = await context.runtime.startTurn(spec, prompt);
          return [
            {
              plugin: ACP_PLUGIN_ID,
              ok: true,
              externalRef: { plugin: ACP_PLUGIN_ID, kind: "session", id: sessionId },
            },
          ];
        } catch (error) {
          return [
            {
              plugin: ACP_PLUGIN_ID,
              ok: false,
              error: error instanceof Error ? error.message : "ACP start failed",
            },
          ];
        }
      },
      async remove() {
        // Comments are not individually addressable in an agent session in 2a.
      },
    };
    return { id: ACP_PLUGIN_ID, commentSink };
  },
};
