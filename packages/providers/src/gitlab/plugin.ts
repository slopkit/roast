import type {
  ChangeRequestHost,
  Comment,
  CommentSink,
  ExternalCommentState,
  FileSource,
  HostRecord,
  HostStatus,
  PluginContext,
  PreviewSource,
  ProjectRecord,
  Review,
  ReviewComment,
  ReviewMeta,
  ReviewPluginDefinition,
  SinkReceipt,
  StateSync,
  StatusSource,
  TokenIssuer,
} from "../types.ts";
import { issueChangeRequestToken } from "../token.ts";
import { GitLabProvider } from "./index.ts";

export const GITLAB_PLUGIN_ID = "gitlab";

export const gitlabSettingsSchema = {
  remoteUrl: { type: "string", required: true, label: "GitLab URL" },
  remoteProjectId: { type: "string", required: true, label: "Project ID" },
  projectPath: { type: "string", required: true, label: "Project path" },
  cursorBotUsername: { type: "string", required: false, label: "Agent username" },
  automationWebhookUrl: { type: "string", required: false, label: "Automation webhook" },
  accessToken: { type: "string", required: true, secret: true, label: "Access token" },
} as const;

function stringSetting(settings: Record<string, unknown>, key: string): string {
  const value = settings[key];
  return value === undefined || value === null ? "" : String(value);
}

function projectFromSettings(base: ProjectRecord, settings: Record<string, unknown>): ProjectRecord {
  return {
    ...base,
    remoteUrl: stringSetting(settings, "remoteUrl") || base.remoteUrl,
    remoteProjectId: stringSetting(settings, "remoteProjectId") || base.remoteProjectId,
    projectPath: stringSetting(settings, "projectPath") || base.projectPath,
    cursorBotUsername:
      stringSetting(settings, "cursorBotUsername") || base.cursorBotUsername,
    automationWebhookUrl:
      stringSetting(settings, "automationWebhookUrl") || base.automationWebhookUrl,
    accessToken: stringSetting(settings, "accessToken") || base.accessToken,
  };
}

function metaFromReview(project: ProjectRecord, review: Review): ReviewMeta {
  return {
    projectId: project.remoteProjectId,
    mrIid: review.changeRequestId,
    gitlabUrl: project.remoteUrl,
    projectPath: project.projectPath,
    branch: review.branch ?? "",
    previewUrl: review.previewUrl ?? "",
    mrUrl: "",
    baselinePipelineId:
      review.baselinePipelineId === null ? "" : String(review.baselinePipelineId),
    submittedAt: review.submittedAt ?? "",
    pagePath: "",
  };
}

export function discussionReceipts(
  commentIds: string[],
  discussions: Array<{ id?: unknown }>,
): SinkReceipt[] {
  return commentIds.map((commentId, index) => {
    const discussionId = String(discussions[index]?.id ?? "");
    if (!discussionId) {
      return {
        plugin: GITLAB_PLUGIN_ID,
        ok: false,
        commentId,
        error: "missing discussion id",
      };
    }
    return {
      plugin: GITLAB_PLUGIN_ID,
      ok: true,
      commentId,
      externalRef: { plugin: GITLAB_PLUGIN_ID, kind: "discussion", id: discussionId },
    };
  });
}

function toReviewComment(comment: Comment): ReviewComment {
  return {
    id: comment.id,
    type: comment.type,
    pagePath: comment.pagePath,
    selector: comment.selector,
    elementLabel: comment.elementLabel,
    elementId: comment.elementId,
    textSnippet: comment.textSnippet,
    outerHTML: comment.outerHtml,
    summary: comment.summary,
    comment: comment.body,
    top: comment.top,
    left: comment.left,
    originalText: comment.originalText,
    proposedText: comment.proposedText,
  };
}

function toHostStatus(status: {
  mr: {
    state: string;
    sha: string;
    approved: boolean;
    approvedByCursor: boolean;
    approvers: string[];
    cursorBotUsername: string;
    webUrl: string;
    labels: string[];
  };
  pipeline: HostStatus["pipeline"];
  record: HostRecord;
}): HostStatus {
  return {
    state: status.mr.state,
    sha: status.mr.sha,
    approved: status.mr.approved,
    approvedByAgent: status.mr.approvedByCursor,
    approvers: status.mr.approvers,
    agentUsername: status.mr.cursorBotUsername,
    webUrl: status.mr.webUrl,
    labels: status.mr.labels,
    pipeline: status.pipeline,
    record: status.record,
  };
}

export const gitlabPlugin: ReviewPluginDefinition = {
  id: GITLAB_PLUGIN_ID,
  capabilities: [
    "changeRequestHost",
    "statusSource",
    "previewSource",
    "fileSource",
    "commentSink",
    "stateSync",
    "tokenIssuer",
  ],
  create({ project, settings }: PluginContext) {
    const effective = projectFromSettings(project, settings);
    const provider = new GitLabProvider(effective);
    const meta = (review: Review) => metaFromReview(effective, review);

    const changeRequestHost: ChangeRequestHost = {
      list: () => provider.listChangeRequests(),
      create: (options) =>
        provider.createChangeRequest(
          { projectId: effective.remoteProjectId, mrIid: "" },
          options,
        ),
      approve: (review) => provider.approve(meta(review)),
      merge: (review) => provider.merge(meta(review)),
    };

    const statusSource: StatusSource = {
      fetch: async (review) => toHostStatus(await provider.fetchStatus(meta(review))),
    };

    const previewSource: PreviewSource = {
      resolve: (review, status) => provider.fetchPreviewInfo(meta(review), status?.record),
    };

    const fileSource: FileSource = {
      fetch: (ref, path) => provider.fetchFile(ref, path),
    };

    const commentSink: CommentSink = {
      deliver: async (review, comments) => {
        const result = await provider.submitReview(meta(review), comments.map(toReviewComment));
        return discussionReceipts(
          comments.map((comment) => comment.id),
          (result.discussions ?? []) as Array<{ id?: unknown }>,
        );
      },
      reply: async (review, parent, reply) => {
        const discussionId = parent.externalRefs.find(
          (ref) => ref.plugin === GITLAB_PLUGIN_ID && ref.kind === "discussion",
        )?.id;
        if (!discussionId) return null;
        const note = await provider.createNote(meta(review), discussionId, reply.body);
        return {
          plugin: GITLAB_PLUGIN_ID,
          ok: true,
          commentId: reply.id,
          externalRef: { plugin: GITLAB_PLUGIN_ID, kind: "note", id: String(note.id ?? "") },
        };
      },
      setResolution: async (review, comment, resolved) => {
        const discussionId = comment.externalRefs.find(
          (ref) => ref.plugin === GITLAB_PLUGIN_ID && ref.kind === "discussion",
        )?.id;
        if (!discussionId) return;
        await provider.setDiscussionResolved(meta(review), discussionId, resolved);
      },
      remove: async (review, comment) => {
        const ref = comment.externalRefs.find((r) => r.plugin === GITLAB_PLUGIN_ID);
        if (!ref) {
          return;
        }
        await provider.removeComment(meta(review), {
          id: comment.id,
          discussionId: ref.id,
          resolved: comment.status === "resolved",
        });
      },
    };

    const stateSync: StateSync = {
      sync: async (review): Promise<ExternalCommentState> => {
        const { items, notes } = await provider.fetchReviewDiscussions(
          meta(review),
          effective.cursorBotUsername,
        );
        return { items, notes };
      },
    };

    const tokenIssuer: TokenIssuer = {
      issue: (review) =>
        issueChangeRequestToken(
          effective.reviewSecret,
          effective.remoteProjectId,
          review.changeRequestId,
        ),
    };

    return {
      id: GITLAB_PLUGIN_ID,
      changeRequestHost,
      statusSource,
      previewSource,
      fileSource,
      commentSink,
      stateSync,
      tokenIssuer,
    };
  },
};
