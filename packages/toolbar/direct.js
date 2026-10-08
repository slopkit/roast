/**
 * Direct ACP transport for the runtime's `/v1/acp` WebSocket.
 *
 * The browser authenticates with a short-lived, session-scoped token carried in
 * the WebSocket subprotocol (`rig.acp.token.<token>`). A first-message fallback
 * is available for runtimes that cannot read the handshake.
 *
 * A freshly created runtime session may still be `creating`, so the handshake
 * retries with backoff and keeps reporting `connecting` until the session is
 * ready (or `readyTimeoutMs` elapses). That lets the host open the chat and show
 * a loading status instead of an error.
 */

function selectPermissionOption(options) {
  return (
    options?.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ??
    options?.find((o) => o.kind === "reject_once" || o.kind === "reject_always")
  );
}

function tokenProtocol(token) {
  return token ? [`rig.acp.token.${token}`] : [];
}

export function createDirectAcp(options) {
  const Impl = options.WebSocketImpl ?? WebSocket;
  const useFirstMessage = options.firstMessage === true;
  const protocols = useFirstMessage
    ? ["rig.acp.first-message"]
    : tokenProtocol(options.token || "");
  const readyTimeoutMs = options.readyTimeoutMs ?? 90_000;
  const retryEnabled = options.retry !== false;
  const setTimeoutImpl = options.setTimeoutImpl ?? setTimeout;
  const clearTimeoutImpl = options.clearTimeoutImpl ?? clearTimeout;

  let socket = null;
  let handlers = null;
  let disposed = false;
  let connecting = false;
  let retryTimer = null;
  let nextId = 1;
  let sessionId = options.sessionId || "";
  const pending = new Map();

  const send = (message) => {
    socket?.send(JSON.stringify(message));
  };
  const request = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      send({ jsonrpc: "2.0", id, method, params });
    });
  };
  const failPending = (error) => {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  };
  const dispatch = (message) => {
    if (message.method) {
      if (message.method === "session/update") {
        if (message.params?.update !== undefined) handlers?.onUpdate(message.params.update);
        return;
      }
      if (message.method === "session/request_permission" && message.id != null) {
        const selected = selectPermissionOption(message.params?.options ?? []);
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            outcome: selected
              ? { outcome: "selected", optionId: selected.optionId }
              : { outcome: "cancelled" },
          },
        });
        return;
      }
      // `_`-prefixed extensions carry session data (context, git status, diffs).
      if (message.method.startsWith("_")) {
        handlers?.onNotification?.(message);
      }
      return;
    }
    if (message.id != null) {
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter.resolve(message);
      }
    }
  };

  // One logical connect, retrying the handshake while the session is not ready.
  const connect = () => {
    const deadline = Date.now() + readyTimeoutMs;
    let attempt = 0;
    return new Promise((resolve, reject) => {
      const start = () => {
        if (disposed) {
          reject(new Error("ACP connection closed"));
          return;
        }
        handlers?.onStatus("connecting");
        const current = new Impl(options.url, protocols);
        socket = current;
        let settled = false;
        const retryOrFail = (error) => {
          if (settled) return;
          settled = true;
          failPending(error);
          // Detach before closing so a retry does not surface a spurious
          // "closed" status.
          current.onopen = current.onmessage = current.onerror = current.onclose = null;
          try {
            current.close();
          } catch {
            /* already closed */
          }
          if (socket === current) socket = null;
          attempt += 1;
          const delay = Math.min(500 * 2 ** (attempt - 1), 5_000);
          if (!disposed && retryEnabled && Date.now() < deadline) {
            retryTimer = setTimeoutImpl(() => {
              retryTimer = null;
              start();
            }, delay);
          } else {
            handlers?.onError?.(error);
            handlers?.onStatus("error");
            reject(error);
          }
        };
        current.onopen = () => {
          void (async () => {
            try {
              const meta = useFirstMessage ? { sessionToken: options.token } : undefined;
              const init = await request("initialize", {
                protocolVersion: 1,
                clientInfo: {
                  name: options.clientName ?? "slopkit-roast-embed",
                  version: options.clientVersion ?? "0.1.0",
                },
                ...(meta ? { _meta: meta } : {}),
              });
              if (init.error || init.result?.protocolVersion !== 1) {
                throw new Error(init.error?.message ?? "ACP initialize failed");
              }
              let id = sessionId;
              if (id) {
                const loaded = await request("session/load", {
                  sessionId: id,
                  cwd: "/home/agent/workdir",
                  mcpServers: [],
                });
                if (loaded.error) throw new Error(loaded.error.message);
              } else {
                const created = await request("session/new", {
                  cwd: "/home/agent/workdir",
                  mcpServers: [],
                  ...(options.agent ? { _meta: { agent: options.agent } } : {}),
                });
                if (created.error || typeof created.result?.sessionId !== "string") {
                  throw new Error(created.error?.message ?? "ACP session/new failed");
                }
                id = created.result.sessionId;
                sessionId = id;
              }
              if (settled) return;
              settled = true;
              handlers?.onStatus("open");
              resolve(id);
            } catch (error) {
              retryOrFail(error);
            }
          })();
        };
        current.onmessage = (event) => {
          try {
            dispatch(JSON.parse(String(event.data)));
          } catch {
            /* ignore non-JSON frames */
          }
        };
        current.onerror = () => retryOrFail(new Error("ACP socket error"));
        current.onclose = () => {
          if (disposed) return;
          if (!settled) {
            retryOrFail(new Error("ACP socket closed before ready"));
            return;
          }
          handlers?.onStatus("closed");
        };
      };
      start();
    });
  };

  let ready = Promise.resolve("");

  const source = (nextHandlers) => {
    handlers = nextHandlers;
    if (!connecting) {
      connecting = true;
      ready = connect();
      ready.catch(() => {}).finally(() => {
        connecting = false;
      });
    }
    return () => {
      disposed = true;
      if (retryTimer) {
        clearTimeoutImpl(retryTimer);
        retryTimer = null;
      }
      failPending(new Error("ACP connection closed"));
      try {
        socket?.close();
      } catch {
        /* already closed */
      }
      socket = null;
    };
  };

  return {
    source,
    async prompt(text) {
      const id = await ready;
      const response = await request("session/prompt", {
        sessionId: id,
        prompt: [{ type: "text", text }],
      });
      if (response.error) return { stopReason: "error" };
      const stopReason = response.result?.stopReason;
      return { stopReason: typeof stopReason === "string" ? stopReason : "end_turn" };
    },
    async cancel() {
      const id = sessionId || (await ready.catch(() => undefined));
      if (id) send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: id } });
    },
    close() {
      disposed = true;
      if (retryTimer) {
        clearTimeoutImpl(retryTimer);
        retryTimer = null;
      }
      failPending(new Error("ACP connection closed"));
      try {
        socket?.close();
      } catch {
        /* already closed */
      }
      socket = null;
    },
    get sessionId() {
      return sessionId;
    },
  };
}

/** The `/v1/acp` WebSocket URL for a runtime base URL. */
export function acpWebSocketUrl(runtimeUrl) {
  const parsed = new URL(runtimeUrl, window.location.origin);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  const base = parsed.origin + parsed.pathname.replace(/\/$/, "");
  return `${base}/v1/acp`;
}
