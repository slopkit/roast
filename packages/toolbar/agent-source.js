const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_STALE_MS = 75_000;
const DEFAULT_RECONNECT_MS = 2_000;

/**
 * A ChatSource over the review WebSocket. The review socket multiplexes
 * messages; only `{type:"event"}` carries raw ACP updates.
 */
export function createAgentSource(options) {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const reconnectMs = options.reconnectMs ?? DEFAULT_RECONNECT_MS;
  const Impl = options.WebSocketImpl ?? WebSocket;
  const timers = options.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
  };

  return (handlers) => {
    let stopped = false;
    let opened = false;
    let lastSeq = 0;
    let socket = null;
    let heartbeat;
    let stale;
    let reconnect;

    const clearTimers = () => {
      if (heartbeat !== undefined) timers.clearInterval(heartbeat);
      if (stale !== undefined) timers.clearTimeout(stale);
      if (reconnect !== undefined) timers.clearTimeout(reconnect);
      heartbeat = stale = reconnect = undefined;
    };
    const detach = () => {
      if (!socket) return;
      socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null;
      try { socket.close(); } catch { /* already closed */ }
      socket = null;
    };
    const scheduleReconnect = () => {
      clearTimers();
      detach();
      if (stopped) return;
      handlers.onStatus("closed");
      reconnect = timers.setTimeout(() => { reconnect = undefined; connect(); }, reconnectMs);
    };
    const armStale = () => {
      if (stale !== undefined) timers.clearTimeout(stale);
      stale = timers.setTimeout(scheduleReconnect, staleMs);
    };
    function connect() {
      clearTimers();
      detach();
      if (stopped) return;
      handlers.onStatus("connecting");
      opened = false;
      socket = new Impl(options.url);
      socket.onopen = () => {
        if (stopped) return;
        opened = true;
        handlers.onStatus("open");
        heartbeat = timers.setInterval(() => {
          try { socket?.send(JSON.stringify({ type: "ping" })); } catch { /* closed */ }
        }, heartbeatMs);
        armStale();
      };
      socket.onclose = () => {
        if (stopped) return;
        if (!opened) {
          stopped = true;
          clearTimers();
          detach();
          handlers.onStatus("error");
          return;
        }
        scheduleReconnect();
      };
      socket.onerror = (error) => {
        if (stopped) return;
        handlers.onStatus("error");
        handlers.onError?.(error);
      };
      socket.onmessage = (ev) => {
        armStale();
        let msg;
        try { msg = JSON.parse(String(ev.data)); } catch { return; }
        if (typeof msg !== "object" || msg === null) return;
        if (msg.type === "ping") {
          try { socket?.send(JSON.stringify({ type: "pong" })); } catch { /* closed */ }
          return;
        }
        if (msg.type === "pong") return;
        if (msg.type === "event" && typeof msg.event === "object" && msg.event !== null && "update" in msg.event) {
          if (typeof msg.event.seq === "number") {
            if (msg.event.seq <= lastSeq) return;
            lastSeq = msg.event.seq;
          }
          handlers.onUpdate(msg.event.update);
        }
      };
    }
    connect();
    return () => {
      stopped = true;
      clearTimers();
      detach();
    };
  };
}
