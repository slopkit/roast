import type {
  AcpClient,
  AcpConnection,
  AcpConnectionStatus,
  AcpCreateSessionInput,
  AcpMcpServer,
} from "./types.ts";

export const CONNECTOR_PROTOCOL_VERSION = 1;

export type ConnectorRequest =
  | {
      type: "createSession";
      id: string;
      agent: string;
      workdir?: Record<string, unknown>;
      env?: Record<string, string>;
      mcpServers?: AcpMcpServer[];
    }
  | { type: "attach"; id: string; sessionId: string }
  | { type: "prompt"; id: string; sessionId: string; text: string }
  | { type: "cancel"; id: string; sessionId: string }
  | { type: "close"; id: string; sessionId: string };

export type ConnectorEvent =
  | { type: "result"; id: string; ok: true; result?: unknown }
  | { type: "result"; id: string; ok: false; error: string }
  | { type: "update"; sessionId: string; update: unknown }
  | { type: "status"; sessionId: string; state: AcpConnectionStatus };

export type ConnectorHello = { type: "hello"; v: number };
export type ConnectorMessage = ConnectorRequest | ConnectorEvent | ConnectorHello;

export interface ConnectorSocket {
  send(message: ConnectorMessage): void;
  onMessage(listener: (message: ConnectorMessage) => void): () => void;
  onClose(listener: (error?: Error) => void): () => void;
  isOpen(): boolean;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

export class ConnectorAcpClient implements AcpClient {
  private nextId = 1;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private readonly sessions = new Map<
    string,
    { handlers: { onUpdate(update: unknown): void; onStatus(status: AcpConnectionStatus): void } }
  >();

  private readonly options: { socket: ConnectorSocket; requestTimeoutMs?: number };

  constructor(options: { socket: ConnectorSocket; requestTimeoutMs?: number }) {
    this.options = options;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    options.socket.onMessage((message) => this.handleMessage(message));
    options.socket.onClose(() => this.closeAll());
  }

  async createSession(input: AcpCreateSessionInput): Promise<{ sessionId: string }> {
    const result = (await this.request({
      type: "createSession",
      id: this.id(),
      agent: input.agent,
      ...(input.workdir ? { workdir: input.workdir } : {}),
      ...(input.env ? { env: input.env } : {}),
      ...(input.mcpServers ? { mcpServers: input.mcpServers } : {}),
    })) as { sessionId?: string };
    if (!result?.sessionId) throw new Error("connector createSession returned no sessionId");
    return { sessionId: result.sessionId };
  }

  async connect(
    sessionId: string,
    handlers: {
      onUpdate(update: unknown): void;
      onStatus(status: AcpConnectionStatus): void;
    },
  ): Promise<AcpConnection> {
    await this.request({ type: "attach", id: this.id(), sessionId });
    this.sessions.set(sessionId, { handlers });
    return {
      prompt: async (text) => {
        const result = (await this.request({
          type: "prompt",
          id: this.id(),
          sessionId,
          text,
        })) as { stopReason?: string };
        return { stopReason: result?.stopReason ?? "end_turn" };
      },
      cancel: async () => {
        await this.request({ type: "cancel", id: this.id(), sessionId }).catch(() => undefined);
      },
      close: () => {
        this.sessions.delete(sessionId);
        if (!this.options.socket.isOpen()) return;
        try {
          this.options.socket.send({ type: "close", id: this.id(), sessionId });
        } catch {}
      },
    };
  }

  private id(): string {
    return `req-${this.nextId++}`;
  }

  private request(message: ConnectorRequest): Promise<unknown> {
    if (!this.options.socket.isOpen()) {
      return Promise.reject(new Error("connector is offline"));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(message.id);
        reject(new Error("connector request timed out"));
      }, this.requestTimeoutMs);
      this.pending.set(message.id, { resolve, reject, timer });
      try {
        this.options.socket.send(message);
      } catch (error) {
        this.pending.delete(message.id);
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private handleMessage(message: ConnectorMessage): void {
    if (message.type === "result") {
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.ok) request.resolve(message.result);
      else request.reject(new Error(message.error));
      return;
    }
    if (message.type === "update") {
      this.sessions.get(message.sessionId)?.handlers.onUpdate(message.update);
      return;
    }
    if (message.type === "status") {
      this.sessions.get(message.sessionId)?.handlers.onStatus(message.state);
    }
  }

  private closeAll(): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("connector socket closed"));
    }
    this.pending.clear();
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    for (const session of sessions) session.handlers.onStatus("closed");
  }
}
