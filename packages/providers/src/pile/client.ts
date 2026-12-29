import type { ProjectRecord } from "../types.ts";

const TIMEOUT_MS = 15_000;
/** More pages of a log than this are not read: it would hold up every status request. */
const MAX_LOG_PAGES = 50;
const LOG_PAGE = 200;

/** One repository in Pile, as Roast's token sees it. */
export interface PileContext {
  token: string;
  remoteUrl: string;
  /** Slug of the Organisation, the first part of the project's path. */
  org: string;
  repoId: string;
}

export interface PileActor {
  person: string | null;
  agent: string | null;
}

/** The part of a Thread's log entry that Roast reads. */
export interface PileEntry {
  seq: number;
  at: string;
  actor: PileActor;
  kind: string;
  body: Record<string, unknown>;
}

export interface PileThreadSummary {
  id: string;
  title: string;
  project: string;
  state: "waiting" | "working" | "settled";
  touched: string;
}

export interface PileThread extends PileThreadSummary {
  repos: Array<{ repo: string; branch: string; head: string | null; landed: string | null }>;
}

export interface PileEnvironment {
  kind: string;
  url: string | null;
  thread: string | null;
  state: string;
  updated: string;
}

export interface PileCheckSet {
  commit: string;
  state: string;
  created: string;
  runs?: Array<{ name: string; state: string }>;
}

/** Whom a token belongs to, and what it may do. */
export interface PileToken {
  org_slug: string;
  holder: PileActor;
  scope: { level: string; repos: string[] | null; manage: boolean; release: boolean };
}

export interface PileProjectSummary {
  id: string;
  path_with_namespace: string;
  name: string;
}

export class PileError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(`Pile API ${status}: ${message}`);
    this.name = "PileError";
    this.status = status;
  }
}

export function pileContext(project: ProjectRecord): PileContext {
  return {
    token: project.accessToken,
    remoteUrl: project.remoteUrl.replace(/\/+$/, ""),
    org: project.projectPath.split("/")[0] ?? "",
    repoId: project.remoteProjectId,
  };
}

type Credentials = Pick<PileContext, "remoteUrl" | "token">;

async function request(ctx: Credentials, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`${ctx.remoteUrl}/api${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${ctx.token}`,
      Accept: "application/json",
      ...(init.headers as Record<string, string> | undefined),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    const text = await response.text();
    let message = text.slice(0, 300);
    try {
      message = String((JSON.parse(text) as { message?: unknown }).message ?? message);
    } catch {
      // Not Pile's own answer; the text says more than nothing.
    }
    throw new PileError(response.status, message);
  }
  return response;
}

async function get<T>(ctx: Credentials, path: string): Promise<T> {
  return (await request(ctx, path)).json() as Promise<T>;
}

const org = (ctx: PileContext) => `/${encodeURIComponent(ctx.org)}`;
const threadPath = (ctx: PileContext, thread: string) =>
  `${org(ctx)}/threads/${encodeURIComponent(thread)}`;

export function threadUrl(ctx: PileContext, thread: string, seq?: number): string {
  return `${ctx.remoteUrl}${threadPath(ctx, thread)}${seq === undefined ? "" : `#e${seq}`}`;
}

export const fetchThread = (ctx: PileContext, thread: string) =>
  get<PileThread>(ctx, threadPath(ctx, thread));

export const fetchThreads = (ctx: PileContext, state: "waiting" | "working") =>
  get<PileThreadSummary[]>(ctx, `${org(ctx)}/threads?state=${state}&limit=200`);

export const fetchProjects = (ctx: PileContext) =>
  get<Array<{ id: string; repos: string[] }>>(ctx, `${org(ctx)}/projects`);

export const fetchEnvironments = (ctx: PileContext, thread?: string) =>
  get<PileEnvironment[]>(
    ctx,
    `${org(ctx)}/environments?${new URLSearchParams({ repo: ctx.repoId, ...(thread ? { thread } : {}) })}`,
  );

export const fetchCheckSets = (ctx: PileContext, thread: string) =>
  get<PileCheckSet[]>(
    ctx,
    `${org(ctx)}/check-sets?${new URLSearchParams({ repo: ctx.repoId, thread, limit: "1" })}`,
  );

export async function fetchRepoFile(
  ctx: PileContext,
  ref: string,
  path: string,
): Promise<string | null> {
  const query = new URLSearchParams({ ref, path });
  try {
    const response = await request(
      ctx,
      `${org(ctx)}/repos/${encodeURIComponent(ctx.repoId)}/file?${query}`,
      { headers: { Accept: "*/*" } },
    );
    return await response.text();
  } catch (error) {
    if (error instanceof PileError) return null;
    throw error;
  }
}

/** The Thread's shared conversation, oldest first, from after a position. */
export async function fetchLog(ctx: PileContext, thread: string, after = 0): Promise<PileEntry[]> {
  const entries: PileEntry[] = [];
  let from = after;
  for (let page = 0; page < MAX_LOG_PAGES; page++) {
    const next = await get<PileEntry[]>(
      ctx,
      `${threadPath(ctx, thread)}/entries?after=${from}&limit=${LOG_PAGE}`,
    );
    const last = next.at(-1);
    if (!last || last.seq <= from) break;
    entries.push(...next);
    from = last.seq;
  }
  return entries;
}

/** The newest position of a Thread's log. */
export async function lastPosition(ctx: PileContext, thread: string): Promise<number> {
  const newest = await get<PileEntry[]>(ctx, `${threadPath(ctx, thread)}/entries?limit=1`);
  return newest.at(-1)?.seq ?? 0;
}

export async function sendMessage(ctx: PileContext, thread: string, text: string): Promise<void> {
  await request(ctx, `${threadPath(ctx, thread)}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // Without `to`: from an agent that is a line in the log and starts nobody's Turn.
    body: JSON.stringify({ text, delivery: "queue" }),
  });
}

export async function addArtifact(
  ctx: PileContext,
  thread: string,
  artifact: { name: string; detail: string; contentType: string; bytes: Uint8Array },
): Promise<void> {
  const query = new URLSearchParams({ name: artifact.name, kind: "image", detail: artifact.detail });
  await request(ctx, `${threadPath(ctx, thread)}/artifacts?${query}`, {
    method: "POST",
    headers: { "Content-Type": artifact.contentType },
    body: Buffer.from(artifact.bytes),
  });
}

export const fetchToken = (ctx: Credentials) => get<PileToken>(ctx, "/token");

/** Why Roast does not work with a token, or null when it does. */
export function tokenProblem(token: PileToken): string | null {
  if (!token.holder.agent) {
    // A person's words would be shown as theirs, wake agents and answer questions.
    return "This token speaks for a person. Make an agent for Roast in Pile, and a token for that agent.";
  }
  const { scope } = token;
  if (scope.level === "admin" || scope.manage || scope.release || scope.repos === null) {
    return "This token may do more than Roast needs. Make one with the level `write`, for the repositories of this project only, without managing and releasing.";
  }
  if (scope.level !== "write") {
    return "This token may only read. Roast needs the level `write` to put comments into a Thread.";
  }
  return null;
}

// Whom a token belongs to never changes, and every status request asks for it.
const agents = new Map<string, string>();

/** The agent that Roast speaks as. Throws when the token is not fit for that. */
export async function ownAgent(ctx: PileContext): Promise<string> {
  const key = `${ctx.remoteUrl}\n${ctx.token}`;
  const known = agents.get(key);
  if (known) return known;
  const token = await fetchToken(ctx);
  const problem = tokenProblem(token);
  if (problem) throw new Error(problem);
  agents.set(key, token.holder.agent!);
  return token.holder.agent!;
}

/** The repositories a token reaches, in the shape of the admin's project picker. */
export async function listAccessiblePileProjects(
  remoteUrl: string,
  accessToken: string,
): Promise<PileProjectSummary[]> {
  const ctx = { remoteUrl: remoteUrl.replace(/\/+$/, ""), token: accessToken };
  const token = await fetchToken(ctx);
  const problem = tokenProblem(token);
  if (problem) throw new Error(problem);
  const slug = token.org_slug;
  const repos = await get<Array<{ id: string; path: string }>>(ctx, `/${encodeURIComponent(slug)}/repos`);
  return repos
    // A public repository is listed too, but the token cannot write there.
    .filter((repo) => token.scope.repos?.includes(repo.id))
    .map((repo) => ({ id: repo.id, path_with_namespace: `${slug}/${repo.path}`, name: repo.path }))
    .sort((a, b) => a.path_with_namespace.localeCompare(b.path_with_namespace));
}
