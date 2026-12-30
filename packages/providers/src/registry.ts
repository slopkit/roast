import type {
  PluginContext,
  ProjectPlugins,
  ProjectRecord,
  ResolvedPlugins,
  ReviewPlugin,
  ReviewPluginDefinition,
} from "./types.ts";
import { UnknownProviderError } from "./types.ts";
import type { AcpRuntimePort } from "./acp/types.ts";
import { gitlabPlugin } from "./gitlab/plugin.ts";
import { pilePlugin } from "./pile/plugin.ts";
import { acpPlugin } from "./acp/plugin.ts";

class UnknownPluginError extends UnknownProviderError {
  constructor(id: string) {
    super(id);
    this.name = "UnknownPluginError";
    this.message = `Unknown plugin: ${id}`;
  }
}

const definitions = new Map<string, ReviewPluginDefinition>();

export function registerPlugin(definition: ReviewPluginDefinition): void {
  definitions.set(definition.id, definition);
}

export function getPluginDefinition(id: string): ReviewPluginDefinition | undefined {
  return definitions.get(id);
}

export function createPlugin(id: string, context: PluginContext): ReviewPlugin {
  const definition = definitions.get(id);
  if (!definition) {
    throw new UnknownPluginError(id);
  }
  return definition.create(context);
}

function pluginsFor(project: ProjectRecord): ProjectPlugins {
  return project.plugins ?? { sinks: [] };
}

export function resolveProjectPlugins(
  project: ProjectRecord,
  runtime?: AcpRuntimePort,
): ResolvedPlugins {
  const plugins = pluginsFor(project);
  const build = (ref?: { plugin: string; settings: Record<string, unknown> }) =>
    ref
      ? createPlugin(ref.plugin, { project, settings: ref.settings, runtime })
      : undefined;

  const host = build(plugins.host);
  const status = build(plugins.status);
  const preview = build(plugins.preview);
  const files = build(plugins.files);
  const stateSync = build(plugins.stateSync);
  const tokenIssuer = build(plugins.tokenIssuer);
  const sinks = plugins.sinks
    .map((ref) => build(ref)?.commentSink)
    .filter((sink): sink is NonNullable<typeof sink> => Boolean(sink));

  return {
    host: host?.changeRequestHost,
    status: status?.statusSource,
    preview: preview?.previewSource,
    files: files?.fileSource,
    stateSync: stateSync?.stateSync,
    tokenIssuer: tokenIssuer?.tokenIssuer,
    sinks,
  };
}

registerPlugin(gitlabPlugin);
registerPlugin(pilePlugin);
registerPlugin(acpPlugin);
