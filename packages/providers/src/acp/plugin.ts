import type {
  AcpSettings,
  AcpSessionSpec,
} from "./types.js";
import type {
  CommentSink,
  PluginContext,
  ProjectRecord,
  ReviewPluginDefinition,
} from "../types.js";
import { renderReviewPrompt } from "./prompt.js";

export const ACP_PLUGIN_ID = "acp";

export const acpSettingsSchema = {
  transport: { type: "string", required: false, label: "Transport" },
  baseUrl: { type: "string", required: true, label: "ACP HTTP/WS URL" },
  token: { type: "string", required: true, secret: true, label: "Runtime token" },
  agent: { type: "string", required: true, label: "Agent" },
  workdirMode: { type: "string", required: false, label: "Workdir mode" },
  repoUrl: { type: "string", required: false, label: "Repository URL" },
  workdirName: { type: "string", required: false, label: "Persistent workdir" },
  workdirPath: { type: "string", required: false, label: "Host workdir path" },
  turnTimeoutMs: { type: "number", required: false, label: "Turn timeout (ms)" },
} as const;

function settingsFrom(raw: Record<string, unknown>): AcpSettings {
  const transport = raw.transport === "connector" || raw.transport === "http" || raw.transport === "rig"
    ? (raw.transport === "connector" ? "connector" : "http")
    : "http";
  return {
    transport,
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

export function acpSinkSettings(project: ProjectRecord): AcpSettings | null {
  const ref = project.plugins?.sinks.find((sink) => sink.plugin === ACP_PLUGIN_ID);
  return ref ? settingsFrom(ref.settings) : null;
}

export const acpPlugin: ReviewPluginDefinition = {
  id: ACP_PLUGIN_ID,
  capabilities: ["commentSink"],
  create(context: PluginContext) {
    const settings = settingsFrom(context.settings);
    const commentSink: CommentSink = {
      async deliver(review, comments) {
        if (!context.runtime) {
          return comments.map((comment) => ({
            plugin: ACP_PLUGIN_ID,
            ok: false,
            commentId: comment.id,
            error: "ACP runtime unavailable",
          }));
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
          return comments.map((comment) => ({
            plugin: ACP_PLUGIN_ID,
            ok: true,
            commentId: comment.id,
            externalRef: { plugin: ACP_PLUGIN_ID, kind: "session", id: sessionId },
          }));
        } catch (error) {
          return comments.map((comment) => ({
            plugin: ACP_PLUGIN_ID,
            ok: false,
            commentId: comment.id,
            error: error instanceof Error ? error.message : "ACP start failed",
          }));
        }
      },
      async reply() {
        return null;
      },
      async setResolution() {},
      async remove() {},
    };
    return { id: ACP_PLUGIN_ID, commentSink };
  },
};
