export type ProviderKind = "gitlab" | "github" | "bitbucket";

export interface ProjectRecord {
  id: string;
  provider: ProviderKind;
  remoteUrl: string;
  remoteProjectId: string;
  projectPath: string;
  accessToken: string;
  allowedOrigins: string[];
  reviewSecret: string;
  routeMap: Record<string, string>;
  automationWebhookUrl: string | null;
  cursorBotUsername: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewMeta {
  projectId: string;
  mrIid: string;
  gitlabUrl?: string;
  projectPath?: string;
  branch?: string;
  previewUrl?: string;
  mrUrl?: string;
  baselinePipelineId?: string;
  submittedAt?: string;
  pagePath?: string;
}

export interface ReviewComment {
  id: string;
  type: "comment" | "text-change";
  pagePath: string;
  selector: string;
  elementLabel?: string;
  elementId?: string;
  textSnippet?: string;
  outerHTML?: string;
  summary?: string;
  comment: string;
  top?: number;
  left?: number;
  originalText?: string;
  proposedText?: string;
}

export interface ReviewItem {
  id: string;
  discussionId: string;
  noteId: string;
  location: string;
  comment: string;
  selector: string;
  pagePath: string;
  resolved: boolean;
  createdAt: string;
  baselinePipelineId?: number;
}

export interface ReviewState {
  active: boolean;
  submittedAt: string | null;
  baselinePipelineId: number | null;
  reviewState: string | null;
  statusLabel: string | null;
  summaryNoteId: number | null;
  items: ReviewItem[];
}

export interface ChangeRequestSummary {
  mrIid: string;
  branch: string;
  title: string;
  mrUrl: string;
  updatedAt?: string;
  previewUrl: string | null;
  previewStatus: string | null;
  deployed: boolean;
}

export interface CreateChangeRequestResult {
  mrIid: string;
  branch: string;
  title: string;
  mrUrl: string;
  webUrl: string;
  token: string;
}

export interface SubmitResult {
  discussions: unknown[];
  labelUpdate: unknown;
  statusLabel: string;
  located: number;
  total: number;
  baselinePipelineId: number | null;
  automationTrigger: unknown;
}

export interface MergeRequestStatus {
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
  pipeline: {
    id: number;
    status: string;
    webUrl: string;
    sha: string;
    createdAt: string;
    totalJobs: number;
    finishedJobs: number;
    runningJob: string | null;
  } | null;
}

export interface PreviewInfo {
  previewUrl: string | null;
  status: string | null;
  deployed: boolean;
  mrUrl: string;
  branch: string;
  title: string;
  state: string;
}

export interface ReviewProvider {
  validateCredentials(): Promise<{ ok: boolean; error?: string }>;
  fetchFile(ref: string, path: string): Promise<string | null>;
  submitReview(meta: ReviewMeta, comments: ReviewComment[]): Promise<SubmitResult>;
  fetchReviewState(meta: ReviewMeta, labels?: string[]): Promise<ReviewState>;
  fetchStatus(meta: ReviewMeta): Promise<MergeRequestStatus>;
  fetchPreviewInfo(meta: ReviewMeta): Promise<PreviewInfo>;
  listChangeRequests(): Promise<ChangeRequestSummary[]>;
  createChangeRequest(
    meta: ReviewMeta,
    options?: { title?: string; pagePath?: string },
  ): Promise<CreateChangeRequestResult>;
  approve(meta: ReviewMeta): Promise<unknown>;
  merge(meta: ReviewMeta): Promise<unknown>;
  removeComment(meta: ReviewMeta, item: { id: string; discussionId: string; resolved?: boolean }): Promise<{ discussionId: string }>;
  issueChangeRequestToken(projectId: string, mrIid: string, secret: string, ttlSeconds?: number): string;
}

export class ProviderNotImplementedError extends Error {
  constructor(provider: string) {
    super(`Provider not implemented: ${provider}`);
    this.name = "ProviderNotImplementedError";
  }
}

export class UnknownProviderError extends Error {
  constructor(provider: string) {
    super(`Unknown provider: ${provider}`);
    this.name = "UnknownProviderError";
  }
}
