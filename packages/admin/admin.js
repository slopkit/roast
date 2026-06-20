const API = "/admin/api";

async function api(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

function el(html) {
  const template = document.createElement("template");
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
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
  root.innerHTML = `
    <div class="auth-panel">
      <vk-card variant="elevated" class="auth-card">
        <span slot="header">Admin</span>
        <vk-tabs id="auth-tabs" labels="Sign in,Sign up" active="${initialTab === "signup" ? "1" : "0"}">
          <div>
            <form id="login-form" class="form-grid">
              <label>Email
                <input type="email" name="email" required autocomplete="email" placeholder="you@company.com">
              </label>
              <label>Password
                <input type="password" name="password" required autocomplete="current-password" minlength="8">
              </label>
              <vk-button type="submit" variant="primary">Sign in</vk-button>
              <vk-callout id="login-error" variant="danger" class="hidden"></vk-callout>
            </form>
          </div>
          <div>
            <form id="signup-form" class="form-grid">
              <label>Name
                <input type="text" name="name" autocomplete="name" placeholder="Your name">
              </label>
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
              <vk-callout id="signup-error" variant="danger" class="hidden"></vk-callout>
            </form>
          </div>
        </vk-tabs>
      </vk-card>
    </div>
  `;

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

  root.querySelector("#signup-form").addEventListener("submit", async (event) => {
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
          name: form.get("name"),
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

const DEFAULT_GITLAB_URL = "https://gitlab.com";

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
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

function projectFormFields(project = null) {
  const isEdit = Boolean(project);
  const remoteUrl = project?.remoteUrl || DEFAULT_GITLAB_URL;
  const projectOptions = project
    ? `<option value="${escapeHtml(project.remoteProjectId)}" data-path="${escapeHtml(project.projectPath)}" selected>${escapeHtml(project.projectPath)}</option>`
    : `<option value="">Load projects to choose one…</option>`;

  return `
    <label>GitLab URL
      <input name="remoteUrl" required value="${escapeHtml(remoteUrl)}" placeholder="gitlab.com">
    </label>
    <label>Access token ${isEdit ? "(leave blank to keep existing)" : ""}
      <input name="accessToken" type="password" ${isEdit ? "" : "required"} autocomplete="off" placeholder="glpat-…">
    </label>
    <div class="form-actions-inline">
      <vk-button type="button" id="load-gitlab-projects" variant="secondary">Load projects</vk-button>
    </div>
    <label>Project
      <select name="gitlabProject" id="gitlab-project-select" required ${isEdit ? "" : "disabled"}>
        ${projectOptions}
      </select>
    </label>
    <vk-callout id="form-error" variant="danger" class="hidden"></vk-callout>
    <div id="created-secret"></div>
  `;
}

async function loadGitlabProjectOptions(form, button) {
  const errorEl = form.querySelector("#form-error");
  const select = form.querySelector("#gitlab-project-select");
  const remoteUrlInput = form.querySelector('[name="remoteUrl"]');
  const accessToken = new FormData(form).get("accessToken");

  errorEl.classList.add("hidden");

  if (!accessToken) {
    errorEl.textContent = "Enter an access token before loading projects.";
    errorEl.classList.remove("hidden");
    return;
  }

  const previous = select.value;
  button.loading = true;
  select.disabled = true;

  try {
    const { projects, remoteUrl } = await api("/gitlab/projects", {
      method: "POST",
      body: JSON.stringify({
        remoteUrl: normalizeGitLabUrl(remoteUrlInput.value),
        accessToken: String(accessToken),
      }),
    });

    remoteUrlInput.value = remoteUrl;

    if (projects.length === 0) {
      select.innerHTML = `<option value="">No accessible projects found</option>`;
      errorEl.textContent = "No projects found for this token.";
      errorEl.classList.remove("hidden");
      return;
    }

    select.innerHTML = projects
      .map(
        (project) =>
          `<option value="${escapeHtml(String(project.id))}" data-path="${escapeHtml(project.path_with_namespace)}">${escapeHtml(project.path_with_namespace)}</option>`,
      )
      .join("");

    select.disabled = false;

    if (previous && [...select.options].some((option) => option.value === previous)) {
      select.value = previous;
    }
  } catch (error) {
    errorEl.textContent = error.message;
    errorEl.classList.remove("hidden");
  } finally {
    button.loading = false;
  }
}

function wireGitlabProjectForm(form) {
  const button = form.querySelector("#load-gitlab-projects");
  button?.addEventListener("click", () => loadGitlabProjectOptions(form, button));
}

function projectPayloadFromForm(form, { isEdit }) {
  const formData = new FormData(form);
  const select = form.querySelector("#gitlab-project-select");
  const selected = select.selectedOptions[0];
  const accessToken = formData.get("accessToken");

  const payload = {
    remoteUrl: normalizeGitLabUrl(formData.get("remoteUrl")),
    remoteProjectId: select.value,
    projectPath: selected?.dataset.path || "",
  };

  if (accessToken) {
    payload.accessToken = String(accessToken);
  } else if (!isEdit) {
    throw new Error("Access token is required.");
  }

  if (!payload.remoteProjectId || !payload.projectPath) {
    throw new Error("Select a GitLab project.");
  }

  return payload;
}

function renderProjects(root, user) {
  setAuthLayout(false);
  const displayName = user?.name || user?.email || "Admin";
  root.innerHTML = `
    <vk-page-header>
      <span slot="title">Viber Review Admin</span>
      <span slot="description">${displayName}</span>
      <vk-button slot="actions" variant="ghost" id="logout">Logout</vk-button>
    </vk-page-header>
    <div style="display:flex; justify-content:space-between; align-items:center; margin: 2rem 0 1rem;">
      <h2 style="margin:0; font-size:1.25rem;">Projects</h2>
      <vk-button variant="primary" id="add-project">Add project</vk-button>
    </div>
    <div id="projects-list"></div>
    <vk-modal id="project-modal" max-width="640px">
      <span slot="title" id="project-modal-title">New project</span>
      <form id="project-form" class="form-grid"></form>
      <div slot="footer" class="modal-footer">
        <vk-button variant="ghost" type="button" id="cancel-project">Cancel</vk-button>
        <vk-button variant="primary" type="button" id="submit-project">Create project</vk-button>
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
  loadProjects(root);
}

async function loadProjects(root) {
  const listEl = root.querySelector("#projects-list");
  listEl.innerHTML = "<vk-skeleton style=\"height:120px;\"></vk-skeleton>";
  try {
    const { projects } = await api("/projects");
    if (projects.length === 0) {
      listEl.innerHTML = `<vk-empty description="No projects yet. Add one to get started."></vk-empty>`;
      return;
    }
    listEl.innerHTML = `
      <vk-table>
        <table>
          <thead>
            <tr><th>Project</th><th>GitLab</th><th></th></tr>
          </thead>
          <tbody>
            ${projects
              .map(
                (p) => `
              <tr>
                <td>${escapeHtml(p.projectPath)}</td>
                <td>${escapeHtml(gitlabHost(p.remoteUrl))}</td>
                <td>
                  <vk-button size="sm" data-edit="${p.id}">Edit</vk-button>
                  <vk-button size="sm" variant="ghost" data-secret="${p.id}">Secret</vk-button>
                </td>
              </tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </vk-table>
    `;
    listEl.querySelectorAll("[data-edit]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const { projects: all } = await api("/projects");
        const project = all.find((p) => p.id === btn.dataset.edit);
        openProjectModal(root, project);
      });
    });
    listEl.querySelectorAll("[data-secret]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const { reviewSecret } = await api(`/projects/${btn.dataset.secret}/secret`);
        window.prompt("Review secret (copy now):", reviewSecret);
      });
    });
  } catch (error) {
    listEl.innerHTML = `<vk-callout variant="danger">${error.message}</vk-callout>`;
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
    form.innerHTML = "";
  }
  if (footer) {
    footer.classList.remove("hidden");
  }
  if (submitBtn) {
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
  form.innerHTML = projectFormFields(project);
  wireGitlabProjectForm(form);
  form.classList.remove("hidden");
  footer.classList.remove("hidden");
  submitBtn.variant = "primary";

  const existingHandler = form._submitHandler;
  if (existingHandler) {
    form.removeEventListener("submit", existingHandler);
  }

  const submitHandler = async (event) => {
    event.preventDefault();
    const errorEl = form.querySelector("#form-error");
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
      renderProjects(root, user);
    } else {
      renderAuth(root, () => boot(root));
    }
  } catch {
    renderAuth(root, () => boot(root));
  }
  markAppReady();
}

async function main() {
  const root = document.getElementById("app");
  setAuthLayout(true);
  root.classList.add("auth-view");

  const [, meResult] = await Promise.all([
    import("@viber-kit/vk-all.js"),
    api("/me").catch(() => ({ user: null })),
  ]);

  await boot(root, meResult);
}

main().catch((error) => {
  const root = document.getElementById("app");
  showBootError(root, `Failed to load admin UI: ${error.message}`);
});
