import type { ProjectRecord, ReviewProvider } from "./types.ts";
import { GitLabProvider } from "./gitlab/index.ts";
import { PileProvider } from "./pile/index.ts";
import { ProviderNotImplementedError, UnknownProviderError } from "./types.ts";

/**
 * Compatibility shim for callers that still expect a single provider.
 * New code resolves capabilities through resolveProjectPlugins.
 */
export function createProvider(project: ProjectRecord): ReviewProvider {
  switch (project.provider) {
    case "gitlab":
      return new GitLabProvider(project);
    case "pile":
      return new PileProvider(project);
    case "github":
      throw new ProviderNotImplementedError("github");
    case "bitbucket":
      throw new ProviderNotImplementedError("bitbucket");
    default:
      throw new UnknownProviderError(project.provider);
  }
}

export * from "./types.ts";
export * from "./registry.ts";
export { GitLabProvider } from "./gitlab/index.ts";
export { gitlabPlugin, GITLAB_PLUGIN_ID, gitlabSettingsSchema } from "./gitlab/plugin.ts";
export { PileProvider } from "./pile/index.ts";
export { pilePlugin, PILE_PLUGIN_ID, pileSettingsSchema } from "./pile/plugin.ts";
export { listAccessiblePileProjects } from "./pile/client.ts";
export type { PileProjectSummary } from "./pile/client.ts";
export { acpPlugin, ACP_PLUGIN_ID, acpSettingsSchema, acpSinkSettings } from "./acp/plugin.ts";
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
} from "./acp/types.ts";
export { HttpAcpClient } from "./acp/client.ts";
export { StdioAcpClient } from "./acp/stdio.ts";
export type { StdioAcpClientOptions, StdioChild } from "./acp/stdio.ts";
export {
  CONNECTOR_PROTOCOL_VERSION,
  ConnectorAcpClient,
} from "./acp/connector-protocol.ts";
export type {
  ConnectorRequest,
  ConnectorEvent,
  ConnectorHello,
  ConnectorMessage,
  ConnectorSocket,
} from "./acp/connector-protocol.ts";
export * from "./gitlab/status-labels.ts";
export * from "./gitlab/discovery.ts";
export * from "./token.ts";
export * from "./mcp/constants.ts";
