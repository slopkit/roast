export const MCP_ENDPOINT = "/mcp";
export const MCP_PROTOCOL_VERSION = "2025-06-18";

export const MCP_TOOL_NAMES = {
  setCommentStatus: "set_comment_status",
  replyToComment: "reply_to_comment",
  setPreviewUrl: "set_preview_url",
  requestPreviewReload: "request_preview_reload",
} as const;

export const MCP_ENV = {
  url: "ROAST_MCP_URL",
  token: "ROAST_MCP_TOKEN",
  reviewId: "ROAST_REVIEW_ID",
} as const;

export const MCP_PROXY_COMMAND = "npx";
export const MCP_PROXY_ARGS = ["-y", "@slopkit/roast-mcp"];
