import type { ProjectRecord, Review } from "../types.js";

export type AcpTransport = "http" | "connector";

export interface AcpSettings {
  transport?: AcpTransport;
  baseUrl?: string;
  token?: string;
  agent: string;
  workdirMode?: "clone" | "persistent" | "host";
  repoUrl?: string;
  workdirName?: string;
  workdirPath?: string;
  turnTimeoutMs?: number;
}

export interface AcpSessionSpec {
  project: ProjectRecord;
  review: Review;
  settings: AcpSettings;
}

export interface AcpRuntimePort {
  startTurn(spec: AcpSessionSpec, prompt: string): Promise<{ sessionId: string }>;
  prompt(reviewId: string, text: string): Promise<{ accepted: boolean }>;
  cancel(reviewId: string): Promise<void>;
}

export type AcpConnectionStatus = "connecting" | "open" | "closed" | "error";

export interface AcpConnection {
  prompt(text: string): Promise<{ stopReason: string }>;
  cancel(): Promise<void>;
  close(): void;
}

export interface AcpMcpServer {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface AcpCreateSessionInput {
  agent: string;
  workdir?: Record<string, unknown>;
  env?: Record<string, string>;
  mcpServers?: AcpMcpServer[];
}

export interface AcpClient {
  createSession(input: AcpCreateSessionInput): Promise<{ sessionId: string }>;
  connect(
    sessionId: string,
    handlers: {
      onUpdate(update: unknown): void;
      onStatus(status: AcpConnectionStatus): void;
    },
  ): Promise<AcpConnection>;
}
