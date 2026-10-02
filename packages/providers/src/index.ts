import type { ProjectRecord, ReviewProvider } from "./types.js";
import { GitLabProvider } from "./gitlab/index.js";
import { ProviderNotImplementedError, UnknownProviderError } from "./types.js";

/**
 * Compatibility shim for callers that still expect a single provider.
 * New code resolves capabilities through resolveProjectPlugins.
 */
export function createProvider(project: ProjectRecord): ReviewProvider {
  switch (project.provider) {
    case "gitlab":
      return new GitLabProvider(project);
    case "github":
      throw new ProviderNotImplementedError("github");
    case "bitbucket":
      throw new ProviderNotImplementedError("bitbucket");
    default:
      throw new UnknownProviderError(project.provider);
  }
}

export * from "./types.js";
export * from "./registry.js";
export { GitLabProvider } from "./gitlab/index.js";
export { gitlabPlugin, GITLAB_PLUGIN_ID, gitlabSettingsSchema } from "./gitlab/plugin.js";
export { acpPlugin, ACP_PLUGIN_ID, acpSettingsSchema, acpSinkSettings } from "./acp/plugin.js";
export type {
  AcpSettings,
  AcpTransport,
  AcpSessionSpec,
  AcpRuntimePort,
  AcpClient,
  AcpConnection,
  AcpConnectionStatus,
  AcpMcpServer,
  AcpCreateSessionInput,
} from "./acp/types.js";
export { HttpAcpClient } from "./acp/client.js";
export { StdioAcpClient } from "./acp/stdio.js";
export type { StdioAcpClientOptions, StdioChild } from "./acp/stdio.js";
export {
  CONNECTOR_PROTOCOL_VERSION,
  ConnectorAcpClient,
} from "./acp/connector-protocol.js";
export type {
  ConnectorRequest,
  ConnectorEvent,
  ConnectorHello,
  ConnectorMessage,
  ConnectorSocket,
} from "./acp/connector-protocol.js";
export * from "./gitlab/status-labels.js";
export * from "./gitlab/discovery.js";
export * from "./token.js";
export * from "./mcp/constants.js";
