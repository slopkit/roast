import type { SiteRuntime } from "./projects.js";

/**
 * The seam over a rig runtime's HTTP API. Tests inject a fake; production uses
 * `fetchRuntimeClient`. Both calls are best-effort: a failure resolves to null
 * rather than throwing, because a page registration or a mention delivery must
 * never fail the request that triggered it.
 */
export interface RuntimeClient {
  /** Resolve the agent name of a session, or null when it is unknown/unreachable. */
  getSessionAgent(runtime: SiteRuntime, sessionId: string): Promise<string | null>;
  /** Start a new session and return its id, or null on failure. */
  createSession(
    runtime: SiteRuntime,
    input: { agent: string; prompt: string; env: Record<string, string> },
  ): Promise<{ id: string } | null>;
}

function baseUrl(runtime: SiteRuntime): string {
  return runtime.url.replace(/\/$/, "");
}

export function fetchRuntimeClient(): RuntimeClient {
  return {
    async getSessionAgent(runtime, sessionId) {
      try {
        const res = await fetch(`${baseUrl(runtime)}/v1/sessions/${encodeURIComponent(sessionId)}`, {
          headers: { Authorization: `Bearer ${runtime.token ?? ""}` },
        });
        if (!res.ok) {
          return null;
        }
        const body = (await res.json()) as { agent?: unknown };
        return typeof body.agent === "string" && body.agent ? body.agent : null;
      } catch {
        return null;
      }
    },
    async createSession(runtime, input) {
      try {
        const res = await fetch(`${baseUrl(runtime)}/v1/sessions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${runtime.token ?? ""}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ agent: input.agent, work: { prompt: input.prompt }, env: input.env }),
        });
        if (!res.ok) {
          return null;
        }
        const body = (await res.json()) as { id?: unknown };
        return typeof body.id === "string" && body.id ? { id: body.id } : null;
      } catch {
        return null;
      }
    },
  };
}
