import {
  STATUS_APPROVED,
  STATUS_CHANGING,
  STATUS_READY,
  pickStatusLabel,
  type ReviewState,
} from "@slopkit-roast/providers";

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
