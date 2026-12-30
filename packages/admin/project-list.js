import { api, escapeHtml, formErrorEl, gitlabHost, setAuthLayout } from "./shared.js?v=12";
import {
  applyOAuthTokenToForm,
  fetchPluginCatalog,
  hasPluginCatalog,
  hasPluginSelection,
  loadProjectPlugins,
  pluginPayloadFromForm,
  populatePluginSelects,
  projectFormFields,
  projectPayloadFromForm,
  wireAcpConnector,
  wireGitlabProjectForm,
} from "./project-form.js?v=12";

/**
 * Render the signed-in admin page: header, project list and its three modals.
 * `reboot` and `loadConnections` are wired by the entry, so this module never imports it.
 */
export function renderProjects(root, user, { reboot, loadConnections }) {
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
    reboot();
  });

  root.querySelector("#add-project").addEventListener("click", () => openProjectModal(root));
  root.querySelector("#cancel-project").addEventListener("click", () => closeProjectModal(root));
  root.querySelector("#project-modal").addEventListener("vk-close", (event) => {
    // The project picker inside the form sends a `vk-close` of its own, which bubbles here.
    if (event.target === event.currentTarget) resetProjectModal(root);
  });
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
  } else if (!hasPluginCatalog()) {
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
