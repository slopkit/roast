import type {
  ChangeRequestSummary,
  CommentView,
  CreateChangeRequestResult,
  GuestComment,
  GuestCommentReceipt,
  HostRecord,
  MergeRequestStatus,
  PreviewInfo,
  ProjectRecord,
  ReviewComment,
  ReviewMeta,
  ReviewProvider,
  ReviewState,
  Screenshot,
  SubmitResult,
} from "../types.ts";
import { randomUUID } from "node:crypto";
import { STATUS_CHANGING, STATUS_READY } from "../gitlab/status-labels.ts";
import { issueChangeRequestToken } from "../token.ts";
import {
  PileError,
  addArtifact,
  fetchCheckSets,
  fetchEnvironments,
  fetchLog,
  fetchProjects,
  fetchRepoFile,
  fetchTemplates,
  fetchThread,
  fetchThreads,
  fetchToken,
  lastPosition,
  ownAgent,
  ownHolder,
  pileContext,
  sendMessage,
  startThread,
  threadUrl,
  tokenProblem,
  type PileCheckSet,
  type PileContext,
  type PileEnvironment,
  type PileThread,
  type PileWorkflow,
} from "./client.ts";
import {
  COMMENT_ID,
  formatAnswer,
  formatChange,
  formatComment,
  formatStart,
  markerOf,
  readConversation,
  toIncoming,
  type CommentInLog,
} from "./conversation.ts";

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/**
 * Workflow Templates for feedback, the first one there counts. Pile brings the
 * second along: in it a person chooses the Workflow that the Thread goes on with.
 */
const TEMPLATES = ["roast", "feedback"];

/** On an older Pile without either, a person decides before anything happens. */
const LOOK_FIRST = {
  name: "Look first",
  about: "Somebody left feedback in Roast. A person decides what becomes of it.",
  stages: [
    {
      id: "look",
      name: "Look",
      goal: "It is decided what becomes of this feedback.",
      owner: "starter",
    },
  ],
};

/** Whether an agent has a Stage that nothing comes before. */
function agentBegins({ stages, edges = [] }: PileWorkflow): boolean {
  const later = new Set(edges.filter((edge) => !edge.back).map((edge) => edge.to));
  return stages.some((stage) => !later.has(stage.id) && stage.owner.startsWith("agent:"));
}

/** What Roast calls a preview that Pile has in one of its states. */
const PREVIEW_STATES: Record<string, string> = {
  up: "deployed",
  starting: "deploying",
  failed: "failed",
};

const PIPELINE_STATES: Record<string, string> = {
  passed: "success",
  cancelled: "canceled",
  queued: "pending",
};
const FINISHED = new Set(["passed", "failed", "cancelled"]);

/** Where a comment is in Pile, or why it is not there. */
export interface PileDelivery {
  id: string;
  seq?: number;
  error?: string;
}

/** A review link names a Thread; the comment's position makes it unique. */
export const discussionId = (thread: string, seq: number) => `${thread}:${seq}`;

export function threadState(thread: PileThread, repoId: string): "opened" | "closed" | "merged" {
  if (thread.state !== "settled") return "opened";
  return thread.repos.some((repo) => repo.repo === repoId && repo.landed) ? "merged" : "closed";
}

function pipelineOf(set: PileCheckSet | undefined, webUrl: string): MergeRequestStatus["pipeline"] {
  if (!set) return null;
  const runs = set.runs ?? [];
  return {
    // Roast compares numbers to see that a newer one ran. Pile's ids are not
    // numbers, and no two sets of one repository begin in the same millisecond.
    id: Date.parse(set.created) || 0,
    status: PIPELINE_STATES[set.state] ?? set.state,
    webUrl,
    sha: set.commit,
    createdAt: set.created,
    totalJobs: runs.length,
    finishedJobs: runs.filter((run) => FINISHED.has(run.state)).length,
    runningJob: runs.find((run) => run.state === "running")?.name ?? null,
  };
}

/** The newest preview that has not been stopped. */
function previewOf(environments: PileEnvironment[], thread: string): PileEnvironment | undefined {
  return environments
    .filter((e) => e.thread === thread && e.kind === "preview" && e.state in PREVIEW_STATES)
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))[0];
}

function previewUrl(environment: PileEnvironment | undefined): string | null {
  return environment?.url && /^https?:\/\//i.test(environment.url) ? environment.url : null;
}

function onlyInPile(what: string, url: string): never {
  throw new Error(`${what} in Pile: ${url}`);
}

/**
 * Pile as the host of a review. A Thread is what a merge request is on GitLab,
 * and comments are messages of Roast's own agent in it. Roast decides nothing
 * there: its token is no person's, so it cannot approve, land or answer.
 */
export class PileProvider implements ReviewProvider {
  private readonly ctx: PileContext;
  private readonly project: ProjectRecord;

  constructor(project: ProjectRecord) {
    this.ctx = pileContext(project);
    this.project = project;
  }

  async validateCredentials(): Promise<{ ok: boolean; error?: string }> {
    try {
      const token = await fetchToken(this.ctx);
      const problem = tokenProblem(token);
      if (problem) return { ok: false, error: problem };
      if (token.org_slug !== this.ctx.org || !token.scope.repos?.includes(this.ctx.repoId)) {
        return { ok: false, error: "This token does not reach the project's repository." };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Validation failed" };
    }
  }

  fetchFile(ref: string, path: string): Promise<string | null> {
    return fetchRepoFile(this.ctx, ref, path);
  }

  /** Each comment as a message, one after the other so that they stay in order. */
  async deliver(
    thread: string,
    comments: Array<{
      comment: ReviewComment;
      author?: string;
      screenshot?: Screenshot;
      view?: CommentView;
    }>,
    preview?: string,
  ): Promise<PileDelivery[]> {
    const results: PileDelivery[] = [];
    const before = await this.reach(thread);
    for (const { comment, author, screenshot, view } of comments) {
      if (!COMMENT_ID.test(comment.id)) {
        results.push({ id: comment.id, error: "Pile does not take a comment with this id" });
        continue;
      }
      try {
        const text = formatComment(
          toIncoming(comment, {
            author,
            previewUrl: preview,
            view,
            ...(screenshot
              ? { screenshot: await this.keepScreenshot(thread, comment.id, screenshot) }
              : {}),
          }),
        );
        await sendMessage(this.ctx, thread, text);
        results.push({ id: comment.id });
      } catch (error) {
        results.push({
          id: comment.id,
          error: error instanceof Error ? error.message : "Delivery failed",
        });
      }
    }
    return this.positions(thread, before, results);
  }

  async submitReview(meta: ReviewMeta, comments: ReviewComment[]): Promise<SubmitResult> {
    const delivered = await this.deliver(
      meta.mrIid,
      comments.map((comment) => ({ comment })),
      meta.previewUrl,
    );
    const located = delivered.filter((entry) => entry.seq !== undefined);
    return {
      discussions: located.map((entry) => ({ id: discussionId(meta.mrIid, entry.seq!) })),
      labelUpdate: null,
      statusLabel: STATUS_CHANGING,
      located: located.length,
      total: comments.length,
      baselinePipelineId: null,
      automationTrigger: null,
    };
  }

  async answer(
    thread: string,
    answer: Parameters<typeof formatAnswer>[0],
  ): Promise<PileDelivery> {
    if (!COMMENT_ID.test(answer.id) || !COMMENT_ID.test(answer.parentId)) {
      return { id: answer.id, error: "Pile does not take an answer with this id" };
    }
    const before = await this.reach(thread);
    await sendMessage(this.ctx, thread, formatAnswer(answer));
    const [result] = await this.positions(thread, before, [{ id: answer.id }]);
    return result;
  }

  /** Says in the Thread that a comment is resolved, open again or taken back. */
  async change(thread: string, id: string, change: Parameters<typeof formatChange>[1]) {
    if (!COMMENT_ID.test(id)) return;
    const { comments } = await this.conversation(thread);
    const now = comments.find((comment) => comment.id === id);
    // Nothing to say when the Thread never had it or says so already.
    if (!now || (change === "open") === (now.state !== "resolved")) return;
    await sendMessage(this.ctx, thread, formatChange(id, change));
  }

  async conversation(thread: string) {
    const [agent, log] = await Promise.all([ownAgent(this.ctx), fetchLog(this.ctx, thread)]);
    return readConversation(log, { agent, repoId: this.ctx.repoId });
  }

  async fetchReviewState(meta: ReviewMeta): Promise<ReviewState> {
    const { comments } = await this.conversation(meta.mrIid);
    return {
      active: comments.length > 0,
      submittedAt: null,
      baselinePipelineId: null,
      reviewState: stateLabel(comments),
      statusLabel: stateLabel(comments),
      summaryNoteId: null,
      items: [],
    };
  }

  async fetchStatus(
    meta: ReviewMeta,
  ): Promise<MergeRequestStatus & { record: HostRecord }> {
    const id = meta.mrIid;
    const [thread, sets, { comments }] = await Promise.all([
      fetchThread(this.ctx, id),
      fetchCheckSets(this.ctx, id).catch(() => []),
      this.conversation(id),
    ]);
    const url = threadUrl(this.ctx, id);
    const label = stateLabel(comments);
    const repo = thread.repos.find((entry) => entry.repo === this.ctx.repoId);
    return {
      mr: {
        state: threadState(thread, this.ctx.repoId),
        sha: repo?.head ?? "",
        // Who may approve what is Pile's to know. Roast sends people there.
        approved: false,
        approvedByCursor: false,
        approvers: [],
        cursorBotUsername: "",
        webUrl: url,
        labels: label ? [label] : [],
      },
      pipeline: pipelineOf(sets[0], `${url}/status`),
      record: { ref: url, data: thread as unknown as Record<string, unknown> },
    };
  }

  async fetchPreviewInfo(meta: ReviewMeta, record?: HostRecord): Promise<PreviewInfo> {
    const id = meta.mrIid;
    const url = threadUrl(this.ctx, id);
    const [thread, environments] = await Promise.all([
      record?.ref === url
        ? (record.data as unknown as PileThread)
        : fetchThread(this.ctx, id),
      fetchEnvironments(this.ctx, id),
    ]);
    const preview = previewOf(environments, id);
    const address = previewUrl(preview);
    return {
      previewUrl: address,
      status: preview ? PREVIEW_STATES[preview.state] : null,
      deployed: preview?.state === "up" && address !== null,
      mrUrl: url,
      branch: thread.repos.find((repo) => repo.repo === this.ctx.repoId)?.branch ?? "",
      title: thread.title,
      state: threadState(thread, this.ctx.repoId),
    };
  }

  /** The open Threads of the projects that this repository is in, newest first. */
  async listChangeRequests(): Promise<ChangeRequestSummary[]> {
    const [waiting, working, projects, environments] = await Promise.all([
      fetchThreads(this.ctx, "waiting"),
      fetchThreads(this.ctx, "working"),
      fetchProjects(this.ctx),
      fetchEnvironments(this.ctx),
    ]);
    const ours = new Set(
      projects.filter((p) => p.repos.includes(this.ctx.repoId)).map((p) => p.id),
    );
    return [...waiting, ...working]
      .filter((thread) => ours.has(thread.project))
      .sort((a, b) => Date.parse(b.touched) - Date.parse(a.touched))
      .map((thread) => {
        const preview = previewOf(environments, thread.id);
        const address = previewUrl(preview);
        return {
          mrIid: thread.id,
          branch: "",
          title: thread.title,
          mrUrl: threadUrl(this.ctx, thread.id),
          updatedAt: thread.touched,
          previewUrl: address,
          previewStatus: preview ? PREVIEW_STATES[preview.state] : null,
          deployed: preview?.state === "up" && address !== null,
        };
      });
  }

  /**
   * Starts the Thread that holds somebody's feedback. Their words set no agent
   * to work: the first Stage belongs to the person whom Roast's token acts for.
   */
  async createChangeRequest(
    _meta?: ReviewMeta,
    { title, page }: { title?: string; page?: string } = {},
  ): Promise<CreateChangeRequestResult> {
    // Without feedback there is nothing for that person to look at.
    if (!title?.trim()) {
      return onlyInPile("Start the Thread", `${this.ctx.remoteUrl}/${this.ctx.org}/new`);
    }
    const { person } = await ownHolder(this.ctx);
    if (!person) {
      throw new Error(
        "Roast's token acts for nobody, so nobody would look at the feedback. Make a new one yourself in Pile, for Roast's agent.",
      );
    }
    const ours = (await fetchProjects(this.ctx)).filter((p) => p.repos.includes(this.ctx.repoId));
    const home = ours.find((p) => p.stack === null) ?? ours[0];
    if (!home) throw new Error("Pile shows Roast no project with this repository.");
    const there = await fetchTemplates(this.ctx, home.id);
    const template = TEMPLATES.map((name) => there.find((t) => t.name === name)).find(Boolean);
    if (template && !template.workflow) {
      throw new Error(`The workflow \`${template.name}\` in Pile has a mistake: ${template.error}`);
    }
    const workflow = template?.workflow ?? LOOK_FIRST;
    if (agentBegins(workflow)) {
      throw new Error(
        `The workflow \`${template?.name}\` in Pile begins with an agent. Its first stage has to belong to a person, because anybody who sees the page can write feedback.`,
      );
    }
    const thread = await startThread(this.ctx, {
      ...formatStart({ title, page }),
      project: home.id,
      repos: [this.ctx.repoId],
      workflow,
      ...(template ? { template: template.name } : {}),
    });
    const url = threadUrl(this.ctx, thread.id);
    return {
      mrIid: thread.id,
      branch: thread.repos.find((repo) => repo.repo === this.ctx.repoId)?.branch ?? "",
      title: thread.title,
      mrUrl: url,
      webUrl: url,
      token: this.issueChangeRequestToken(
        this.project.remoteProjectId,
        thread.id,
        this.project.reviewSecret,
      ),
    };
  }

  async approve(meta: ReviewMeta): Promise<never> {
    return onlyInPile("Approve", threadUrl(this.ctx, meta.mrIid));
  }

  async merge(meta: ReviewMeta): Promise<never> {
    return onlyInPile("Land it", threadUrl(this.ctx, meta.mrIid));
  }

  async removeComment(
    meta: ReviewMeta,
    item: { id: string; discussionId: string; resolved?: boolean },
  ): Promise<{ discussionId: string }> {
    // A Thread's log keeps everything, so this is said and not deleted.
    await this.change(meta.mrIid, item.id, "removed");
    return { discussionId: item.discussionId };
  }

  issueChangeRequestToken(
    projectId: string,
    changeRequestId: string,
    secret: string,
    ttlSeconds?: number,
  ): string {
    return issueChangeRequestToken(secret, projectId, changeRequestId, ttlSeconds);
  }

  async postGuestComment(thread: string, comment: GuestComment): Promise<GuestCommentReceipt> {
    const id = `guest-${randomUUID()}`;
    const before = await this.reach(thread);
    const text = formatComment({
      id,
      author: comment.author,
      location: comment.location,
      body: comment.body,
      ...(comment.screenshot
        ? { screenshot: await this.keepScreenshot(thread, id, comment.screenshot) }
        : {}),
    });
    await sendMessage(this.ctx, thread, text);
    const [{ seq }] = await this.positions(thread, before, [{ id }]);
    return {
      id: seq === undefined ? "" : discussionId(thread, seq),
      url: threadUrl(this.ctx, thread, seq),
    };
  }

  changeRequestUrl(thread: string): string {
    return threadUrl(this.ctx, thread);
  }

  /** The Thread's last position, once the token was found fit to speak there. */
  private async reach(thread: string): Promise<number> {
    await ownAgent(this.ctx);
    try {
      return await lastPosition(this.ctx, thread);
    } catch (error) {
      if (error instanceof PileError && error.status === 404) {
        throw new Error(
          "Pile does not show this Thread to Roast. The token has to reach every repository that the Thread works on.",
        );
      }
      throw error;
    }
  }

  /** Name of the Artifact, or null: a comment matters more than its picture. */
  private async keepScreenshot(
    thread: string,
    id: string,
    { contentType, bytes }: Screenshot,
  ): Promise<string | null> {
    const extension = EXTENSIONS[contentType];
    if (!extension) return null;
    const name = `roast-${id}.${extension}`;
    try {
      await addArtifact(this.ctx, thread, {
        name,
        detail: `Screenshot of the Roast comment ${id}, as the visitor sent it`,
        contentType,
        bytes,
      });
      return name;
    } catch {
      return null;
    }
  }

  /** Pile answers a message without its position, so look what is new in the log. */
  private async positions(
    thread: string,
    after: number,
    results: PileDelivery[],
  ): Promise<PileDelivery[]> {
    const [agent, log] = await Promise.all([
      ownAgent(this.ctx),
      fetchLog(this.ctx, thread, after),
    ]).catch(() => ["", []] as const);
    const found = new Map(
      log
        .filter((entry) => entry.kind === "message" && entry.actor.agent === agent)
        .map((entry) => [markerOf(String(entry.body.text ?? "")), entry.seq]),
    );
    return results.map((entry) =>
      entry.error ? entry : { ...entry, seq: found.get(entry.id) },
    );
  }
}

/** Open comments wait for a change; once somebody pushed, it can be looked at again. */
export function stateLabel(comments: CommentInLog[]): string | null {
  const open = comments.filter((comment) => comment.state !== "resolved");
  if (!open.length) return comments.length ? STATUS_READY : null;
  return open.some((comment) => comment.state === "open") ? STATUS_CHANGING : STATUS_READY;
}
