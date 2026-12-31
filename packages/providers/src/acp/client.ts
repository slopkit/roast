import { type AcpMessage, RuntimeClient, type WorkdirSpec } from "@slopkit/runtime-client";
import type {
  AcpClient,
  AcpConnection,
  AcpConnectionStatus,
  AcpCreateSessionInput,
} from "./types.ts";

export interface HttpAcpClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
  handshakeTimeoutMs?: number;
}

/** Agent sessions on a rig runtime. */
export class HttpAcpClient implements AcpClient {
  private readonly runtime: RuntimeClient;
  private readonly options: HttpAcpClientOptions;

  constructor(options: HttpAcpClientOptions) {
    this.runtime = new RuntimeClient(options);
    this.options = options;
  }

  async createSession(input: AcpCreateSessionInput): Promise<{ sessionId: string }> {
    const session = await this.runtime.create({
      agent: input.agent,
      ...(input.workdir ? { workdir: input.workdir as WorkdirSpec } : {}),
      ...(input.env ? { env: input.env } : {}),
    });
    if (!session.id) throw new Error("create session response missing id");
    return { sessionId: session.id };
  }

  async connect(
    sessionId: string,
    handlers: {
      onUpdate(update: unknown): void;
      onStatus(status: AcpConnectionStatus): void;
    },
  ): Promise<AcpConnection> {
    handlers.onStatus("connecting");
    // Loading a session repeats what it said before, which the review has.
    let early: AcpMessage[] | null = [];
    const acp = await this.runtime.acp({
      client: { name: "slopkit-roast", version: "0.1.0" },
      onNotification: (message) => {
        if (message.method !== "session/update") return;
        if (early) early.push(message);
        else handlers.onUpdate(message.params?.update);
      },
      onClose: () => handlers.onStatus("closed"),
      ...(this.options.WebSocketImpl ? { WebSocketImpl: this.options.WebSocketImpl } : {}),
      ...(this.options.handshakeTimeoutMs ? { timeoutMs: this.options.handshakeTimeoutMs } : {}),
    });
    try {
      const loaded = await acp.load(sessionId);
      const end = loaded?._meta?.rig?.position ?? 0;
      const live = early.filter((message) => message.params?._meta?.position > end);
      early = null;
      handlers.onStatus("open");
      for (const message of live) handlers.onUpdate(message.params?.update);
    } catch (error) {
      acp.close();
      throw error;
    }
    return {
      async prompt(text) {
        const { stopReason } = await acp.prompt(sessionId, text);
        return { stopReason };
      },
      async cancel() {
        acp.cancel(sessionId);
      },
      close() {
        acp.close();
        handlers.onStatus("closed");
      },
    };
  }
}
