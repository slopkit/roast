/**
 * Direct ACP transport for the runtime's `/v1/acp` WebSocket.
 *
 * The browser authenticates with a short-lived, session-scoped token, which
 * rig's client sends in the first message.
 *
 * A freshly created runtime session may still be `creating`, so the handshake
 * retries with backoff and keeps reporting `connecting` until the session is
 * ready (or `readyTimeoutMs` elapses). That lets the host open the chat and show
 * a loading status instead of an error.
 */
import { openAcp } from "./runtime-acp.js";

function selectPermissionOption(options) {
  return (
    options?.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ??
    options?.find((o) => o.kind === "reject_once" || o.kind === "reject_always")
  );
}

export function createDirectAcp(options) {
  const readyTimeoutMs = options.readyTimeoutMs ?? 90_000;
  const retryEnabled = options.retry !== false;
  const setTimeoutImpl = options.setTimeoutImpl ?? setTimeout;
  const clearTimeoutImpl = options.clearTimeoutImpl ?? clearTimeout;

  let acp = null;
  let handlers = null;
  let disposed = false;
  let connecting = false;
  let retryTimer = null;
  let sessionId = options.sessionId || "";

  const onNotification = (message) => {
    if (message.method === "session/update") {
      if (message.params?.update !== undefined) handlers?.onUpdate(message.params.update);
    } else if (message.method.startsWith("_")) {
      // `_`-prefixed extensions carry session data (context, git status, diffs).
      handlers?.onNotification?.(message);
    }
  };
  const onRequest = (message) => {
    if (message.method !== "session/request_permission") return undefined;
    const selected = selectPermissionOption(message.params?.options ?? []);
    return {
      outcome: selected
        ? { outcome: "selected", optionId: selected.optionId }
        : { outcome: "cancelled" },
    };
  };

  // Open the socket and the session on it.
  const attempt = async () => {
    let ready = false;
    const current = await openAcp({
      url: options.url,
      token: options.token,
      client: {
        name: options.clientName ?? "slopkit-roast-embed",
        version: options.clientVersion ?? "0.1.0",
      },
      onNotification,
      onRequest,
      onClose: () => {
        if (ready) handlers?.onStatus("closed");
      },
      WebSocketImpl: options.WebSocketImpl,
    });
    try {
      if (disposed) throw new Error("ACP connection closed");
      acp = current;
      if (sessionId) {
        await current.load(sessionId);
      } else {
        const created = await current.call("session/new", {
          cwd: "/home/agent/workdir",
          mcpServers: [],
          ...(options.agent ? { _meta: { agent: options.agent } } : {}),
        });
        if (typeof created?.sessionId !== "string") throw new Error("ACP session/new failed");
        sessionId = created.sessionId;
      }
      ready = true;
    } catch (error) {
      current.close();
      throw error;
    }
  };

  // One logical connect, retrying the handshake while the session is not ready.
  const connect = async () => {
    const deadline = Date.now() + readyTimeoutMs;
    for (let delay = 500; ; delay = Math.min(delay * 2, 5_000)) {
      if (disposed) throw new Error("ACP connection closed");
      handlers?.onStatus("connecting");
      try {
        await attempt();
        handlers?.onStatus("open");
        return sessionId;
      } catch (error) {
        if (disposed) throw error;
        if (!retryEnabled || Date.now() >= deadline) {
          handlers?.onError?.(error);
          handlers?.onStatus("error");
          throw error;
        }
      }
      await new Promise((resolve) => {
        retryTimer = setTimeoutImpl(resolve, delay);
      });
      retryTimer = null;
    }
  };

  let ready = Promise.resolve("");

  const close = () => {
    disposed = true;
    if (retryTimer) {
      clearTimeoutImpl(retryTimer);
      retryTimer = null;
    }
    acp?.close();
    acp = null;
  };

  const source = (nextHandlers) => {
    handlers = nextHandlers;
    if (!connecting) {
      connecting = true;
      ready = connect();
      ready.catch(() => {}).finally(() => {
        connecting = false;
      });
    }
    return close;
  };

  return {
    source,
    async prompt(text) {
      const id = await ready;
      try {
        const { stopReason } = await acp.prompt(id, text);
        return { stopReason };
      } catch {
        return { stopReason: "error" };
      }
    },
    async cancel() {
      const id = sessionId || (await ready.catch(() => undefined));
      if (id) acp?.cancel(id);
    },
    close,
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
