import type {
  AcpClient,
  AcpConnection,
  AcpConnectionStatus,
  AcpCreateSessionInput,
} from "./types.js";

export interface HttpAcpClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
  handshakeTimeoutMs?: number;
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 30_000;

type Pending = {
  resolve: (value: { stopReason: string }) => void;
  reject: (error: Error) => void;
};

export class HttpAcpClient implements AcpClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly WebSocketImpl: typeof WebSocket;
  private readonly handshakeTimeoutMs: number;

  constructor(options: HttpAcpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.fetchFn = options.fetch ?? fetch;
    this.WebSocketImpl = options.WebSocketImpl ?? WebSocket;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  }

  async createSession(input: AcpCreateSessionInput): Promise<{ sessionId: string }> {
    const response = await this.fetchFn(`${this.baseUrl}/v1/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agent: input.agent,
        ...(input.workdir ? { workdir: input.workdir } : {}),
        ...(input.env ? { env: input.env } : {}),
      }),
    });
    if (!response.ok) {
      throw new Error(`create session failed: ${response.status} ${await response.text()}`);
    }
    const body = (await response.json()) as { id?: string };
    if (!body.id) throw new Error("create session response missing id");
    return { sessionId: body.id };
  }

  connect(
    sessionId: string,
    handlers: {
      onUpdate(update: unknown): void;
      onStatus(status: AcpConnectionStatus): void;
    },
  ): Promise<AcpConnection> {
    const wsBase = this.baseUrl.replace(/^http/, "ws");
    const url = `${wsBase}/v1/sessions/${encodeURIComponent(sessionId)}/acp/ws?token=${encodeURIComponent(this.token)}`;
    const socket = new this.WebSocketImpl(url);
    const pending = new Map<number, Pending>();
    let nextId = 1;

    handlers.onStatus("connecting");
    const open = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error("ACP WebSocket handshake timed out"));
      }, this.handshakeTimeoutMs);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("ACP WebSocket error"));
      });
    });

    socket.addEventListener("message", (event: MessageEvent) => {
      let message: {
        id?: number;
        method?: string;
        params?: { update?: unknown };
        result?: { stopReason?: string };
        error?: { message?: string };
      };
      try {
        message = JSON.parse(String((event as MessageEvent).data));
      } catch {
        return;
      }
      if (message.method === "session/update") {
        handlers.onUpdate(message.params?.update);
        return;
      }
      if (typeof message.id === "number") {
        const request = pending.get(message.id);
        if (!request) return;
        pending.delete(message.id);
        if (message.error) {
          request.reject(new Error(message.error.message ?? "ACP error"));
        } else {
          request.resolve({ stopReason: message.result?.stopReason ?? "end_turn" });
        }
      }
    });
    socket.addEventListener("close", () => {
      handlers.onStatus("closed");
      for (const request of pending.values()) {
        request.reject(new Error("ACP connection closed"));
      }
      pending.clear();
    });

    const connection: AcpConnection = {
      async prompt(text) {
        const id = nextId++;
        return await new Promise<{ stopReason: string }>((resolve, reject) => {
          pending.set(id, { resolve, reject });
          socket.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              method: "session/prompt",
              params: { prompt: text },
            }),
          );
        });
      },
      async cancel() {
        socket.send(
          JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "session/cancel", params: {} }),
        );
      },
      close() {
        socket.close();
      },
    };

    return open.then(() => {
      handlers.onStatus("open");
      return connection;
    });
  }
}
