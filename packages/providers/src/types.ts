import type { AcpRuntimePort } from "./acp/types.ts";

export type ProviderKind = "gitlab" | "github" | "bitbucket" | "pile";

export interface ProjectRecord {
  id: string;
  /** The admin user id that owns the project, or null when no owner is recorded. */
  ownerId?: string | null;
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
  plugins?: ProjectPlugins;
  /** A "site" project hosts public page comments; "review" is a merge request review. */
  kind?: "review" | "site";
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
  parentCommentId?: string;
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
  notes?: ExternalDiscussionNote[];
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

/** A picture that came with a comment. */
export interface Screenshot {
  contentType: string;
  bytes: Uint8Array;
}

/** What a reviewer had before them when they commented. Their browser says it. */
export interface CommentView {
  /** Address of the page, with its query. */
  address?: string;
  /** Size of the window, such as `1440 × 900 at 2x`. */
  window?: string;
  browser?: string;
}

/** A comment by somebody without access to the project, posted with its token. */
export interface GuestComment {
  /** Display name. Never an email address: the comment may be public. */
  author: string;
  /** Page and element the comment points at. */
  location?: string;
  body: string;
  /** Kept only by providers that can hold a picture. */
  screenshot?: Screenshot;
}

export interface GuestCommentReceipt {
  id: string;
  url: string;
}

export interface ReviewProvider {
  validateCredentials(): Promise<{ ok: boolean; error?: string }>;
  fetchFile(ref: string, path: string): Promise<string | null>;
  submitReview(meta: ReviewMeta, comments: ReviewComment[]): Promise<SubmitResult>;
  fetchReviewState(meta: ReviewMeta, labels?: string[], agentUsername?: string): Promise<ReviewState>;
  fetchStatus(meta: ReviewMeta): Promise<MergeRequestStatus>;
  fetchPreviewInfo(meta: ReviewMeta): Promise<PreviewInfo>;
  listChangeRequests(): Promise<ChangeRequestSummary[]>;
  createChangeRequest(
    meta: ReviewMeta,
    options?: { title?: string; pagePath?: string; page?: string },
  ): Promise<CreateChangeRequestResult>;
  approve(meta: ReviewMeta): Promise<unknown>;
  merge(meta: ReviewMeta): Promise<unknown>;
  removeComment(meta: ReviewMeta, item: { id: string; discussionId: string; resolved?: boolean }): Promise<{ discussionId: string }>;
  issueChangeRequestToken(projectId: string, mrIid: string, secret: string, ttlSeconds?: number): string;
  /**
   * Post untrusted text as an inert comment: it cannot mention people, run
   * commands or render markup. The project comes from the provider's own
   * record, never from the caller.
   */
  postGuestComment(changeRequestId: string, comment: GuestComment): Promise<GuestCommentReceipt>;
  /** Web address of a change request in the provider's project. */
  changeRequestUrl(changeRequestId: string): string;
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

export type CapabilityName =
  | "changeRequestHost"
  | "statusSource"
  | "previewSource"
  | "fileSource"
  | "commentSink"
  | "stateSync"
  | "tokenIssuer";

export interface PluginRef {
  plugin: string;
  settings: Record<string, unknown>;
}

export interface ProjectPlugins {
  host?: PluginRef;
  status?: PluginRef;
  preview?: PluginRef;
  files?: PluginRef;
  stateSync?: PluginRef;
  tokenIssuer?: PluginRef;
  sinks: PluginRef[];
}

export type CommentStatus = "draft" | "submitted" | "in_progress" | "fixed" | "resolved";
export type ReviewPhase =
  | "idle"
  | "awaiting_changes"
  | "awaiting_approval"
  | "approved"
  | "merged";

export interface ExternalRef {
  plugin: string;
  kind: string;
  id: string;
  url?: string;
}

export interface Review {
  id: string;
  projectId: string;
  changeRequestId: string;
  title: string;
  branch: string | null;
  previewUrl: string | null;
  previewStatus: string | null;
  phase: ReviewPhase;
  agentSessionId: string | null;
  agentStatus?: string | null;
  pendingPrompt?: string | null;
  baselinePipelineId: number | null;
  submittedAt: string | null;
  externalRefs: ExternalRef[];
  createdAt: string;
  updatedAt: string;
}

export interface Comment {
  id: string;
  reviewId: string;
  projectId: string;
  sessionId: string | null;
  parentCommentId: string | null;
  lastSyncedAt: string | null;
  status: CommentStatus;
  type: "comment" | "text-change";
  pagePath: string;
  selector: string;
  elementLabel?: string;
  elementId?: string;
  textSnippet?: string;
  outerHtml?: string;
  body: string;
  summary?: string;
  originalText?: string;
  proposedText?: string;
  top?: number;
  left?: number;
  authorId?: string;
  authorName?: string;
  authorRole: "reviewer" | "agent" | "system";
  /** Only while the comment is delivered. Roast does not store it. */
  screenshot?: Screenshot;
  /** Only while the comment is delivered, like the screenshot. */
  view?: CommentView;
  externalRefs: ExternalRef[];
  createdAt: string;
  updatedAt: string;
}

export type CommentEventType =
  | "submitted"
  | "delivered"
  | "delivery_failed"
  | "status_changed"
  | "replied"
  | "agent_queued"
  | "session_event";

export interface CommentEvent {
  id: string;
  reviewId: string;
  commentId: string | null;
  type: CommentEventType;
  actor: string;
  plugin: string | null;
  payload: unknown;
  createdAt: string;
}

export interface PipelineInfo {
  id: number;
  status: string;
  webUrl: string;
  sha: string;
  createdAt: string;
  totalJobs: number;
  finishedJobs: number;
  runningJob: string | null;
}

/** A host's own answer about a change request. Only the plugin that made it reads `data`. */
export interface HostRecord {
  /** Names the change request and its host, so another plugin's record is not mistaken for its own. */
  ref: string;
  data: Record<string, unknown>;
}

export interface HostStatus {
  state: string;
  sha: string;
  approved: boolean;
  approvedByAgent: boolean;
  approvers: string[];
  agentUsername: string;
  webUrl: string;
  labels: string[];
  pipeline: PipelineInfo | null;
  /** The answer this status was read from, for `PreviewSource.resolve`. */
  record?: HostRecord;
}

export interface SinkReceipt {
  plugin: string;
  commentId?: string;
  ok: boolean;
  externalRef?: ExternalRef;
  error?: string;
}

export interface ExternalDiscussionNote {
  plugin: string;
  discussionId: string;
  noteId: string;
  body: string;
  authorRole: "agent" | "reviewer";
  resolved: boolean;
  updatedAt: string;
  kind: "comment" | "reply";
  roastCommentId?: string;
  /** The host shows that work on the comment has begun, but not that it is done. */
  inProgress?: boolean;
}

export interface ExternalCommentState {
  items: ReviewItem[];
  notes: ExternalDiscussionNote[];
}

export interface ChangeRequestHost {
  /** Approving and merging happen in the host, because Roast's token must not decide. */
  decidesItself?: boolean;
  list(): Promise<ChangeRequestSummary[]>;
  create(options?: {
    title?: string;
    pagePath?: string;
    /** Whole address of the page that it is about. */
    page?: string;
  }): Promise<CreateChangeRequestResult>;
  approve(review: Review): Promise<unknown>;
  merge(review: Review): Promise<unknown>;
}

export interface StatusSource {
  fetch(review: Review): Promise<HostStatus>;
}

export interface PreviewSource {
  /**
   * Pass a status only when nothing changed the change request since it was
   * read: the source may answer from it instead of asking the host again.
   */
  resolve(review: Review, status?: HostStatus): Promise<PreviewInfo>;
}

export interface FileSource {
  fetch(ref: string, path: string): Promise<string | null>;
}

export interface CommentSink {
  /** What a reviewer may add to a comment because this sink can show it. */
  accepts?: { author?: boolean; screenshot?: boolean; view?: boolean };
  deliver(review: Review, comments: Comment[]): Promise<SinkReceipt[]>;
  reply(review: Review, parent: Comment, reply: Comment): Promise<SinkReceipt | null>;
  setResolution(review: Review, comment: Comment, resolved: boolean): Promise<void>;
  remove(review: Review, comment: Comment): Promise<void>;
}

export interface StateSync {
  sync(review: Review): Promise<ExternalCommentState>;
}

export interface TokenIssuer {
  issue(review: Review): string;
}

export interface ReviewPlugin {
  id: string;
  changeRequestHost?: ChangeRequestHost;
  statusSource?: StatusSource;
  previewSource?: PreviewSource;
  fileSource?: FileSource;
  commentSink?: CommentSink;
  stateSync?: StateSync;
  tokenIssuer?: TokenIssuer;
}

export interface PluginContext {
  project: ProjectRecord;
  settings: Record<string, unknown>;
  runtime?: AcpRuntimePort;
}

export interface ReviewPluginDefinition {
  id: string;
  capabilities: CapabilityName[];
  create(context: PluginContext): ReviewPlugin;
}

export interface ResolvedPlugins {
  host?: ChangeRequestHost;
  status?: StatusSource;
  preview?: PreviewSource;
  files?: FileSource;
  stateSync?: StateSync;
  tokenIssuer?: TokenIssuer;
  sinks: CommentSink[];
}
