#!/usr/bin/env node
import {
  CONNECTOR_PROTOCOL_VERSION,
  HttpAcpClient,
  StdioAcpClient,
  type AcpClient,
  type ConnectorMessage,
} from "@slopkit/roast-providers";
import { parseArgs, type ConnectorConfig } from "./config.js";
import { createConnectorBridge } from "./protocol-server.js";
import { backoffDelay } from "./reconnect.js";

function localClient(config: ConnectorConfig): AcpClient {
  if (config.target.kind === "stdio") {
    return new StdioAcpClient({
      command: config.target.command,
      args: config.target.args,
      cwd: config.cwd,
    });
  }
  return new HttpAcpClient({
    baseUrl: config.target.baseUrl,
    token: config.httpToken ?? "",
  });
}

function run(config: ConnectorConfig): void {
  const client = localClient(config);
  let attempt = 0;

  const connect = (): void => {
    const base = config.url.replace(/\/$/, "").replace(/^http/, "ws");
    const url = `${base}/v1/connector/ws?projectId=${encodeURIComponent(config.projectId)}&token=${encodeURIComponent(config.token)}`;
    const socket = new WebSocket(url);
    const bridge = createConnectorBridge({
      client,
      send: (event) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
      },
    });

    socket.addEventListener("open", () => {
      attempt = 0;
      socket.send(JSON.stringify({ type: "hello", v: CONNECTOR_PROTOCOL_VERSION }));
    });
    socket.addEventListener("message", (event) => {
      let message: ConnectorMessage;
      try {
        message = JSON.parse(String(event.data)) as ConnectorMessage;
      } catch {
        return;
      }
      void bridge.handle(message).catch(() => {});
    });
    socket.addEventListener("close", () => {
      const delay = backoffDelay(attempt);
      attempt += 1;
      console.error(`roast-connector disconnected; retrying in ${delay}ms`);
      setTimeout(connect, delay);
    });
    socket.addEventListener("error", () => socket.close());
  };

  connect();
}

try {
  run(parseArgs(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : "roast-connector failed");
  process.exit(1);
}
