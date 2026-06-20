const BEGIN = "<!-- preview-env:begin -->";
const END = "<!-- preview-env:end -->";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractPreviewUrl(description: string): string {
  const blockMatch = description.match(
    new RegExp(`${escapeRegExp(BEGIN)}[\\s\\S]*?${escapeRegExp(END)}`),
  );
  if (!blockMatch) {
    return "";
  }
  const urlMatch = blockMatch[0].match(/`(https:\/\/[^`]+)`/);
  return urlMatch?.[1] ?? "";
}

export function extractPreviewStatus(description: string): string | null {
  const blockMatch = description.match(
    new RegExp(`${escapeRegExp(BEGIN)}[\\s\\S]*?${escapeRegExp(END)}`),
  );
  if (!blockMatch) {
    return null;
  }
  const block = blockMatch[0];
  if (block.includes("**Deployed**")) {
    return "deployed";
  }
  if (block.includes("**Updating…**") || block.includes("**Deploying…**")) {
    return "deploying";
  }
  if (block.includes("**Failed**")) {
    return "failed";
  }
  return null;
}
