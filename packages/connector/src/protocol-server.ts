import type {
  AcpClient,
  AcpConnection,
  ConnectorEvent,
  ConnectorMessage,
} from "@slopkit/roast-providers";

export interface ConnectorBridgeOptions {
  client: AcpClient;
  send: (event: ConnectorEvent) => void;
}

export interface ConnectorBridge {
  handle(message: ConnectorMessage): Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "connector error";
}

export function createConnectorBridge(options: ConnectorBridgeOptions): ConnectorBridge {
  const connections = new Map<string, AcpConnection>();

  async function handle(message: ConnectorMessage): Promise<void> {
    if (message.type === "createSession") {
      try {
        const { sessionId } = await options.client.createSession({
          agent: message.agent,
          ...(message.workdir ? { workdir: message.workdir } : {}),
          ...(message.env ? { env: message.env } : {}),
          ...(message.mcpServers ? { mcpServers: message.mcpServers } : {}),
        });
        options.send({ type: "result", id: message.id, ok: true, result: { sessionId } });
      } catch (error) {
        options.send({ type: "result", id: message.id, ok: false, error: errorMessage(error) });
      }
      return;
    }
    if (message.type === "attach") {
      try {
        const connection = await options.client.connect(message.sessionId, {
          onUpdate: (update) =>
            options.send({ type: "update", sessionId: message.sessionId, update }),
          onStatus: (state) =>
            options.send({ type: "status", sessionId: message.sessionId, state }),
        });
        connections.set(message.sessionId, connection);
        options.send({ type: "result", id: message.id, ok: true });
      } catch (error) {
        options.send({ type: "result", id: message.id, ok: false, error: errorMessage(error) });
      }
      return;
    }
    if (message.type === "prompt") {
      const connection = connections.get(message.sessionId);
      if (!connection) {
        options.send({ type: "result", id: message.id, ok: false, error: "unknown session" });
        return;
      }
      try {
        const result = await connection.prompt(message.text);
        options.send({ type: "result", id: message.id, ok: true, result });
      } catch (error) {
        options.send({ type: "result", id: message.id, ok: false, error: errorMessage(error) });
      }
      return;
    }
    if (message.type === "cancel") {
      await connections.get(message.sessionId)?.cancel().catch(() => undefined);
      options.send({ type: "result", id: message.id, ok: true });
      return;
    }
    if (message.type === "close") {
      connections.get(message.sessionId)?.close();
      connections.delete(message.sessionId);
      options.send({ type: "result", id: message.id, ok: true });
    }
  }

  return { handle };
}
