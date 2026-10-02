import { Hono } from "hono";
import {
  isMcpToken,
  MCP_ENDPOINT,
  MCP_PROTOCOL_VERSION,
  MCP_TOOL_NAMES,
  resolveProjectPlugins,
  tokenMatchesProject,
  verifyToken,
  type AcpRuntimePort,
} from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.js";
import type { ReviewStore } from "../reviews.js";
import type { ReviewHub } from "../services/review-hub.js";
import { callReviewTool, type McpToolContext } from "../services/mcp-tools.js";
import { getBearerToken, jsonResponse } from "../review-auth.js";

export interface McpRouteDeps {
  store: ProjectStore;
  reviewStore: ReviewStore;
  hub: ReviewHub;
  runtime?: AcpRuntimePort;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function tokenProjectId(token: string): string {
  const payloadPart = token.split(".")[0];
  if (!payloadPart) return "";
  try {
    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString()) as {
      pid?: unknown;
    };
    return payload.pid == null ? "" : String(payload.pid);
  } catch {
    return "";
  }
}

const TOOLS = [
  {
    name: MCP_TOOL_NAMES.setCommentStatus,
    description: "Set a review comment's status.",
    inputSchema: {
      type: "object",
      properties: {
        commentId: { type: "string" },
        status: { type: "string", enum: ["submitted", "in_progress", "fixed", "resolved"] },
      },
      required: ["commentId", "status"],
    },
  },
  {
    name: MCP_TOOL_NAMES.replyToComment,
    description: "Reply to a review comment as the agent.",
    inputSchema: {
      type: "object",
      properties: {
        commentId: { type: "string" },
        body: { type: "string" },
        pagePath: { type: "string" },
        selector: { type: "string" },
      },
      required: ["commentId", "body"],
    },
  },
  {
    name: MCP_TOOL_NAMES.setPreviewUrl,
    description: "Set the review's preview URL.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" }, status: { type: "string" } },
      required: ["url"],
    },
  },
  {
    name: MCP_TOOL_NAMES.requestPreviewReload,
    description: "Ask the review UI to reload the preview.",
    inputSchema: { type: "object", properties: {} },
  },
];

function result(id: JsonRpcRequest["id"], value: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result: value };
}

function rpcError(id: JsonRpcRequest["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

export function createMcpRoutes(deps: McpRouteDeps) {
  const app = new Hono();

  app.get(MCP_ENDPOINT, (c) => c.body(null, 405));

  app.post(MCP_ENDPOINT, async (c) => {
    const token = getBearerToken(c);
    const projectId = tokenProjectId(token);
    const project = projectId
      ? deps.store.get(projectId) || deps.store.getByRemoteProjectId(projectId)
      : null;
    if (!project) return jsonResponse({ error: "Unauthorized" }, 401);

    const auth = verifyToken(token, project.reviewSecret);
    if (
      !auth ||
      !isMcpToken(auth) ||
      (!tokenMatchesProject(auth, project.remoteProjectId) && !tokenMatchesProject(auth, project.id))
    ) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const review = auth.mr
      ? deps.reviewStore.getReviewByChangeRequest(project.id, String(auth.mr))
      : null;
    if (!review) return jsonResponse({ error: "Review not found" }, 404);

    const body = await c.req.json<JsonRpcRequest>().catch(() => null);
    if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
      return jsonResponse({ error: "Invalid JSON-RPC request" }, 400);
    }

    if (body.id === undefined) {
      return c.body(null, 202);
    }

    if (body.method === "initialize") {
      return c.json(
        result(body.id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "roast", version: "0.1.0" },
        }),
      );
    }
    if (body.method === "ping") {
      return c.json(result(body.id, {}));
    }
    if (body.method === "tools/list") {
      return c.json(result(body.id, { tools: TOOLS }));
    }
    if (body.method === "tools/call") {
      const params = body.params ?? {};
      const name = typeof params.name === "string" ? params.name : "";
      const args =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};
      const ctx: McpToolContext = {
        reviewStore: deps.reviewStore,
        hub: deps.hub,
        project,
        review,
        plugins: resolveProjectPlugins(project, deps.runtime),
      };
      const outcome = await callReviewTool(name, args, ctx);
      return c.json(
        result(body.id, {
          content: [{ type: "text", text: outcome.text }],
          ...(outcome.structured ? { structuredContent: outcome.structured } : {}),
          isError: !outcome.ok,
        }),
      );
    }
    return c.json(rpcError(body.id, -32601, `Method not found: ${body.method}`));
  });

  return app;
}
