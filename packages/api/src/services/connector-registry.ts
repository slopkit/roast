import type { ConnectorMessage, ConnectorSocket } from "@slopkit/roast-providers";

export interface LiveSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface ConnectorRegistry {
  register(projectId: string, socket: LiveSocket): ConnectorSocket;
  handleMessage(projectId: string, socket: LiveSocket, raw: string): void;
  handleClose(projectId: string, socket: LiveSocket): void;
  isOnline(projectId: string): boolean;
  socketFor(projectId: string): ConnectorSocket | null;
  onConnect(listener: (projectId: string) => void): () => void;
}

interface Entry {
  raw: LiveSocket;
  client: ConnectorSocket;
  messageListeners: Set<(message: ConnectorMessage) => void>;
  closeListeners: Set<(error?: Error) => void>;
}

export function createConnectorRegistry(): ConnectorRegistry {
  const entries = new Map<string, Entry>();
  const connectListeners = new Set<(projectId: string) => void>();

  return {
    register(projectId, raw) {
      const existing = entries.get(projectId);
      if (existing) {
        entries.delete(projectId);
        existing.raw.close(4000, "replaced by a new connector");
        for (const listener of existing.closeListeners) listener();
      }
      const messageListeners = new Set<(message: ConnectorMessage) => void>();
      const closeListeners = new Set<(error?: Error) => void>();
      const client: ConnectorSocket = {
        send(message) {
          if (entries.get(projectId)?.raw !== raw) return;
          raw.send(JSON.stringify(message));
        },
        onMessage(listener) {
          messageListeners.add(listener);
          return () => messageListeners.delete(listener);
        },
        onClose(listener) {
          closeListeners.add(listener);
          return () => closeListeners.delete(listener);
        },
        isOpen() {
          return entries.get(projectId)?.raw === raw;
        },
      };
      entries.set(projectId, { raw, client, messageListeners, closeListeners });
      for (const listener of connectListeners) listener(projectId);
      return client;
    },
    handleMessage(projectId, socket, raw) {
      const entry = entries.get(projectId);
      if (!entry || entry.raw !== socket) return;
      let message: ConnectorMessage;
      try {
        message = JSON.parse(raw) as ConnectorMessage;
      } catch {
        return;
      }
      for (const listener of entry.messageListeners) listener(message);
    },
    handleClose(projectId, socket) {
      const entry = entries.get(projectId);
      if (!entry || entry.raw !== socket) return;
      entries.delete(projectId);
      for (const listener of entry.closeListeners) listener();
    },
    isOnline(projectId) {
      return entries.has(projectId);
    },
    socketFor(projectId) {
      return entries.get(projectId)?.client ?? null;
    },
    onConnect(listener) {
      connectListeners.add(listener);
      return () => connectListeners.delete(listener);
    },
  };
}
