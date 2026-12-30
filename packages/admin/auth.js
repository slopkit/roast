import { API, api, escapeHtml, gitlabHost, setAuthLayout } from "./shared.js?v=11";
import { gitlabConfig } from "./config.js?v=11";

export function renderAuth(root, onSuccess, initialTab = "signin") {
  const config = gitlabConfig();
  setAuthLayout(true);
  const authError = root._gitlabAuthError
    ? `<vk-callout variant="danger" class="auth-error">${escapeHtml(root._gitlabAuthError)}</vk-callout>`
    : "";
  root._gitlabAuthError = null;

  const gitlabHostLabel = escapeHtml(gitlabHost(config.defaultGitlabUrl));
  const gitlabAuthBlock = config.gitlabOAuthConfigured
    ? `
      <div class="auth-divider" role="separator">or</div>
      <vk-button type="button" variant="secondary" class="auth-gitlab-btn" data-gitlab-auth>
        Continue with GitLab
      </vk-button>
      <p class="auth-gitlab-note">Uses ${gitlabHostLabel}</p>
    `
    : "";

  const loginForm = `
    <form id="login-form" class="form-grid">
      <label>Email
        <input type="email" name="email" required autocomplete="email" placeholder="you@company.com">
      </label>
      <label>Password
        <input type="password" name="password" required autocomplete="current-password" minlength="8">
      </label>
      <vk-button type="submit" variant="primary">Sign in</vk-button>
      ${gitlabAuthBlock}
      <vk-callout id="login-error" variant="danger" class="hidden"></vk-callout>
    </form>
  `;

  const signupForm = `
    <form id="signup-form" class="form-grid">
      <label>Email
        <input type="email" name="email" required autocomplete="email" placeholder="you@company.com">
      </label>
      <label>Password
        <input type="password" name="password" required autocomplete="new-password" minlength="8">
      </label>
      <label>Confirm password
        <input type="password" name="confirmPassword" required autocomplete="new-password" minlength="8">
      </label>
      <vk-button type="submit" variant="primary">Create account</vk-button>
      ${gitlabAuthBlock}
      <vk-callout id="signup-error" variant="danger" class="hidden"></vk-callout>
    </form>
  `;

  const authBody = config.signupDisabled
    ? loginForm
    : `
      <vk-tabs id="auth-tabs" labels="Sign in,Sign up" active="${initialTab === "signup" ? "1" : "0"}">
        <div>${loginForm}</div>
        <div>${signupForm}</div>
      </vk-tabs>
    `;

  root.innerHTML = `
    <div class="auth-panel">
      <vk-card variant="elevated" class="auth-card">
        <span slot="header">Admin</span>
        ${authError}
        ${authBody}
      </vk-card>
    </div>
  `;

  root.querySelectorAll("[data-gitlab-auth]").forEach((button) => {
    button.addEventListener("click", () => {
      window.location.href = `${API}/gitlab/oauth/auth/start`;
    });
  });

  root.querySelector("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const errorEl = root.querySelector("#login-error");
    errorEl.classList.add("hidden");
    try {
      await api("/login", {
        method: "POST",
        body: JSON.stringify({
          email: form.get("email"),
          password: form.get("password"),
        }),
      });
      onSuccess();
    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.classList.remove("hidden");
    }
  });

  root.querySelector("#signup-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const errorEl = root.querySelector("#signup-error");
    errorEl.classList.add("hidden");

    const password = String(form.get("password") || "");
    const confirmPassword = String(form.get("confirmPassword") || "");
    if (password !== confirmPassword) {
      errorEl.textContent = "Passwords do not match.";
      errorEl.classList.remove("hidden");
      return;
    }

    try {
      await api("/signup", {
        method: "POST",
        body: JSON.stringify({
          email: form.get("email"),
          password,
        }),
      });
      onSuccess();
    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.classList.remove("hidden");
    }
  });
}
