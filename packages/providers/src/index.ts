import type { ProjectRecord, ReviewProvider } from "./types.js";
import { GitLabProvider } from "./gitlab/index.js";
import { ProviderNotImplementedError, UnknownProviderError } from "./types.js";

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
export { GitLabProvider } from "./gitlab/index.js";
export * from "./gitlab/status-labels.js";
export * from "./gitlab/discovery.js";
export * from "./token.js";
