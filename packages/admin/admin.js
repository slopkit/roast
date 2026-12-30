const API = "/admin/api";

const DEFAULT_KIT_BASE = "https://ui.slopkit.dev/";

// The kit files the admin needs, not all of `vk-all.js`: one for every `vk-*`
// tag in its markup, and `vk-spinner`, which a loading `vk-button` renders but
// does not import. `kit-modules.test.ts` checks the list.
const KIT_MODULES = [
  "core/vk-theme.js",
  "data-display/vk-card.js",
  "feedback/vk-callout.js",
  "feedback/vk-skeleton.js",
  "feedback/vk-spinner.js",
  "forms/vk-button.js",
  "forms/vk-combobox.js",
  "forms/vk-copy.js",
  "layout/vk-page-header.js",
  "navigation/vk-tabs.js",
  "overlay/vk-modal.js",
];

/**
 * Resolve the SlopKit UI base. The admin page's inline `data-kit-base` script
 * publishes it as `__SLOPKIT_UI_BASE__` after resolving its own overrides, so
 * this only needs the default as a fallback.
 */
function kitBase() {
  const base = String(globalThis.__SLOPKIT_UI_BASE__ || "").trim();
  if (!base) return DEFAULT_KIT_BASE;
  return base.endsWith("/") ? base : `${base}/`;
}

/**
 * Load the kit by absolute URL. A bare `@slopkit/vk-all.js` specifier needs an
 * import map, and a browser ignores a map that is added after a module fetch
 * has started — which surfaced in production as "The specifier
 * \`@slopkit/vk-all.js\` was a bare specifier, but was not remapped to anything".
 */
async function loadKit() {
  const base = kitBase();
  try {
    await Promise.all(KIT_MODULES.map((module) => import(`${base}${module}`)));
  } catch (error) {
    throw new Error(`SlopKit UI kit failed to load from ${base}: ${error.message}`);
  }
}

async function api(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

function setAuthLayout(isAuth) {
  document.body.classList.toggle("is-auth", isAuth);
  document.getElementById("app").classList.toggle("auth-view", isAuth);
}

function markAppReady() {
  const root = document.getElementById("app");
  root.classList.add("is-ready");
  document.body.classList.add("app-ready");
}

function showBootError(root, message) {
  root.innerHTML = `<vk-callout variant="danger">${message}</vk-callout>`;
  markAppReady();
}

function renderAuth(root, onSuccess, initialTab = "signin") {
  setAuthLayout(true);
  const authError = root._gitlabAuthError
    ? `<vk-callout variant="danger" class="auth-error">${escapeHtml(root._gitlabAuthError)}</vk-callout>`
    : "";
  root._gitlabAuthError = null;

  const gitlabHostLabel = escapeHtml(gitlabHost(defaultGitlabUrl));
  const gitlabAuthBlock = gitlabOAuthConfigured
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

  const authBody = signupDisabled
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

let defaultGitlabUrl = "https://gitlab.com";
let gitlabOAuthConfigured = false;
let signupDisabled = false;
// Set only when the server names a Pile; without it the page knows GitLab alone.
let pileUrl = "";

async function refreshGitlabOAuthConfig() {
  try {
    const data = await api("/gitlab/oauth/config");
    gitlabOAuthConfigured = Boolean(data.configured);
    signupDisabled = Boolean(data.signupDisabled);
    pileUrl = data.pileUrl || "";
    if (data.defaultGitlabUrl) {
      defaultGitlabUrl = data.defaultGitlabUrl;
    }
  } catch {
    gitlabOAuthConfigured = false;
    signupDisabled = false;
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// The project form is replaced on submit/success/reset; never assume the error
// callout survived. Return the existing one or create it in place.
function formErrorEl(form) {
  let errorEl = form.querySelector("#form-error");
  if (!errorEl) {
    errorEl = document.createElement("vk-callout");
    errorEl.id = "form-error";
    errorEl.setAttribute("variant", "danger");
    errorEl.classList.add("hidden");
    form.prepend(errorEl);
  }
  return errorEl;
}

function normalizeGitLabUrl(input) {
  const trimmed = String(input || "").trim() || "gitlab.com";
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/$/, "");
  }
  return `https://${trimmed.replace(/\/$/, "")}`;
}

function gitlabHost(remoteUrl) {
  try {
    return new URL(remoteUrl).host;
  } catch {
    return remoteUrl;
  }
}

let pluginCatalog = [];

const PLUGIN_ROLES = [
  { key: "host", label: "Change request host" },
  { key: "status", label: "Status source" },
  { key: "preview", label: "Preview source" },
  { key: "files", label: "File source" },
  { key: "stateSync", label: "State sync" },
  { key: "tokenIssuer", label: "Token issuer" },
  { key: "sinks", label: "Comment sink" },
];

async function fetchPluginCatalog() {
  if (pluginCatalog.length > 0) {
    return pluginCatalog;
  }
  try {
    const data = await api("/plugin-catalog");
    pluginCatalog = data.plugins || [];
  } catch {
    pluginCatalog = [];
  }
  return pluginCatalog;
}

function pluginOptionsHtml() {
  return pluginCatalog
    .map((plugin) => `<option value="${escapeHtml(plugin.id)}">${escapeHtml(plugin.id)}</option>`)
    .join("");
}

function populatePluginSelects(form) {
  form.querySelectorAll("[data-plugin-role]").forEach((select) => {
    const current = select.value || form.dataset.host;
    select.innerHTML = pluginOptionsHtml();
    if (current && pluginCatalog.some((plugin) => plugin.id === current)) {
      select.value = current;
    }
  });
}

function integrationsBlock(host = "gitlab") {
  const roleFields = PLUGIN_ROLES.map(
    (role) => `
      <label>${escapeHtml(role.label)}
        <select name="plugin-${role.key}" data-plugin-role="${role.key}">
          ${pluginOptionsHtml()}
        </select>
      </label>
    `,
  ).join("");

  return `
    <details class="integrations">
      <summary>Integrations</summary>
      <div class="integrations-body">
        <p class="auth-section-desc">Map each review capability to a plugin. ${host === "pile" ? "Pile hosts Threads" : "GitLab hosts change requests"}; ACP delivers comments to a rig agent.</p>
        <div class="integrations-roles">
          ${roleFields}
        </div>
        <fieldset class="integrations-settings${host === "pile" ? " hidden" : ""}">
          <legend>GitLab settings</legend>
          <label>GitLab URL
            <input name="gitlabRemoteUrl" placeholder="${escapeHtml(defaultGitlabUrl)}">
          </label>
          <label>Project ID
            <input name="gitlabRemoteProjectId" placeholder="291">
          </label>
          <label>Project path
            <input name="gitlabProjectPath" placeholder="group/site">
          </label>
          <label>Access token
            <span class="field-hint">Leave blank to keep the existing token</span>
            <input name="gitlabAccessToken" type="password" autocomplete="off" placeholder="glpat-…">
          </label>
          <label>Agent username
            <input name="gitlabCursorBotUsername" placeholder="agentpol-bot">
          </label>
          <label>Automation webhook
            <input name="gitlabAutomationWebhookUrl" placeholder="https://…">
          </label>
        </fieldset>
        <fieldset class="integrations-settings">
          <legend>ACP settings</legend>
          <label>Transport
            <select name="acpTransport">
              <option value="http">HTTP/WS (direct)</option>
              <option value="connector">Connector (outbound)</option>
            </select>
          </label>
          <div data-acp-http>
            <label>ACP HTTP/WS URL
              <input name="acpBaseUrl" placeholder="https://acp.example.com">
            </label>
            <label>Runtime token
              <span class="field-hint">Leave blank to keep the existing token</span>
              <input name="acpToken" type="password" autocomplete="off" placeholder="…">
            </label>
            <label>Agent
              <input name="acpAgent" placeholder="coder">
            </label>
            <label>Workdir mode
              <select name="acpWorkdirMode">
                <option value="">Default (clone)</option>
                <option value="clone">clone</option>
                <option value="persistent">persistent</option>
                <option value="host">host</option>
              </select>
            </label>
            <label>Repository URL
              <input name="acpRepoUrl" placeholder="https://…">
            </label>
            <label>Persistent workdir
              <input name="acpWorkdirName" placeholder="my-workdir">
            </label>
            <label>Host workdir path
              <input name="acpWorkdirPath" placeholder="/workspace/repo">
            </label>
            <label>Turn timeout (ms)
              <input name="acpTurnTimeoutMs" type="number" min="0" placeholder="180000">
            </label>
          </div>
          <div data-acp-connector class="hidden">
            <label>Connector token
              <span class="field-hint">Generate a token, then start the connector with it</span>
              <div style="display:flex;gap:.5rem;align-items:center;">
                <input name="acpConnectorToken" readonly placeholder="Not generated">
                <vk-button id="generate-connector-token" type="button">Generate</vk-button>
              </div>
            </label>
          </div>
        </fieldset>
      </div>
    </details>
  `;
}

function applyPluginsToForm(form, plugins) {
  if (!plugins) {
    return;
  }
  for (const role of PLUGIN_ROLES) {
    const select = form.querySelector(`[data-plugin-role="${role.key}"]`);
    if (!select) {
      continue;
    }
    const ref = role.key === "sinks" ? plugins.sinks?.[0] : plugins[role.key];
    if (ref?.plugin) {
      select.value = ref.plugin;
    }
  }
  const settings = plugins.host?.settings || {};
  const setField = (name, value) => {
    const input = form.querySelector(`[name="${name}"]`);
    if (input) {
      input.value = value ?? "";
    }
  };
  setField("gitlabRemoteUrl", settings.remoteUrl);
  setField("gitlabRemoteProjectId", settings.remoteProjectId);
  setField("gitlabProjectPath", settings.projectPath);
  setField("gitlabCursorBotUsername", settings.cursorBotUsername);
  setField("gitlabAutomationWebhookUrl", settings.automationWebhookUrl);

  const acp = acpSettingsFromPlugins(plugins);
  setField("acpBaseUrl", acp.baseUrl);
  setField("acpAgent", acp.agent);
  setField("acpRepoUrl", acp.repoUrl);
  setField("acpWorkdirName", acp.workdirName);
  setField("acpWorkdirPath", acp.workdirPath);
  setField("acpTurnTimeoutMs", acp.turnTimeoutMs);
  const acpTransport = form.querySelector('[name="acpTransport"]');
  if (acpTransport) {
    acpTransport.value = acp.transport || "http";
  }
  toggleAcpTransport(form);
  const workdirMode = form.querySelector('[name="acpWorkdirMode"]');
  if (workdirMode) {
    workdirMode.value = acp.workdirMode || "";
  }
}

function acpSettingsFromPlugins(plugins) {
  const refs = [
    plugins.host,
    plugins.status,
    plugins.preview,
    plugins.files,
    plugins.stateSync,
    plugins.tokenIssuer,
    ...(plugins.sinks || []),
  ];
  return refs.find((ref) => ref?.plugin === "acp")?.settings || {};
}

async function loadProjectPlugins(form, projectId) {
  await fetchPluginCatalog();
  populatePluginSelects(form);
  try {
    const { plugins } = await api(`/projects/${projectId}/plugins`);
    applyPluginsToForm(form, plugins);
  } catch {
    // keep the catalog defaults if the project has no saved config
  }
}

function gitlabSettingsFromForm(form, fallback = {}) {
  const read = (name) => String(form.querySelector(`[name="${name}"]`)?.value || "").trim();
  const settings = {};
  const remoteUrl = read("gitlabRemoteUrl") || fallback.remoteUrl || "";
  const remoteProjectId = read("gitlabRemoteProjectId") || fallback.remoteProjectId || "";
  const projectPath = read("gitlabProjectPath") || fallback.projectPath || "";
  const cursorBotUsername = read("gitlabCursorBotUsername");
  const automationWebhookUrl = read("gitlabAutomationWebhookUrl");
  if (remoteUrl) {
    settings.remoteUrl = normalizeGitLabUrl(remoteUrl);
  }
  if (remoteProjectId) {
    settings.remoteProjectId = remoteProjectId;
  }
  if (projectPath) {
    settings.projectPath = projectPath;
  }
  if (cursorBotUsername) {
    settings.cursorBotUsername = cursorBotUsername;
  }
  if (automationWebhookUrl) {
    settings.automationWebhookUrl = automationWebhookUrl;
  }
  return settings;
}

function hasPluginSelection(form) {
  return Boolean(form.querySelector('[data-plugin-role="host"]')?.value);
}

function pluginPayloadFromForm(form, fallback = {}) {
  const plugins = { sinks: [] };
  for (const role of PLUGIN_ROLES) {
    const select = form.querySelector(`[data-plugin-role="${role.key}"]`);
    const plugin = select?.value || "";
    if (!plugin) {
      continue;
    }
    const settings =
      plugin === "gitlab"
        ? gitlabSettingsFromForm(form, fallback)
        : plugin === "acp"
          ? acpSettingsFromForm(form)
          : {};
    const ref = { plugin, settings };
    if (role.key === "sinks") {
      plugins.sinks.push(ref);
    } else {
      plugins[role.key] = ref;
    }
  }
  const secrets = {};
  const accessToken = String(form.querySelector('[name="gitlabAccessToken"]')?.value || "").trim();
  if (accessToken) {
    secrets.gitlab = { accessToken };
  }
  const acpToken = String(form.querySelector('[name="acpToken"]')?.value || "").trim();
  if (acpToken) {
    secrets.acp = { token: acpToken };
  }
  return { plugins, secrets: Object.keys(secrets).length > 0 ? secrets : undefined };
}

function acpSettingsFromForm(form) {
  const read = (name) => String(form.querySelector(`[name="${name}"]`)?.value || "").trim();
  const transport = form.querySelector('[name="acpTransport"]')?.value || "http";
  const settings = { transport };
  if (transport === "connector") {
    return settings;
  }
  const baseUrl = read("acpBaseUrl");
  const agent = read("acpAgent");
  const repoUrl = read("acpRepoUrl");
  const workdirName = read("acpWorkdirName");
  const workdirPath = read("acpWorkdirPath");
  const turnTimeoutMs = read("acpTurnTimeoutMs");
  const workdirMode = form.querySelector('[name="acpWorkdirMode"]')?.value || "";
  if (baseUrl) {
    settings.baseUrl = baseUrl;
  }
  if (agent) {
    settings.agent = agent;
  }
  if (workdirMode) {
    settings.workdirMode = workdirMode;
  }
  if (repoUrl) {
    settings.repoUrl = repoUrl;
  }
  if (workdirName) {
    settings.workdirName = workdirName;
  }
  if (workdirPath) {
    settings.workdirPath = workdirPath;
  }
  if (turnTimeoutMs) {
    const parsedTimeout = Number(turnTimeoutMs);
    if (Number.isFinite(parsedTimeout)) {
      settings.turnTimeoutMs = parsedTimeout;
    }
  }
  return settings;
}

function toggleAcpTransport(form) {
  const transport = form.querySelector('[name="acpTransport"]')?.value || "http";
  form.querySelector("[data-acp-http]")?.classList.toggle("hidden", transport === "connector");
  form.querySelector("[data-acp-connector]")?.classList.toggle("hidden", transport !== "connector");
}

function wireAcpConnector(form, projectId) {
  const select = form.querySelector('[name="acpTransport"]');
  select?.addEventListener("change", () => toggleAcpTransport(form));
  toggleAcpTransport(form);
  form.querySelector("#generate-connector-token")?.addEventListener("click", async (event) => {
    event.preventDefault();
    const input = form.querySelector('[name="acpConnectorToken"]');
    if (!projectId) {
      if (input) input.value = "Save the project first, then generate";
      return;
    }
    try {
      const { token } = await api(`/projects/${projectId}/connector-token`, { method: "POST" });
      if (input) input.value = token;
    } catch (error) {
      if (input) input.value = error.message;
    }
  });
}

function projectPickerField({ project = null, disabled = true, placeholder = "Choose a project…" }) {
  const options = project
    ? [{ value: String(project.remoteProjectId), label: project.projectPath }]
    : [];
  const optionsAttr = escapeHtml(JSON.stringify(options));
  const value = project ? String(project.remoteProjectId) : "";
  return `
    <vk-combobox
      id="gitlab-project-picker"
      label="Project"
      placeholder="${escapeHtml(placeholder)}"
      options="${optionsAttr}"
      value="${escapeHtml(value)}"
      ${disabled ? "disabled" : ""}
      required
    ></vk-combobox>
  `;
}

function getProjectPicker(form) {
  return form.querySelector("#gitlab-project-picker");
}

function projectPathFromPicker(picker) {
  if (!picker?.value) {
    return "";
  }
  try {
    const options = JSON.parse(picker.getAttribute("options") || "[]");
    const match = options.find((option) => String(option.value) === String(picker.value));
    return match?.label || "";
  } catch {
    return "";
  }
}

function setProjectPickerOptions(form, projects, { previousValue = "" } = {}) {
  const picker = getProjectPicker(form);
  if (!picker) {
    return;
  }

  const options = projects.map((project) => ({
    value: String(project.id),
    label: project.path_with_namespace,
  }));
  picker.setAttribute("options", JSON.stringify(options));
  picker.removeAttribute("disabled");

  if (previousValue && options.some((option) => option.value === previousValue)) {
    picker.value = previousValue;
  } else if (options.length === 1) {
    picker.value = options[0].value;
  } else {
    picker.value = "";
  }
}

/** The choice of the host, for a new project on a server that knows a Pile. */
function hostField(host) {
  if (!pileUrl) return "";
  return `
    <label>Host
      <select id="project-host">
        <option value="gitlab" ${host === "gitlab" ? "selected" : ""}>GitLab</option>
        <option value="pile" ${host === "pile" ? "selected" : ""}>Pile (${escapeHtml(gitlabHost(pileUrl))})</option>
      </select>
    </label>
  `;
}

function pileFormFields(project) {
  return `
    ${project ? "" : hostField("pile")}
    <div class="auth-section">
      <p class="auth-section-title">Token of Roast's agent</p>
      <p class="auth-section-desc">In Pile, make an agent for Roast and a token for that agent: level <code>write</code>, only the repositories of this project, no managing or releasing. A token of a person is refused.</p>
      <label>Token
        ${project ? '<span class="field-hint">Leave blank to keep the existing token</span>' : ""}
        <input name="accessToken" type="password" autocomplete="off" ${project ? "" : "required"}>
      </label>
      <div class="form-actions-inline">
        <vk-button type="button" id="load-gitlab-projects" variant="secondary">${project ? "Reload" : "Load"} repositories</vk-button>
      </div>
    </div>
    ${projectPickerField({ project, disabled: !project, placeholder: "Choose a repository…" })}
    ${integrationsBlock("pile")}
    <vk-callout id="form-error" variant="danger" class="hidden"></vk-callout>
    <div id="created-secret"></div>
  `;
}

function projectFormFields(project = null, provider = "gitlab") {
  if (provider === "pile") return pileFormFields(project);
  const isEdit = Boolean(project);
  const remoteUrl = project?.remoteUrl || defaultGitlabUrl;
  const host = gitlabHost(remoteUrl);

  if (isEdit) {
    return `
      <label>GitLab instance
        <input name="remoteUrl" required value="${escapeHtml(remoteUrl)}" placeholder="gitlab.com">
      </label>
      <label>Access token
        <span class="field-hint">Leave blank to keep the existing token</span>
        <input name="accessToken" type="password" autocomplete="off" placeholder="glpat-…">
      </label>
      <div class="form-actions-inline">
        <vk-button type="button" id="load-gitlab-projects" variant="secondary">Reload projects</vk-button>
      </div>
      ${projectPickerField({ project, disabled: false })}
      ${integrationsBlock()}
      <vk-callout id="form-error" variant="danger" class="hidden"></vk-callout>
      <div id="created-secret"></div>
    `;
  }

  const manualOnly = !gitlabOAuthConfigured;

  return `
    ${hostField("gitlab")}
    <label>GitLab instance
      <input name="remoteUrl" required value="${escapeHtml(remoteUrl)}" placeholder="gitlab.com">
    </label>

    ${
      manualOnly
        ? `
      <div class="auth-section">
        <p class="auth-section-title">Personal access token</p>
        <p class="auth-section-desc">Create a token on ${escapeHtml(host)} with <code>api</code> scope, paste it below, then load your projects.</p>
        <label>Access token
          <input name="accessToken" type="password" autocomplete="off" placeholder="glpat-…" required>
        </label>
        <div class="form-actions-inline">
          <vk-button type="button" id="load-gitlab-projects" variant="secondary">Load projects</vk-button>
        </div>
      </div>
    `
        : `
      <div class="auth-section">
        <p class="auth-section-title">Authenticate</p>
        <p class="auth-section-desc">Connect with GitLab or paste a personal access token — pick one.</p>

        <div class="auth-method-picker" role="tablist" aria-label="Authentication method">
          <button type="button" class="auth-method-option is-active" data-auth-mode="oauth" role="tab" aria-selected="true">
            <span class="auth-method-name">Connect with GitLab</span>
            <span class="auth-method-detail">Sign in on ${escapeHtml(host)} — no token to copy</span>
          </button>
          <button type="button" class="auth-method-option" data-auth-mode="manual" role="tab" aria-selected="false">
            <span class="auth-method-name">Personal access token</span>
            <span class="auth-method-detail">Paste a glpat-… token manually</span>
          </button>
        </div>

        <div id="auth-oauth-panel" class="auth-method-panel" role="tabpanel">
          <vk-button type="button" id="connect-gitlab-oauth" variant="primary">Connect with GitLab</vk-button>
          <div id="oauth-connected" class="hidden">
            <vk-callout variant="success">Connected to ${escapeHtml(host)}. Pick a project below.</vk-callout>
          </div>
        </div>

        <div id="auth-manual-panel" class="auth-method-panel hidden" role="tabpanel" hidden>
          <label>Access token
            <input id="access-token-manual" type="password" autocomplete="off" placeholder="glpat-…">
          </label>
          <div class="form-actions-inline">
            <vk-button type="button" id="load-gitlab-projects" variant="secondary">Load projects</vk-button>
          </div>
        </div>
      </div>
    `
    }

    ${projectPickerField({ disabled: true })}
    ${integrationsBlock()}
    <vk-callout id="form-error" variant="danger" class="hidden"></vk-callout>
    <div id="created-secret"></div>
  `;
}

async function loadGitlabProjectOptions(form, button) {
  const errorEl = formErrorEl(form);
  const picker = getProjectPicker(form);
  const remoteUrlInput = form.querySelector('[name="remoteUrl"]');
  const oauthPanel = form.querySelector("#auth-oauth-panel");
  const onOAuth = Boolean(oauthPanel && !oauthPanel.classList.contains("hidden"));
  const accessToken = onOAuth ? "" : getAccessTokenFromForm(form);

  errorEl.classList.add("hidden");

  if (!onOAuth && !accessToken) {
    errorEl.textContent =
      gitlabOAuthConfigured && oauthPanel
        ? "Enter an access token, then load projects."
        : "Enter an access token before loading projects.";
    errorEl.classList.remove("hidden");
    return;
  }

  const previous = picker?.value || "";
  if (button) {
    button.loading = true;
  }
  if (picker) {
    picker.setAttribute("loading", "");
    picker.setAttribute("disabled", "");
  }

  const onPile = form.dataset.host === "pile";
  const requestBody = onPile ? {} : { remoteUrl: normalizeGitLabUrl(remoteUrlInput.value) };
  if (!onOAuth) {
    requestBody.accessToken = String(accessToken);
  }

  try {
    const { projects, remoteUrl } = await api(onPile ? "/pile/projects" : "/gitlab/projects", {
      method: "POST",
      body: JSON.stringify(requestBody),
    });

    if (remoteUrlInput) remoteUrlInput.value = remoteUrl;
    if (onOAuth) {
      form.querySelector("#oauth-connected")?.classList.remove("hidden");
    }

    if (projects.length === 0) {
      picker?.setAttribute("options", "[]");
      picker?.removeAttribute("value");
      picker?.setAttribute("disabled", "");
      errorEl.textContent = "No projects found for this token.";
      errorEl.classList.remove("hidden");
      return;
    }

    setProjectPickerOptions(form, projects, { previousValue: previous });
  } catch (error) {
    errorEl.textContent = error.message;
    errorEl.classList.remove("hidden");
  } finally {
    if (button) {
      button.loading = false;
    }
    picker?.removeAttribute("loading");
  }
}

function getAccessTokenFromForm(form) {
  const manual = form.querySelector("#access-token-manual");
  const field = form.querySelector('[name="accessToken"]');
  const value = manual?.value || field?.value || "";
  return String(value).trim();
}

function clearAccessTokenOnForm(form) {
  const manual = form.querySelector("#access-token-manual");
  const field = form.querySelector('[name="accessToken"]');
  if (manual) {
    manual.value = "";
  }
  if (field && field !== manual) {
    field.value = "";
  }
}

function setAuthMode(form, mode, { preserveToken = false } = {}) {
  const oauthPanel = form.querySelector("#auth-oauth-panel");
  const manualPanel = form.querySelector("#auth-manual-panel");
  if (!oauthPanel || !manualPanel) {
    return;
  }

  const isOAuth = mode === "oauth";
  oauthPanel.classList.toggle("hidden", !isOAuth);
  oauthPanel.hidden = !isOAuth;
  manualPanel.classList.toggle("hidden", isOAuth);
  manualPanel.hidden = isOAuth;

  form.querySelectorAll(".auth-method-option").forEach((button) => {
    const active = button.dataset.authMode === mode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });

  if (isOAuth && !preserveToken) {
    clearAccessTokenOnForm(form);
  }
}

function wireGitlabProjectForm(form) {
  const button = form.querySelector("#load-gitlab-projects");
  button?.addEventListener("click", () => loadGitlabProjectOptions(form, button));

  form.querySelectorAll(".auth-method-option").forEach((option) => {
    option.addEventListener("click", () => setAuthMode(form, option.dataset.authMode));
  });

  const connectButton = form.querySelector("#connect-gitlab-oauth");
  connectButton?.addEventListener("click", () => {
    const remoteUrlInput = form.querySelector('[name="remoteUrl"]');
    const host = gitlabHost(normalizeGitLabUrl(remoteUrlInput?.value || defaultGitlabUrl));
    const oauthHost = gitlabHost(defaultGitlabUrl);
    if (host !== oauthHost) {
      const errorEl = formErrorEl(form);
      errorEl.textContent = `Connect with GitLab works only with ${oauthHost}. For ${host}, use a personal access token.`;
      errorEl.classList.remove("hidden");
      errorEl.scrollIntoView({ block: "nearest" });
      return;
    }
    window.location.href = `${API}/gitlab/oauth/start`;
  });
}

async function applyOAuthTokenToForm(form) {
  const errorEl = formErrorEl(form);
  const loadBtn = form.querySelector("#load-gitlab-projects");

  try {
    const data = await api("/gitlab/oauth/token");
    if (!data.connected) {
      errorEl.textContent = "No GitLab connection found. Try connecting again.";
      errorEl.classList.remove("hidden");
      return;
    }

    form.querySelector('[name="remoteUrl"]').value = data.remoteUrl;
    setAuthMode(form, "oauth", { preserveToken: true });
    form.querySelector("#oauth-connected")?.classList.remove("hidden");
    await loadGitlabProjectOptions(form, loadBtn);
  } catch (error) {
    errorEl.textContent = error.message;
    errorEl.classList.remove("hidden");
  }
}

function projectPayloadFromForm(form, { isEdit }) {
  const formData = new FormData(form);
  const picker = getProjectPicker(form);
  const oauthPanel = form.querySelector("#auth-oauth-panel");
  const onOAuth = Boolean(oauthPanel && !oauthPanel.classList.contains("hidden"));
  const accessToken = onOAuth ? "" : getAccessTokenFromForm(form);

  const onPile = form.dataset.host === "pile";
  const payload = {
    ...(onPile
      ? { provider: "pile" }
      : { remoteUrl: normalizeGitLabUrl(formData.get("remoteUrl")) }),
    remoteProjectId: picker?.value || "",
    projectPath: projectPathFromPicker(picker),
  };

  if (accessToken) {
    payload.accessToken = accessToken;
  } else if (!isEdit && !onOAuth) {
    throw new Error(
      gitlabOAuthConfigured
        ? "Enter an access token and load projects."
        : "Access token is required.",
    );
  }

  if (!payload.remoteProjectId || !payload.projectPath) {
    throw new Error(
      onOAuth
        ? "Connect with GitLab and select a project."
        : onPile
          ? "Load the repositories and select one."
          : "Select a GitLab project.",
    );
  }

  return payload;
}

function renderProjects(root, user) {
  setAuthLayout(false);
  const displayName = user?.name || user?.email || "Admin";
  const oauthError = root._gitlabOAuthError
    ? `<vk-callout variant="danger" style="margin-bottom:1rem;">${escapeHtml(root._gitlabOAuthError)}</vk-callout>`
    : "";
  root._gitlabOAuthError = null;

  root.innerHTML = `
    <div class="admin-shell">
      <vk-page-header class="admin-header">
        <span slot="title">Slopkit Roast Admin</span>
        <span slot="description">Signed in as ${escapeHtml(displayName)}</span>
        <vk-button slot="actions" variant="ghost" id="logout">Logout</vk-button>
      </vk-page-header>
      ${oauthError}
      <section class="projects-section" aria-labelledby="projects-heading">
        <div class="projects-section-head">
          <div>
            <h2 id="projects-heading" class="projects-heading">Projects</h2>
            <p class="projects-lede">GitLab repos with visual review on preview deploys.</p>
          </div>
          <vk-button variant="primary" id="add-project" class="projects-add-btn">Add project</vk-button>
        </div>
        <div id="projects-list" class="projects-list"></div>
      </section>
      <section class="projects-section" aria-labelledby="connections-heading" style="margin-top:2rem;">
        <div class="projects-section-head">
          <div>
            <h2 id="connections-heading" class="projects-heading">Dashboard connections</h2>
            <p class="projects-lede">Dashboards that requested agent access. Approve to bind a project.</p>
          </div>
        </div>
        <div id="connections-list" class="projects-list"></div>
      </section>
    </div>
    <vk-modal id="project-modal" max-width="640px">
      <span slot="title" id="project-modal-title">New project</span>
      <form id="project-form" class="form-grid"></form>
      <div slot="footer" class="modal-footer">
        <vk-button variant="ghost" type="button" id="cancel-project">Cancel</vk-button>
        <vk-button variant="primary" type="button" id="submit-project">Create project</vk-button>
      </div>
    </vk-modal>
    <vk-modal id="ci-modal" max-width="720px">
      <span slot="title">CI setup</span>
      <div id="ci-modal-body" class="ci-setup"></div>
      <div slot="footer" class="modal-footer">
        <vk-button variant="primary" type="button" id="close-ci-modal">Done</vk-button>
      </div>
    </vk-modal>
    <vk-modal id="review-link-modal" max-width="640px">
      <span slot="title">Review link</span>
      <form id="review-link-form" class="form-grid">
        <label><span id="review-link-label">Merge request IID</span>
          <input name="mrIid" type="number" min="1" required placeholder="42">
        </label>
        <vk-callout variant="info">Share this link with reviewers. It redirects to the preview site and opens the review panel.</vk-callout>
        <div id="review-link-result" class="hidden"></div>
        <vk-callout id="review-link-error" variant="danger" class="hidden"></vk-callout>
      </form>
      <div slot="footer" class="modal-footer">
        <vk-button variant="ghost" type="button" id="close-review-link-modal">Close</vk-button>
        <vk-button variant="primary" type="button" id="generate-review-link">Generate link</vk-button>
      </div>
    </vk-modal>
  `;

  root.querySelector("#logout").addEventListener("click", async () => {
    await api("/logout", { method: "POST" });
    boot(root);
  });

  root.querySelector("#add-project").addEventListener("click", () => openProjectModal(root));
  root.querySelector("#cancel-project").addEventListener("click", () => closeProjectModal(root));
  root.querySelector("#project-modal").addEventListener("vk-close", () => resetProjectModal(root));
  root.querySelector("#close-ci-modal").addEventListener("click", () => {
    root.querySelector("#ci-modal").open = false;
  });
  root.querySelector("#close-review-link-modal").addEventListener("click", () => {
    root.querySelector("#review-link-modal").open = false;
  });
  root.querySelector("#generate-review-link").addEventListener("click", () => {
    root.querySelector("#review-link-form").requestSubmit();
  });
  root.querySelector("#review-link-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const project = root._reviewLinkProject;
    if (!project) return;

    const form = new FormData(event.target);
    const mrIid = String(form.get("mrIid") || "").trim();
    const errorEl = root.querySelector("#review-link-error");
    const resultEl = root.querySelector("#review-link-result");
    const generateBtn = root.querySelector("#generate-review-link");

    errorEl.classList.add("hidden");
    resultEl.classList.add("hidden");
    generateBtn.loading = true;

    try {
      const result = await api(`/projects/${project.id}/review-link?mr=${encodeURIComponent(mrIid)}`);
      const previewNote = result.deployed
        ? "Preview is deployed."
        : result.previewUrl
          ? `Preview: ${result.previewUrl} (${result.previewStatus || "status unknown"})`
          : result.previewError ||
            (project.provider === "pile"
              ? "The Thread has no preview."
              : "No preview URL found on the merge request.");

      resultEl.classList.remove("hidden");
      resultEl.innerHTML = `
        <div class="ci-block">
          <div class="ci-block-head">
            <span>Open review link</span>
            <vk-copy id="copy-review-link" label="Copy"></vk-copy>
          </div>
          <pre class="ci-pre">${escapeHtml(result.url)}</pre>
        </div>
        <vk-callout variant="${result.deployed ? "success" : "info"}">${escapeHtml(previewNote)}</vk-callout>
        ${result.mrUrl ? `<p style="margin:0.75rem 0 0; font-size:0.875rem;"><a href="${escapeHtml(result.mrUrl)}" target="_blank" rel="noopener">${project.provider === "pile" ? "View the Thread in Pile" : "View MR on GitLab"}</a></p>` : ""}
      `;
      resultEl.querySelector("#copy-review-link")?.setAttribute("text", result.url);
    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.classList.remove("hidden");
    } finally {
      generateBtn.loading = false;
    }
  });
  loadProjects(root);
  loadConnections(root);
  fetchPluginCatalog();

  if (root._gitlabOAuthReturn) {
    root._gitlabOAuthReturn = false;
    openProjectModal(root);
    requestAnimationFrame(() => {
      const form = root.querySelector("#project-form");
      if (form) {
        applyOAuthTokenToForm(form);
      }
    });
  }
}

function serviceOrigin() {
  return window.location.origin;
}

function buildCiSnippets(project, reviewSecret) {
  const apiUrl = serviceOrigin();
  const request = project.provider === "pile" ? "$PILE_THREAD" : "$CI_MERGE_REQUEST_IID";
  return {
    variables: `VISUAL_REVIEW_SECRET=${reviewSecret}\nVISUAL_REVIEW_API_URL=${apiUrl}`,
    tokenCmd: `npm run generate-token -- \\\n  --secret="$VISUAL_REVIEW_SECRET" \\\n  --project-id=${project.remoteProjectId} \\\n  --mr=${request}`,
    embed: `<link rel="stylesheet" href="${apiUrl}/toolbar.css">\n<script\n  src="${apiUrl}/toolbar/toolbar.js"\n  type="module"\n  defer\n  data-review-api-url="${apiUrl}"\n  data-project-id="${project.remoteProjectId}"\n  data-change-request-id="${request}"\n  data-remote-url="${project.remoteUrl}"\n  data-project-path="${project.projectPath}"\n  data-review-token="$VISUAL_REVIEW_TOKEN"\n  data-mode="preview"\n></script>`,
  };
}

function ciBlock(label, text, copyId) {
  return `
    <div class="ci-block">
      <div class="ci-block-head">
        <span>${escapeHtml(label)}</span>
        <vk-copy id="${copyId}" label="Copy"></vk-copy>
      </div>
      <pre class="ci-pre">${escapeHtml(text)}</pre>
    </div>
  `;
}

function openReviewLinkModal(root, project) {
  const modal = root.querySelector("#review-link-modal");
  const form = root.querySelector("#review-link-form");
  const resultEl = root.querySelector("#review-link-result");
  const errorEl = root.querySelector("#review-link-error");

  root._reviewLinkProject = project;
  form.reset();
  const onPile = project.provider === "pile";
  const idField = form.querySelector('[name="mrIid"]');
  idField.type = onPile ? "text" : "number";
  idField.placeholder = onPile ? "The last part of the Thread's address" : "42";
  root.querySelector("#review-link-label").textContent = onPile ? "Thread ID" : "Merge request IID";
  resultEl.classList.add("hidden");
  errorEl.classList.add("hidden");
  modal.open = true;
  requestAnimationFrame(() => form.querySelector("input")?.focus());
}

async function openCiSetupModal(root, project) {
  const modal = root.querySelector("#ci-modal");
  const body = root.querySelector("#ci-modal-body");
  body.innerHTML = "<vk-skeleton style=\"height:160px;\"></vk-skeleton>";
  modal.open = true;

  try {
    const { reviewSecret } = await api(`/projects/${project.id}/secret`);
    const snippets = buildCiSnippets(project, reviewSecret);
    body.innerHTML = `
      <vk-callout variant="info">${
        project.provider === "pile"
          ? "Add the review secret to the Checks' secrets, and generate a token in the Check that puts up the preview."
          : "Add variables in GitLab → Settings → CI/CD. Generate tokens per MR in preview jobs."
      }</vk-callout>
      ${ciBlock(project.provider === "pile" ? "Variables" : "GitLab CI variables", snippets.variables, "copy-ci-vars")}
      ${ciBlock("Generate token (preview job)", snippets.tokenCmd, "copy-ci-token")}
      ${ciBlock("Embed snippet (preview layout)", snippets.embed, "copy-ci-embed")}
    `;
    body.querySelector("#copy-ci-vars")?.setAttribute("text", snippets.variables);
    body.querySelector("#copy-ci-token")?.setAttribute("text", snippets.tokenCmd);
    body.querySelector("#copy-ci-embed")?.setAttribute("text", snippets.embed);
  } catch (error) {
    body.innerHTML = `<vk-callout variant="danger">${escapeHtml(error.message)}</vk-callout>`;
  }
}

const CONNECTIONS_API = "/admin/oauth";

async function connectionsApi(path, options = {}) {
  const headers = options.body ? { "Content-Type": "application/json" } : {};
  const response = await fetch(`${CONNECTIONS_API}${path}`, {
    credentials: "same-origin",
    ...options,
    headers: { ...headers, ...options.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

async function loadConnections(root) {
  const listEl = root.querySelector("#connections-list");
  if (!listEl) return;
  listEl.innerHTML = `<div class="projects-loading"><vk-skeleton style="height:6rem;border-radius:var(--vk-radius-xl);"></vk-skeleton></div>`;
  try {
    const { clients } = await connectionsApi("/clients");
    if (!clients || clients.length === 0) {
      listEl.innerHTML = `<vk-callout variant="info">No dashboards have connected yet.</vk-callout>`;
      return;
    }
    listEl.innerHTML = clients
      .map(
        (client) => `
      <vk-card size="sm" style="margin-bottom:0.5rem;">
        <div style="display:flex;justify-content:space-between;gap:0.75rem;align-items:center;flex-wrap:wrap;">
          <div>
            <div style="font-weight:600;">${escapeHtml(client.name || client.clientId)}</div>
            <div style="font-size:0.75rem;color:var(--vk-color-text-secondary,#64748b);">
              ${escapeHtml(client.status)} · ${escapeHtml(client.dashboardOrigin || "no origin")}${
                client.projectId ? ` · project ${escapeHtml(client.projectId)}` : ""
              }
            </div>
          </div>
          <div style="display:flex;gap:0.5rem;">
            ${
              client.status === "pending"
                ? `<vk-button size="sm" variant="primary" data-approve="${escapeHtml(client.clientId)}">Approve</vk-button>`
                : ""
            }
            ${
              client.status === "approved"
                ? `<vk-button size="sm" variant="ghost" data-rotate="${escapeHtml(client.clientId)}">Rotate secret</vk-button>
                   <vk-button size="sm" variant="ghost" data-revoke="${escapeHtml(client.clientId)}">Revoke</vk-button>`
                : ""
            }
            ${
              client.status !== "revoked"
                ? `<vk-button size="sm" variant="ghost" data-deny="${escapeHtml(client.clientId)}">Deny</vk-button>`
                : ""
            }
          </div>
        </div>
      </vk-card>`,
      )
      .join("");

    const act = async (button, action) => {
      button.loading = true;
      try {
        const result = await connectionsApi(`/clients/${encodeURIComponent(button.dataset[action])}/${action}`, {
          method: "POST",
          ...(action === "approve" ? { body: "{}" } : {}),
        });
        if (action === "rotate") {
          window.alert(`New client secret (copy it now):\n\n${result.clientSecret}`);
        }
        await loadConnections(root);
      } catch (error) {
        alert(error.message);
        button.loading = false;
      }
    };
    listEl.querySelectorAll("[data-approve]").forEach((btn) => btn.addEventListener("click", () => act(btn, "approve")));
    listEl.querySelectorAll("[data-deny]").forEach((btn) => btn.addEventListener("click", () => act(btn, "deny")));
    listEl.querySelectorAll("[data-revoke]").forEach((btn) => btn.addEventListener("click", () => act(btn, "revoke")));
    listEl.querySelectorAll("[data-rotate]").forEach((btn) => btn.addEventListener("click", () => act(btn, "rotate")));
  } catch (error) {
    listEl.innerHTML = `<vk-callout variant="danger">${escapeHtml(error.message)}</vk-callout>`;
  }
}

function renderEmptyProjects() {
  return `
    <div class="projects-empty">
      <div class="projects-empty-card">
        <div class="projects-empty-icon" aria-hidden="true">
          <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
            <rect x="8" y="14" width="48" height="36" rx="6" stroke="currentColor" stroke-width="2"/>
            <path d="M20 28h24M20 36h16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <circle cx="48" cy="20" r="8" fill="currentColor" opacity="0.15"/>
            <path d="M45 20l2 2 4-4" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <h3 class="projects-empty-title">No projects yet</h3>
        <p class="projects-empty-copy">Connect a GitLab repository to embed the review toolbar on preview deployments and collect pinned feedback in merge requests.</p>
        <ol class="projects-empty-steps">
          <li>Add a project and connect GitLab</li>
          <li>Copy CI variables into your pipeline</li>
          <li>Share review links per merge request</li>
        </ol>
        <vk-button variant="primary" id="empty-add-project">Add your first project</vk-button>
      </div>
    </div>
  `;
}

function renderProjectCard(project) {
  return `
    <vk-card variant="elevated" class="project-card" data-project-id="${escapeHtml(project.id)}">
      <span slot="header">${escapeHtml(project.projectPath)}</span>
      <p class="project-card-meta">${escapeHtml(gitlabHost(project.remoteUrl))}</p>
      <div slot="footer" class="project-card-actions">
        <vk-button size="sm" data-ci="${escapeHtml(project.id)}">CI setup</vk-button>
        <vk-button size="sm" variant="secondary" data-review-link="${escapeHtml(project.id)}">Review link</vk-button>
        <vk-button size="sm" variant="ghost" data-edit="${escapeHtml(project.id)}">Edit</vk-button>
        <vk-button size="sm" variant="ghost" data-secret="${escapeHtml(project.id)}">Secret</vk-button>
      </div>
    </vk-card>
  `;
}

function wireProjectActions(root, listEl) {
  listEl.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const { projects: all } = await api("/projects");
      const project = all.find((p) => p.id === btn.dataset.edit);
      openProjectModal(root, project);
    });
  });
  listEl.querySelectorAll("[data-ci]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const { projects: all } = await api("/projects");
      const project = all.find((p) => p.id === btn.dataset.ci);
      if (project) {
        openCiSetupModal(root, project);
      }
    });
  });
  listEl.querySelectorAll("[data-review-link]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const { projects: all } = await api("/projects");
      const project = all.find((p) => p.id === btn.dataset.reviewLink);
      if (project) {
        openReviewLinkModal(root, project);
      }
    });
  });
  listEl.querySelectorAll("[data-secret]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const { reviewSecret } = await api(`/projects/${btn.dataset.secret}/secret`);
      window.prompt("Review secret (copy now):", reviewSecret);
    });
  });
}

async function loadProjects(root) {
  const listEl = root.querySelector("#projects-list");
  const section = root.querySelector(".projects-section");
  listEl.innerHTML = `<div class="projects-loading"><vk-skeleton style="height:11rem;border-radius:var(--vk-radius-xl);"></vk-skeleton></div>`;
  try {
    const { projects } = await api("/projects");
    section?.classList.toggle("is-empty", projects.length === 0);

    if (projects.length === 0) {
      listEl.innerHTML = renderEmptyProjects();
      listEl.querySelector("#empty-add-project")?.addEventListener("click", () => openProjectModal(root));
      return;
    }

    listEl.innerHTML = `
      <div class="projects-grid">
        ${projects.map((project) => renderProjectCard(project)).join("")}
      </div>
    `;
    wireProjectActions(root, listEl);
  } catch (error) {
    listEl.innerHTML = `<vk-callout variant="danger">${escapeHtml(error.message)}</vk-callout>`;
  }
}

function closeProjectModal(root) {
  const modal = root.querySelector("#project-modal");
  if (modal) {
    modal.open = false;
  }
}

function resetProjectModal(root) {
  const form = root.querySelector("#project-form");
  const footer = root.querySelector(".modal-footer");
  const submitBtn = root.querySelector("#submit-project");
  if (form) {
    if (form._submitHandler) {
      form.removeEventListener("submit", form._submitHandler);
      form._submitHandler = null;
    }
    form.innerHTML = "";
  }
  if (footer) {
    footer.classList.remove("hidden");
  }
  if (submitBtn) {
    if (submitBtn._clickHandler) {
      submitBtn.removeEventListener("click", submitBtn._clickHandler);
      submitBtn._clickHandler = null;
    }
    submitBtn.textContent = "Create project";
    submitBtn.loading = false;
  }
  root._editingProject = null;
}

function openProjectModal(root, project = null) {
  const modal = root.querySelector("#project-modal");
  const form = root.querySelector("#project-form");
  const title = root.querySelector("#project-modal-title");
  const submitBtn = root.querySelector("#submit-project");
  const footer = root.querySelector(".modal-footer");

  root._editingProject = project;
  title.textContent = project ? "Edit project" : "New project";
  submitBtn.textContent = project ? "Save changes" : "Create project";
  const showFields = (host) => {
    form.dataset.host = host;
    form.innerHTML = projectFormFields(project, host);
    wireGitlabProjectForm(form);
    wireAcpConnector(form, project?.id || null);
    if (host === "pile") {
      form.querySelectorAll("[data-plugin-role]").forEach((select) => {
        select.value = host;
      });
    }
    form.querySelector("#project-host")?.addEventListener("change", (event) => {
      showFields(event.target.value);
      form.querySelector("#project-host").focus();
    });
  };
  showFields(project?.provider === "pile" ? "pile" : "gitlab");
  form.classList.remove("hidden");
  footer.classList.remove("hidden");
  submitBtn.variant = "primary";

  if (project) {
    loadProjectPlugins(form, project.id);
  } else if (pluginCatalog.length === 0) {
    fetchPluginCatalog().then(() => populatePluginSelects(form));
  }

  const existingHandler = form._submitHandler;
  if (existingHandler) {
    form.removeEventListener("submit", existingHandler);
  }

  const submitHandler = async (event) => {
    event.preventDefault();
    const errorEl = formErrorEl(form);
    errorEl.classList.add("hidden");

    let payload;
    try {
      payload = projectPayloadFromForm(form, { isEdit: Boolean(project) });
    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.classList.remove("hidden");
      return;
    }

    submitBtn.loading = true;
    try {
      const result = project
        ? await api(`/projects/${project.id}`, { method: "PUT", body: JSON.stringify(payload) })
        : await api("/projects", { method: "POST", body: JSON.stringify(payload) });

      const savedId = result.project?.id;
      if (savedId && hasPluginSelection(form)) {
        const { plugins, secrets } = pluginPayloadFromForm(form, payload);
        await api(`/projects/${savedId}/plugins`, {
          method: "PUT",
          body: JSON.stringify(secrets ? { plugins, secrets } : { plugins }),
        });
      }

      await loadProjects(root);

      if (!project && result.project?.reviewSecret) {
        footer.classList.add("hidden");
        form.innerHTML = `
          <vk-callout variant="success">
            <strong>Project created.</strong> Copy the review secret now — it won't be shown again in full.
          </vk-callout>
          <div class="secret-box">${result.project.reviewSecret}</div>
          <vk-button variant="primary" id="secret-done" style="margin-top:1rem;">Done</vk-button>
        `;
        form.querySelector("#secret-done").addEventListener("click", () => closeProjectModal(root));
      } else {
        closeProjectModal(root);
      }
    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.classList.remove("hidden");
    } finally {
      submitBtn.loading = false;
    }
  };

  form._submitHandler = submitHandler;
  form.addEventListener("submit", submitHandler);

  if (submitBtn._clickHandler) {
    submitBtn.removeEventListener("click", submitBtn._clickHandler);
  }
  submitBtn._clickHandler = (event) => {
    event.preventDefault();
    form.requestSubmit();
  };
  submitBtn.addEventListener("click", submitBtn._clickHandler);

  modal.open = true;
  requestAnimationFrame(() => {
    form.querySelector("input, select, textarea")?.focus();
  });
}

async function boot(root, preloadedMe = null) {
  try {
    const { user } = preloadedMe ?? (await api("/me"));
    if (user) {
      await refreshGitlabOAuthConfig();
      renderProjects(root, user);
    } else {
      await refreshGitlabOAuthConfig();
      renderAuth(root, () => boot(root));
    }
  } catch {
    await refreshGitlabOAuthConfig();
    renderAuth(root, () => boot(root));
  }
  markAppReady();
}

async function main() {
  const root = document.getElementById("app");
  setAuthLayout(true);
  root.classList.add("auth-view");

  const urlParams = new URLSearchParams(window.location.search);
  const oauthStatus = urlParams.get("gitlab_oauth");
  const gitlabAuthStatus = urlParams.get("gitlab_auth");
  if (oauthStatus || gitlabAuthStatus) {
    window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    if (oauthStatus === "connected") {
      root._gitlabOAuthReturn = true;
    } else if (oauthStatus === "error") {
      root._gitlabOAuthError = urlParams.get("message") || "GitLab connection failed.";
    } else if (gitlabAuthStatus === "error") {
      root._gitlabAuthError = urlParams.get("message") || "GitLab sign-in failed.";
    }
  }

  const [, meResult] = await Promise.all([
    loadKit(),
    api("/me").catch(() => ({ user: null })),
    refreshGitlabOAuthConfig(),
  ]);

  await boot(root, meResult);
}

main().catch((error) => {
  const root = document.getElementById("app");
  showBootError(root, `Failed to load admin UI: ${error.message}`);
});
