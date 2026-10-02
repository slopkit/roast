import { timingSafeEqual } from "node:crypto";
import { CONNECTOR_PROTOCOL_VERSION } from "@slopkit/roast-providers";
import type { ProjectStore } from "../projects.js";

declare module "hono" {
  interface ContextVariableMap {
    connectorProjectId: string;
  }
}

export function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export type ConnectorAuth =
  | { ok: true; projectId: string }
  | { ok: false; status: number; error: string };

export function authorizeConnector(
  store: ProjectStore,
  projectId: string,
  token: string,
): ConnectorAuth {
  const project = store.get(projectId) || store.getByRemoteProjectId(projectId);
  if (!project) return { ok: false, status: 404, error: "Project not found" };
  const configured = store.getConnectorToken(project.id);
  if (!configured || !token || !constantTimeEqual(configured, token)) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  return { ok: true, projectId: project.id };
}

export function isConnectorHello(raw: string): boolean {
  try {
    const message = JSON.parse(raw) as { type?: string; v?: number };
    return message.type === "hello" && message.v === CONNECTOR_PROTOCOL_VERSION;
  } catch {
    return false;
  }
}
