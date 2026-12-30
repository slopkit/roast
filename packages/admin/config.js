import { api } from "./shared.js?v=11";

const config = {
  defaultGitlabUrl: "https://gitlab.com",
  gitlabOAuthConfigured: false,
  signupDisabled: false,
  // Set only when the server names a Pile; without it the page knows GitLab alone.
  pileUrl: "",
};

/** The shared GitLab OAuth and Pile configuration, updated in place on refresh. */
export function gitlabConfig() {
  return config;
}

export async function refreshGitlabOAuthConfig() {
  try {
    const data = await api("/gitlab/oauth/config");
    config.gitlabOAuthConfigured = Boolean(data.configured);
    config.signupDisabled = Boolean(data.signupDisabled);
    config.pileUrl = data.pileUrl || "";
    if (data.defaultGitlabUrl) {
      config.defaultGitlabUrl = data.defaultGitlabUrl;
    }
  } catch {
    config.gitlabOAuthConfigured = false;
    config.signupDisabled = false;
  }
}
