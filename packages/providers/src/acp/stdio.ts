import { spawn as nodeSpawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type {
  AcpClient,
  AcpConnection,
  AcpConnectionStatus,
  AcpCreateSessionInput,
} from "./types.js";

export interface StdioChild {
  stdin: Writable;
  stdout: Readable;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "exit" | "error", listener: (arg: number | null | Error) => void): unknown;
}

export interface StdioAcpClientOptions {
  command: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  spawn?: (
    command: string,
    args: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv },
  ) => StdioChild;
  requestTimeoutMs?: number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface Session {
  child: StdioChild;
  sessionId: string;
  buffer: string;
  nextId: number;
  pending: Map<number, Pending>;
  handlers: {
    onUpdate(update: unknown): void;
    onStatus(status: AcpConnectionStatus): void;
  } | null;
  closed: boolean;
}

export class StdioAcpClient implements AcpClient {
  private readonly options: StdioAcpClientOptions;
  private readonly sessions = new Map<string, Session>();

  constructor(options: StdioAcpClientOptions) {
    this.options = options;
  }

  async createSession(input: AcpCreateSessionInput): Promise<{ sessionId: string }> {
    const spawnFn =
      this.options.spawn ??
      ((command, args, options) =>
        nodeSpawn(command, args, {
          cwd: options.cwd,
          env: options.env,
          stdio: ["pipe", "pipe", "inherit"],
        }) as unknown as StdioChild);
    const child = spawnFn(this.options.command, this.options.args ?? [], {
      cwd: this.options.cwd,
      env: { ...process.env, ...this.options.env, ...input.env },
    });
    const session: Session = {
      child,
      sessionId: "",
      buffer: "",
      nextId: 1,
      pending: new Map(),
      handlers: null,
      closed: false,
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.onData(session, chunk));
    child.on("exit", () => {
      this.dispose(session, new Error("ACP process exited"), "closed");
    });
    child.on("error", (arg) => {
      const error = arg instanceof Error ? arg : new Error(String(arg));
      this.dispose(session, error, "error");
    });

    try {
      await this.request(session, "initialize", { protocolVersion: 1, clientCapabilities: {} });
      const result = (await this.request(session, "session/new", {
        cwd: this.options.cwd ?? process.cwd(),
        mcpServers: input.mcpServers ?? [],
      })) as { sessionId?: string };
      if (!result?.sessionId) throw new Error("session/new did not return a sessionId");
      session.sessionId = result.sessionId;
      this.sessions.set(result.sessionId, session);
      return { sessionId: result.sessionId };
    } catch (error) {
      if (!session.closed) session.closed = true;
      child.kill();
      throw error;
    }
  }

  connect(
    sessionId: string,
    handlers: {
      onUpdate(update: unknown): void;
      onStatus(status: AcpConnectionStatus): void;
    },
  ): Promise<AcpConnection> {
    const session = this.sessions.get(sessionId);
    if (!session) return Promise.reject(new Error("Unknown stdio session"));
    session.handlers = handlers;
    handlers.onStatus("open");
    return Promise.resolve({
      prompt: async (text) => {
        const result = (await this.request(session, "session/prompt", {
          sessionId,
          prompt: [{ type: "text", text }],
        })) as { stopReason?: string };
        return { stopReason: result?.stopReason ?? "end_turn" };
      },
      cancel: async () => {
        this.notify(session, "session/cancel", { sessionId });
      },
      close: () => {
        if (session.closed) return;
        this.dispose(session, new Error("ACP connection closed"), "closed");
        session.child.kill();
      },
    });
  }

  private dispose(session: Session, error: Error, status: AcpConnectionStatus): void {
    this.sessions.delete(session.sessionId);
    const wasClosed = session.closed;
    session.closed = true;
    for (const pending of session.pending.values()) pending.reject(error);
    session.pending.clear();
    if (!wasClosed) session.handlers?.onStatus(status);
  }

  private request(session: Session, method: string, params: unknown): Promise<unknown> {
    if (session.closed || session.child.stdin.writable === false) {
      return Promise.reject(new Error("ACP process is not running"));
    }
    const id = session.nextId++;
    const timeoutMs = this.options.requestTimeoutMs ?? 120_000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        reject(new Error(`ACP ${method} timed out`));
      }, timeoutMs);
      session.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      if (!this.write(session, { jsonrpc: "2.0", id, method, params })) {
        session.pending.delete(id);
        clearTimeout(timer);
        reject(new Error("ACP process is not running"));
      }
    });
  }

  private notify(session: Session, method: string, params: unknown): void {
    this.write(session, { jsonrpc: "2.0", method, params });
  }

  private write(session: Session, message: unknown): boolean {
    if (session.closed || session.child.stdin.writable === false) return false;
    session.child.stdin.write(`${JSON.stringify(message)}\n`);
    return true;
  }

  private onData(session: Session, chunk: string): void {
    session.buffer += chunk;
    let newline = session.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = session.buffer.slice(0, newline).trim();
      session.buffer = session.buffer.slice(newline + 1);
      if (line) this.dispatch(session, line);
      newline = session.buffer.indexOf("\n");
    }
  }

  private dispatch(session: Session, line: string): void {
    let message: {
      id?: number;
      method?: string;
      params?: { update?: unknown };
      result?: unknown;
      error?: { message?: string };
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method === "session/update") {
      session.handlers?.onUpdate(message.params?.update);
      return;
    }
    if (typeof message.id === "number") {
      const request = session.pending.get(message.id);
      if (!request) return;
      session.pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message ?? "ACP error"));
      else request.resolve(message.result);
    }
  }
}
