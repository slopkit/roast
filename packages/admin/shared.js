export const API = "/admin/api";

export async function api(path, options = {}) {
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

export function setAuthLayout(isAuth) {
  document.body.classList.toggle("is-auth", isAuth);
  document.getElementById("app").classList.toggle("auth-view", isAuth);
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// The project form is replaced on submit/success/reset; never assume the error
// callout survived. Return the existing one or create it in place.
export function formErrorEl(form) {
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

export function gitlabHost(remoteUrl) {
  try {
    return new URL(remoteUrl).host;
  } catch {
    return remoteUrl;
  }
}
