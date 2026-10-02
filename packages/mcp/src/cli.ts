#!/usr/bin/env node
import { MCP_ENV } from "@slopkit/roast-providers";
import { forward, type JsonRpcMessage } from "./proxy.js";

const url = process.env[MCP_ENV.url];
const token = process.env[MCP_ENV.token];
if (!url || !token) {
  console.error(`roast-mcp requires ${MCP_ENV.url} and ${MCP_ENV.token}`);
  process.exit(1);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line) void handle(line);
    newline = buffer.indexOf("\n");
  }
});

const handle = async (line: string): Promise<void> => {
  let message: JsonRpcMessage;
  try {
    message = JSON.parse(line) as JsonRpcMessage;
  } catch {
    return;
  }
  try {
    const response = await forward(message, { url, token });
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  } catch (error) {
    if (message.id !== undefined) {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32000, message: error instanceof Error ? error.message : "proxy error" },
        })}\n`,
      );
    }
  }
};
