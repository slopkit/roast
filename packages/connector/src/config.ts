export type ConnectorTarget =
  | { kind: "stdio"; command: string; args: string[] }
  | { kind: "http"; baseUrl: string };

export interface ConnectorConfig {
  url: string;
  projectId: string;
  token: string;
  target: ConnectorTarget;
  cwd?: string;
  logLevel: "debug" | "info" | "warn" | "error";
  httpToken?: string;
}

function one(flags: Map<string, string[]>, name: string): string | undefined {
  return flags.get(name)?.at(-1);
}

export function parseArgs(argv: string[]): ConnectorConfig {
  const flags = new Map<string, string[]>();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) throw new Error(`Unexpected argument: ${key}`);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${key} requires a value`);
    const name = key.slice(2);
    const list = flags.get(name) ?? [];
    list.push(value);
    flags.set(name, list);
    index += 1;
  }
  const url = one(flags, "url");
  const projectId = one(flags, "project");
  const token = one(flags, "token");
  if (!url || !projectId || !token) {
    throw new Error("--url, --project and --token are required");
  }
  const agent = one(flags, "agent");
  const http = one(flags, "http");
  if (Boolean(agent) === Boolean(http)) {
    throw new Error("provide exactly one of --agent or --http");
  }
  const target: ConnectorTarget = agent
    ? { kind: "stdio", command: agent, args: flags.get("arg") ?? [] }
    : { kind: "http", baseUrl: http! };
  const logLevel = (one(flags, "log-level") ?? "info") as ConnectorConfig["logLevel"];
  return {
    url,
    projectId,
    token,
    target,
    cwd: one(flags, "cwd"),
    logLevel,
    httpToken: one(flags, "http-token"),
  };
}
