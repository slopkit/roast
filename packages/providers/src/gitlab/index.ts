import type {
  ChangeRequestSummary,
  CreateChangeRequestResult,
  GuestComment,
  GuestCommentReceipt,
  HostRecord,
  ProjectRecord,
  ReviewComment,
  ReviewMeta,
  ReviewProvider,
  ReviewState,
  SubmitResult,
} from "../types.ts";
import { issueChangeRequestToken } from "../token.ts";
import {
  gitlabAuthHeaders,
  gitlabContext,
  metaWithDefaults,
} from "./client.ts";
import { changeRequestWebUrl, createGuestDiscussion } from "./guest-note.ts";
import {
  approveMergeRequest,
  fetchFile,
  fetchMergeRequestStatus,
  fetchPreviewInfo,
  mergeMergeRequest,
} from "./operations.ts";
import {
  createNote,
  deleteDiscussion,
  fetchReviewDiscussions,
  fetchReviewState,
  setDiscussionResolved,
} from "./review-state.ts";
import {
  createVisualReviewMergeRequest,
  listVisualReviewMergeRequests,
  submitVisualReview,
} from "./workflows.ts";

export class GitLabProvider implements ReviewProvider {
  private readonly project: ProjectRecord;

  constructor(project: ProjectRecord) {
    this.project = project;
  }

  private ctx() {
    return gitlabContext(this.project);
  }

  private meta(meta: ReviewMeta) {
    return metaWithDefaults(this.project, meta);
  }

  async validateCredentials(): Promise<{ ok: boolean; error?: string }> {
    try {
      const ctx = this.ctx();
      const url = `${ctx.remoteUrl}/api/v4/projects/${encodeURIComponent(ctx.projectId)}`;
      const response = await fetch(url, {
        headers: gitlabAuthHeaders(ctx.token),
      });
      if (!response.ok) {
        const text = await response.text();
        return { ok: false, error: `GitLab API ${response.status}: ${text}` };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "Validation failed",
      };
    }
  }

  fetchFile(ref: string, path: string): Promise<string | null> {
    const ctx = this.ctx();
    return fetchFile(ctx, { projectId: ctx.projectId, mrIid: "" }, ref, path);
  }

  submitReview(meta: ReviewMeta, comments: ReviewComment[]): Promise<SubmitResult> {
    return submitVisualReview(this.ctx(), this.meta(meta), comments, this.project.reviewSecret);
  }

  fetchReviewState(meta: ReviewMeta, labels?: string[], agentUsername?: string): Promise<ReviewState> {
    return fetchReviewState(this.ctx(), this.meta(meta), labels, agentUsername);
  }

  fetchReviewDiscussions(meta: ReviewMeta, agentUsername?: string) {
    return fetchReviewDiscussions(this.ctx(), this.meta(meta), agentUsername);
  }

  fetchStatus(meta: ReviewMeta) {
    return fetchMergeRequestStatus(this.ctx(), this.meta(meta));
  }

  fetchPreviewInfo(meta: ReviewMeta, record?: HostRecord) {
    return fetchPreviewInfo(this.ctx(), this.meta(meta), record);
  }

  listChangeRequests(): Promise<ChangeRequestSummary[]> {
    const meta = this.meta({ projectId: this.project.remoteProjectId, mrIid: "" });
    return listVisualReviewMergeRequests(this.ctx(), meta);
  }

  createChangeRequest(
    meta: ReviewMeta,
    options?: { title?: string; pagePath?: string },
  ): Promise<CreateChangeRequestResult> {
    return createVisualReviewMergeRequest(
      this.ctx(),
      this.meta(meta),
      this.project.reviewSecret,
      options,
    );
  }

  approve(meta: ReviewMeta) {
    return approveMergeRequest(this.ctx(), this.meta(meta));
  }

  merge(meta: ReviewMeta) {
    return mergeMergeRequest(this.ctx(), this.meta(meta));
  }

  async removeComment(
    meta: ReviewMeta,
    item: { id: string; discussionId: string; resolved?: boolean },
  ): Promise<{ discussionId: string }> {
    if (item.resolved) {
      throw new Error("Cannot remove resolved comment");
    }
    await deleteDiscussion(this.ctx(), this.meta(meta), item.discussionId);
    return { discussionId: item.discussionId };
  }

  createNote(meta: ReviewMeta, discussionId: string, body: string): Promise<Record<string, unknown>> {
    return createNote(this.ctx(), this.meta(meta), discussionId, body);
  }

  setDiscussionResolved(meta: ReviewMeta, discussionId: string, resolved: boolean): Promise<unknown> {
    return setDiscussionResolved(this.ctx(), this.meta(meta), discussionId, resolved);
  }

  postGuestComment(changeRequestId: string, comment: GuestComment): Promise<GuestCommentReceipt> {
    return createGuestDiscussion(this.ctx(), changeRequestId, comment);
  }

  changeRequestUrl(changeRequestId: string): string {
    return changeRequestWebUrl(this.ctx(), changeRequestId);
  }

  issueChangeRequestToken(
    projectId: string,
    changeRequestId: string,
    secret: string,
    ttlSeconds?: number,
  ): string {
    return issueChangeRequestToken(secret, projectId, changeRequestId, ttlSeconds);
  }
}

export { GitLabProvider as default };
