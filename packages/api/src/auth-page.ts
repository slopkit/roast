import type { ProjectStore } from "./projects.ts";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function siteNameForProject(store: ProjectStore, projectId: string): string {
  const project = store.get(projectId);
  return store.getSiteConfig(projectId)?.name ?? project?.projectPath ?? projectId;
}

/** Shared auth form fields, reused by the invitation page and the viewer popup. */
export function renderSignInFields(gitlabHref: string | null): string {
  return `
      <label>Email
        <input type="email" name="email" required autocomplete="email" placeholder="you@company.com">
      </label>
      <label>Password
        <input type="password" name="password" required autocomplete="current-password" minlength="8">
      </label>
      <button type="submit" class="btn primary">Sign in</button>
      ${gitlabHref ? `<a class="btn gitlab" href="${escapeHtml(gitlabHref)}">Continue with GitLab</a>` : ""}
      <p class="error" id="signin-error" hidden></p>`;
}

export const AUTH_PAGE_CSS = `
    html, body { margin: 0; min-height: 100vh; background: #0a0c10; color: #e8e8ec; font-family: system-ui, sans-serif; }
    body { display: flex; align-items: center; justify-content: center; padding: 2rem; }
    .card { width: min(24rem, 100%); padding: 2rem 2.25rem; border-radius: 1rem; border: 1px solid #252a36; background: #12151c; box-shadow: 0 24px 48px -12px rgba(0,0,0,0.7); }
    h1 { margin: 0 0 0.5rem; font-size: 1.25rem; font-weight: 600; }
    .lede { margin: 0 0 1.5rem; color: #8b92a0; line-height: 1.5; font-size: 0.875rem; }
    label { display: block; margin-bottom: 0.75rem; font-size: 0.875rem; color: #aab0bc; }
    input { display: block; width: 100%; margin-top: 0.3rem; padding: 0.5rem 0.75rem; border-radius: 8px; border: 1px solid #2a3040; background: #0a0c10; color: #e8e8ec; box-sizing: border-box; }
    .btn { display: inline-block; margin-top: 0.5rem; padding: 0.625rem 1rem; border-radius: 8px; border: 0; text-decoration: none; font-weight: 600; font-size: 0.875rem; cursor: pointer; }
    .btn.primary { background: #ea580c; color: #fff; }
    .btn.gitlab { background: #2a3040; color: #e8e8ec; margin-left: 0.5rem; }
    .error { color: #fca5a5; font-size: 0.875rem; margin: 0.75rem 0 0; }
    .tabs { display: flex; gap: 0.5rem; margin-bottom: 1.25rem; }
    .tabs button { flex: 1; padding: 0.5rem; border-radius: 8px; border: 1px solid #252a36; background: transparent; color: #8b92a0; cursor: pointer; }
    .tabs button.active { background: #1f2430; color: #e8e8ec; }
`;

export function authPageShell(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en" data-vk-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>${AUTH_PAGE_CSS}</style>
</head>
<body>
  <div class="card">${body}</div>
</body>
</html>`;
}
