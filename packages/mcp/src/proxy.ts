export interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

export interface ProxyOptions {
  url: string;
  token: string;
  fetch?: typeof fetch;
}

export async function forward(
  message: JsonRpcMessage,
  options: ProxyOptions,
): Promise<JsonRpcMessage | null> {
  const fetchFn = options.fetch ?? fetch;
  const response = await fetchFn(options.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.token}`,
    },
    body: JSON.stringify(message),
  });
  if (response.status === 202) return null;
  if (!response.ok) {
    return {
      jsonrpc: "2.0",
      id: message.id ?? null,
      error: { code: -32000, message: `roast mcp upstream ${response.status}` },
    };
  }
  return (await response.json()) as JsonRpcMessage;
}
