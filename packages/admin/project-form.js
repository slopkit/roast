import { API, api, escapeHtml, formErrorEl, gitlabHost } from "./shared.js?v=10";
import { gitlabConfig } from "./config.js?v=10";

const config = gitlabConfig();

function normalizeGitLabUrl(input) {
  const trimmed = String(input || "").trim() || "gitlab.com";
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/$/, "");
  }
  return `https://${trimmed.replace(/\/$/, "")}`;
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

export async function fetchPluginCatalog() {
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

export function hasPluginCatalog() {
  return pluginCatalog.length > 0;
}

function pluginOptionsHtml() {
  return pluginCatalog
    .map((plugin) => `<option value="${escapeHtml(plugin.id)}">${escapeHtml(plugin.id)}</option>`)
    .join("");
}

export function populatePluginSelects(form) {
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
            <input name="gitlabRemoteUrl" placeholder="${escapeHtml(config.defaultGitlabUrl)}">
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

export async function loadProjectPlugins(form, projectId) {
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

export function hasPluginSelection(form) {
  return Boolean(form.querySelector('[data-plugin-role="host"]')?.value);
}

export function pluginPayloadFromForm(form, fallback = {}) {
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

export function wireAcpConnector(form, projectId) {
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

function originsField(project) {
  return `
    <label>Sites that show the toolbar
      <span class="field-hint">Their addresses, one in each line, such as https://preview.example.com. A * stands for every site.</span>
      <textarea name="allowedOrigins" rows="2" autocomplete="off">${escapeHtml((project?.allowedOrigins ?? []).join("\n"))}</textarea>
    </label>
  `;
}

/** The choice of the host, for a new project on a server that knows a Pile. */
function hostField(host) {
  if (!config.pileUrl) return "";
  return `
    <label>Host
      <select id="project-host">
        <option value="gitlab" ${host === "gitlab" ? "selected" : ""}>GitLab</option>
        <option value="pile" ${host === "pile" ? "selected" : ""}>Pile (${escapeHtml(gitlabHost(config.pileUrl))})</option>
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
    ${originsField(project)}
    ${integrationsBlock("pile")}
    <vk-callout id="form-error" variant="danger" class="hidden"></vk-callout>
    <div id="created-secret"></div>
  `;
}

export function projectFormFields(project = null, provider = "gitlab") {
  if (provider === "pile") return pileFormFields(project);
  const isEdit = Boolean(project);
  const remoteUrl = project?.remoteUrl || config.defaultGitlabUrl;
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
      ${originsField(project)}
      ${integrationsBlock()}
      <vk-callout id="form-error" variant="danger" class="hidden"></vk-callout>
      <div id="created-secret"></div>
    `;
  }

  const manualOnly = !config.gitlabOAuthConfigured;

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
    ${originsField(project)}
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
      config.gitlabOAuthConfigured && oauthPanel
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

export function wireGitlabProjectForm(form) {
  const button = form.querySelector("#load-gitlab-projects");
  button?.addEventListener("click", () => loadGitlabProjectOptions(form, button));

  form.querySelectorAll(".auth-method-option").forEach((option) => {
    option.addEventListener("click", () => setAuthMode(form, option.dataset.authMode));
  });

  const connectButton = form.querySelector("#connect-gitlab-oauth");
  connectButton?.addEventListener("click", () => {
    const remoteUrlInput = form.querySelector('[name="remoteUrl"]');
    const host = gitlabHost(normalizeGitLabUrl(remoteUrlInput?.value || config.defaultGitlabUrl));
    const oauthHost = gitlabHost(config.defaultGitlabUrl);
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

export async function applyOAuthTokenToForm(form) {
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

export function projectPayloadFromForm(form, { isEdit }) {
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
    allowedOrigins: String(formData.get("allowedOrigins") ?? "").split(/\s+/).filter(Boolean),
  };

  if (accessToken) {
    payload.accessToken = accessToken;
  } else if (!isEdit && !onOAuth) {
    throw new Error(
      config.gitlabOAuthConfigured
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
