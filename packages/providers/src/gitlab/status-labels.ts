export const STATUS_LABEL_PREFIX = "status::";
export const STATUS_CHANGING = "status::changing";
export const STATUS_READY = "status::ready";
export const STATUS_APPROVED = "status::approved";

export function isStatusLabel(label: string): boolean {
  return typeof label === "string" && label.startsWith(STATUS_LABEL_PREFIX);
}

export function pickStatusLabel(labels: string[] | undefined): string | null {
  const statusLabels = (labels || []).filter(isStatusLabel);
  if (statusLabels.includes(STATUS_APPROVED)) {
    return STATUS_APPROVED;
  }
  if (statusLabels.includes(STATUS_CHANGING)) {
    return STATUS_CHANGING;
  }
  if (statusLabels.includes(STATUS_READY)) {
    return STATUS_READY;
  }
  return statusLabels[0] || null;
}

export function listStatusLabels(labels: string[] | undefined): string[] {
  return (labels || []).filter(isStatusLabel);
}

export function statusLabelDisplayName(statusLabel: string | null | undefined): string {
  switch (statusLabel) {
    case STATUS_CHANGING:
      return "Changes requested";
    case STATUS_READY:
      return "Ready for approval";
    case STATUS_APPROVED:
      return "Approved";
    default:
      return statusLabel || "No status label";
  }
}
