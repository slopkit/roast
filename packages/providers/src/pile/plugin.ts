import type {
  ChangeRequestHost,
  Comment,
  CommentSink,
  ExternalCommentState,
  FileSource,
  PluginContext,
  PreviewSource,
  ProjectRecord,
  Review,
  ReviewComment,
  ReviewMeta,
  ReviewPluginDefinition,
  StateSync,
  StatusSource,
  TokenIssuer,
} from "../types.ts";
import { issueChangeRequestToken } from "../token.ts";
import { discussionId, PileProvider } from "./index.ts";

export const PILE_PLUGIN_ID = "pile";

export const pileSettingsSchema = {
  remoteUrl: { type: "string", required: true, label: "Pile address" },
  remoteProjectId: { type: "string", required: true, label: "Repository ID" },
  projectPath: { type: "string", required: true, label: "Organisation and repository" },
  accessToken: { type: "string", required: true, secret: true, label: "Token of Roast's agent" },
} as const;

function projectFromSettings(base: ProjectRecord, settings: Record<string, unknown>): ProjectRecord {
  const read = (key: keyof typeof pileSettingsSchema) => String(settings[key] ?? "") || base[key];
  return {
    ...base,
    remoteUrl: read("remoteUrl"),
    remoteProjectId: read("remoteProjectId"),
    projectPath: read("projectPath"),
    accessToken: read("accessToken"),
  };
}

function toReviewComment(comment: Comment): ReviewComment {
  return {
    id: comment.id,
    type: comment.type,
    pagePath: comment.pagePath,
    selector: comment.selector,
    elementLabel: comment.elementLabel,
    outerHTML: comment.outerHtml,
    comment: comment.body,
    originalText: comment.originalText,
    proposedText: comment.proposedText,
  };
}

export const pilePlugin: ReviewPluginDefinition = {
  id: PILE_PLUGIN_ID,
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
    const provider = new PileProvider(effective);
    const meta = (review: Review): ReviewMeta => ({
      projectId: effective.remoteProjectId,
      mrIid: review.changeRequestId,
    });
    const isOurs = (comment: Comment) =>
      comment.externalRefs.some((ref) => ref.plugin === PILE_PLUGIN_ID && ref.kind === "discussion");

    const changeRequestHost: ChangeRequestHost = {
      decidesItself: true,
      list: () => provider.listChangeRequests(),
      create: (options) => provider.createChangeRequest(undefined, options),
      approve: (review) => provider.approve(meta(review)),
      merge: (review) => provider.merge(meta(review)),
    };

    const statusSource: StatusSource = {
      fetch: async (review) => {
        const { mr, pipeline, record } = await provider.fetchStatus(meta(review));
        return {
          state: mr.state,
          sha: mr.sha,
          approved: mr.approved,
          approvedByAgent: mr.approvedByCursor,
          approvers: mr.approvers,
          agentUsername: mr.cursorBotUsername,
          webUrl: mr.webUrl,
          labels: mr.labels,
          pipeline,
          record,
        };
      },
    };

    const previewSource: PreviewSource = {
      resolve: (review, status) => provider.fetchPreviewInfo(meta(review), status?.record),
    };

    const fileSource: FileSource = {
      fetch: (ref, path) => provider.fetchFile(ref, path),
    };

    const commentSink: CommentSink = {
      accepts: { author: true, screenshot: true, view: true },
      deliver: async (review, comments) => {
        const delivered = await provider.deliver(
          review.changeRequestId,
          comments.map((comment) => ({
            comment: toReviewComment(comment),
            author: comment.authorName,
            screenshot: comment.screenshot,
            view: comment.view,
          })),
          review.previewUrl ?? undefined,
        );
        return delivered.map(({ id, seq, error }) =>
          error || seq === undefined
            ? {
                plugin: PILE_PLUGIN_ID,
                ok: false,
                commentId: id,
                error: error ?? "The message is not in the Thread's log",
              }
            : {
                plugin: PILE_PLUGIN_ID,
                ok: true,
                commentId: id,
                externalRef: {
                  plugin: PILE_PLUGIN_ID,
                  kind: "discussion",
                  id: discussionId(review.changeRequestId, seq),
                },
              },
        );
      },
      reply: async (review, parent, reply) => {
        if (!isOurs(parent)) return null;
        const { seq, error } = await provider.answer(review.changeRequestId, {
          id: reply.id,
          parentId: parent.id,
          role: reply.authorRole,
          author: reply.authorName,
          body: reply.body,
        });
        if (error || seq === undefined) {
          return { plugin: PILE_PLUGIN_ID, ok: false, commentId: reply.id, error };
        }
        return {
          plugin: PILE_PLUGIN_ID,
          ok: true,
          commentId: reply.id,
          externalRef: {
            plugin: PILE_PLUGIN_ID,
            kind: "note",
            id: discussionId(review.changeRequestId, seq),
          },
        };
      },
      setResolution: async (review, comment, resolved) => {
        if (!isOurs(comment)) return;
        await provider.change(review.changeRequestId, comment.id, resolved ? "resolved" : "open");
      },
      remove: async (review, comment) => {
        if (!isOurs(comment)) return;
        await provider.change(review.changeRequestId, comment.id, "removed");
      },
    };

    const stateSync: StateSync = {
      sync: async (review): Promise<ExternalCommentState> => {
        const thread = review.changeRequestId;
        const { comments, answers } = await provider.conversation(thread);
        const place = new Map(comments.map((c) => [c.id, discussionId(thread, c.seq)]));
        return {
          items: [],
          notes: [
            ...comments.map((comment) => ({
              plugin: PILE_PLUGIN_ID,
              discussionId: place.get(comment.id)!,
              noteId: place.get(comment.id)!,
              // Roast has the text; the Thread has it with everything around it.
              body: "",
              authorRole: "reviewer" as const,
              resolved: comment.state === "resolved",
              inProgress: comment.state === "in_progress",
              updatedAt: comment.at,
              kind: "comment" as const,
              roastCommentId: comment.id,
            })),
            ...answers.map((answer) => ({
              plugin: PILE_PLUGIN_ID,
              discussionId: place.get(answer.commentId)!,
              // One message can answer several comments.
              noteId: `${discussionId(thread, answer.seq)}:${answer.commentId}`,
              body: answer.text,
              authorRole: answer.byAgent ? ("agent" as const) : ("reviewer" as const),
              resolved: false,
              updatedAt: answer.at,
              kind: "reply" as const,
            })),
          ],
        };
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
      id: PILE_PLUGIN_ID,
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
