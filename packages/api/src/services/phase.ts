import {
  STATUS_APPROVED,
  STATUS_CHANGING,
  STATUS_READY,
  pickStatusLabel,
  type Comment,
  type HostStatus,
  type Review,
  type ReviewPhase,
  type ReviewState,
} from "@slopkit/roast-providers";

export type TrackingPhase =
  | "idle"
  | "awaiting_changes"
  | "awaiting_approval"
  | "approved"
  | "merged";

export function deriveTrackingPhase(
  status: {
    mr: { state: string; approvedByCursor: boolean; labels: string[] };
    pipeline: { id: number; createdAt: string } | null;
  },
  meta: { baselinePipelineId?: string; submittedAt?: string },
  review: ReviewState,
): TrackingPhase {
  if (status.mr.state === "merged") {
    return "merged";
  }

  const statusLabel = review?.statusLabel || pickStatusLabel(status.mr.labels);

  if (status.mr.approvedByCursor || statusLabel === STATUS_APPROVED) {
    return "approved";
  }

  if (!review?.active && !statusLabel) {
    return "idle";
  }

  if (statusLabel === STATUS_CHANGING) {
    return "awaiting_changes";
  }

  if (statusLabel === STATUS_READY) {
    return "awaiting_approval";
  }

  if (review?.active && !statusLabel) {
    return "awaiting_approval";
  }

  const baselineId = Number(meta.baselinePipelineId || 0);
  const pipeline = status.pipeline;

  if (!pipeline) {
    return "awaiting_changes";
  }

  if (baselineId > 0) {
    return Number(pipeline.id) !== baselineId ? "awaiting_approval" : "awaiting_changes";
  }

  if (review?.submittedAt && pipeline.createdAt) {
    const submittedMs = Date.parse(String(review.submittedAt));
    const pipelineMs = Date.parse(String(pipeline.createdAt));
    if (!Number.isNaN(submittedMs) && !Number.isNaN(pipelineMs) && pipelineMs > submittedMs) {
      return "awaiting_approval";
    }
  }

  return "awaiting_changes";
}

export function derivePhase(
  review: Review,
  comments: Comment[],
  host?: HostStatus,
): ReviewPhase {
  if (host?.state === "merged" || review.phase === "merged") {
    return "merged";
  }
  if (host?.approvedByAgent || review.phase === "approved") {
    return "approved";
  }

  const meaningful = comments.filter((comment) => comment.status !== "draft");

  if (!host) {
    if (meaningful.some((comment) => comment.status === "submitted" || comment.status === "in_progress")) {
      return "awaiting_changes";
    }
    if (
      meaningful.length > 0 &&
      meaningful.every((comment) => comment.status === "fixed" || comment.status === "resolved")
    ) {
      return "awaiting_approval";
    }
    return "idle";
  }

  const statusLabel = pickStatusLabel(host.labels);
  if (statusLabel === STATUS_APPROVED) {
    return "approved";
  }
  if (statusLabel === STATUS_CHANGING) {
    return "awaiting_changes";
  }
  if (statusLabel === STATUS_READY) {
    return "awaiting_approval";
  }

  const active = meaningful.some(
    (comment) => comment.status === "submitted" || comment.status === "in_progress",
  );
  if (active) {
    return "awaiting_changes";
  }

  const baselineId = review.baselinePipelineId ?? 0;
  const pipeline = host.pipeline;
  if (!pipeline) {
    return meaningful.length > 0 ? "awaiting_approval" : "awaiting_changes";
  }
  if (baselineId > 0) {
    return Number(pipeline.id) !== baselineId ? "awaiting_approval" : "awaiting_changes";
  }
  if (review.submittedAt && pipeline.createdAt) {
    const submittedMs = Date.parse(review.submittedAt);
    const pipelineMs = Date.parse(pipeline.createdAt);
    if (!Number.isNaN(submittedMs) && !Number.isNaN(pipelineMs) && pipelineMs > submittedMs) {
      return "awaiting_approval";
    }
  }
  return "awaiting_changes";
}

export function pagePathToSourceFile(
  routeMap: Record<string, string>,
  pagePath: string,
): string | null {
  const normalized = pagePath.replace(/\/index\.html$/, "/").replace(/\/$/, "") || "/";
  if (routeMap[normalized]) {
    return routeMap[normalized];
  }
  if (routeMap[`${normalized}/`]) {
    return routeMap[`${normalized}/`];
  }
  if (normalized === "/" && routeMap["/"]) {
    return routeMap["/"];
  }
  return null;
}
