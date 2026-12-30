import { RuntimeClient as RigClient } from "@slopkit/runtime-client";
import type { SiteRuntime } from "./projects.ts";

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

function client(runtime: SiteRuntime): RigClient {
  return new RigClient({ baseUrl: runtime.url, token: runtime.token ?? "" });
}

export function fetchRuntimeClient(): RuntimeClient {
  return {
    async getSessionAgent(runtime, sessionId) {
      try {
        return (await client(runtime).get(sessionId))?.agent || null;
      } catch {
        return null;
      }
    },
    async createSession(runtime, input) {
      try {
        const { id } = await client(runtime).create({
          agent: input.agent,
          work: { prompt: input.prompt },
          env: input.env,
        });
        return id ? { id } : null;
      } catch {
        return null;
      }
    },
  };
}
