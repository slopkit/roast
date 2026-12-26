/**
 * The public demo: a visitor signs up inside the panel and their comments go
 * to one merge request the server picked. There is no review token here; the
 * demo session is an HttpOnly cookie on the server that serves the page.
 */
import { escapeHtml } from "./html.js";

export const DEMO_STYLES = `
  #demo-sign-in { scroll-margin-top: 1rem; }
  .demo-form { display: grid; gap: 0.75rem; }
  .demo-form h2 { margin: 0; font-size: 1rem; font-weight: 600; line-height: 1.3; }
  .demo-form p { margin: 0; font-size: 0.875rem; line-height: 1.5; color: var(--vk-muted-fg, #64748b); }
  .demo-account {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 0.25rem 0.5rem; font-size: 0.8125rem;
  }
  .demo-account-name { min-width: 0; overflow-wrap: anywhere; }
  .demo-notice ul { margin: 0.375rem 0 0; padding-left: 1.125rem; }
  .demo-notice a { color: inherit; }
`;

export const DEMO_BODY = `
  <div id="demo-notice" class="demo-notice" aria-live="polite"></div>
  <div id="demo-sign-in" hidden></div>
  <div id="draft-list"></div>
  <vk-empty id="empty-drafts" description="Switch to Comment and click anything on the page."></vk-empty>
`;

export const DEMO_FOOTER = `
  <div id="demo-account" class="demo-account" hidden></div>
  <vk-button id="submit-btn" variant="primary" block disabled>Submit review</vk-button>
  <div id="demo-hint" class="hint"></div>
`;

const RETURN_NOTICES = {
  failed: "The SlopKit sign-in did not finish. Your comments are still here; try again or use an email address.",
  limit: "Too many new demo accounts from your network today. Try again tomorrow.",
  unavailable: "SlopKit sign-in is not available on this server.",
};

export class DemoRequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function createDemoClient(origin = window.location.origin) {
  async function request(path, method = "GET", body) {
    let response;
    try {
      response = await fetch(`${origin}/demo${path}`, {
        method,
        credentials: "same-origin",
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new DemoRequestError("Could not reach the server. Check your connection and try again.", 0);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new DemoRequestError(data.error || `Request failed (${response.status})`, response.status);
    }
    return data;
  }
  return {
    session: () => request("/api/session"),
    signUp: (input) => request("/api/signup", "POST", input),
    signIn: (input) => request("/api/login", "POST", input),
    signOut: () => request("/api/logout", "POST", {}),
    deleteAccount: () => request("/api/account", "DELETE"),
    submit: (comments) =>
      request("/api/submit", "POST", {
        comments: comments.map(({ comment, elementLabel }) => ({ comment, elementLabel })),
      }),
    signInUrl: `${origin}/demo/auth/start`,
  };
}

/** Read and remove the result the SlopKit sign-in redirect left in the URL. */
export function takeDemoReturn() {
  const params = new URLSearchParams(window.location.search);
  const result = params.get("demo") || "";
  if (result) {
    params.delete("demo");
    const query = params.toString();
    history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
  }
  return result;
}

/**
 * Wire the demo into the panel.
 *
 * `getComments` returns the pinned comments; `dropComments(ids)` removes
 * the posted ones; `openPanel` brings the panel into view.
 */
export function mountDemo({ root, client, changeRequest, getComments, dropComments, openPanel }) {
  const el = (id) => root.getElementById(id);
  const notice = el("demo-notice");
  const signIn = el("demo-sign-in");
  const accountLine = el("demo-account");
  const submitButton = el("submit-btn");
  const hint = el("demo-hint");
  let session = { enabled: false, slopkitAccount: false, account: null };
  let form = "";

  function showNotice(variant, html) {
    notice.innerHTML = html ? `<vk-callout variant="${variant}">${html}</vk-callout>` : "";
  }

  function showError(error) {
    showNotice("danger", escapeHtml(error.message));
    notice.scrollIntoView?.({ block: "nearest" });
  }

  const requestLink = (text) =>
    changeRequest.url
      ? `<a href="${escapeHtml(changeRequest.url)}" target="_blank" rel="noopener">${escapeHtml(text)}</a>`
      : escapeHtml(text);

  function renderAccount() {
    const name = session.account?.name;
    accountLine.hidden = !name;
    accountLine.innerHTML = name
      ? `<span class="demo-account-name">Signed in as <b>${escapeHtml(name)}</b></span>
         <span>
           <vk-button id="demo-sign-out" size="sm" variant="ghost">Sign out</vk-button>
           <vk-button id="demo-delete" size="sm" variant="ghost">Delete account</vk-button>
         </span>`
      : "";
    el("demo-sign-out")?.addEventListener("click", () => leave(() => client.signOut(), "You are signed out."));
    el("demo-delete")?.addEventListener("click", () => {
      if (!window.confirm("Delete your demo account? Comments you posted stay on the merge request.")) return;
      leave(() => client.deleteAccount(), "Your demo account is deleted.");
    });
    hint.innerHTML = session.enabled
      ? `Comments go to the public ${requestLink(`demo merge request !${changeRequest.id}`)}.`
      : "Submitting is switched off on this server.";
  }

  async function leave(action, message) {
    try {
      await action();
      session = { ...session, account: null };
      renderAccount();
      showNotice("neutral", message);
    } catch (error) {
      showError(error);
    }
  }

  function closeForm() {
    form = "";
    signIn.hidden = true;
    signIn.innerHTML = "";
    submitButton.hidden = false;
  }

  function openForm(kind) {
    form = kind;
    const isSignUp = kind === "signup";
    submitButton.hidden = true;
    signIn.hidden = false;
    signIn.innerHTML = `
      <form class="demo-form" novalidate>
        <h2>${isSignUp ? "Sign up" : "Sign in"} to submit your review</h2>
        <p>Your comments stay pinned. The account works in this demo only. Your name and comments are public on GitLab; your email address is not.</p>
        <vk-segmented id="demo-form-kind" full label="Account" options="Sign up,Sign in" value="${isSignUp ? "Sign up" : "Sign in"}"></vk-segmented>
        ${isSignUp ? '<vk-input name="name" label="Name" autocomplete="nickname" maxlength="40" required></vk-input>' : ""}
        <vk-input name="email" type="email" label="Email" autocomplete="email" required></vk-input>
        <vk-input name="password" type="password" label="Password" autocomplete="${isSignUp ? "new-password" : "current-password"}"${isSignUp ? ' hint="At least 8 characters"' : ""} required></vk-input>
        <div id="demo-form-error" role="alert"></div>
        <vk-button type="submit" variant="primary" block>${isSignUp ? "Sign up" : "Sign in"} and submit</vk-button>
        ${session.slopkitAccount ? '<vk-button id="demo-slopkit" variant="secondary" block>Continue with SlopKit account</vk-button>' : ""}
        <vk-button id="demo-form-close" variant="ghost" block>Back to comments</vk-button>
      </form>
    `;
    signIn.querySelector("#demo-form-kind").addEventListener("vk-change", (event) => {
      const next = event.detail?.value === "Sign in" ? "signin" : "signup";
      if (next !== form) openForm(next);
    });
    signIn.querySelector("#demo-form-close").addEventListener("click", closeForm);
    signIn.querySelector("#demo-slopkit")?.addEventListener("click", () => {
      window.location.assign(client.signInUrl);
    });
    signIn.querySelector("form").addEventListener("submit", (event) => {
      event.preventDefault();
      void finishForm(event.currentTarget, isSignUp);
    });
    signIn.scrollIntoView?.({ block: "start" });
  }

  async function finishForm(formElement, isSignUp) {
    const button = formElement.querySelector('vk-button[type="submit"]');
    if (button.loading) return;
    const errorBox = formElement.querySelector("#demo-form-error");
    const input = Object.fromEntries(new FormData(formElement));
    errorBox.innerHTML = "";
    button.loading = true;
    try {
      const result = await (isSignUp ? client.signUp(input) : client.signIn(input));
      session = { ...session, account: result.account };
      renderAccount();
      closeForm();
    } catch (error) {
      errorBox.innerHTML = `<vk-callout variant="danger">${escapeHtml(error.message)}</vk-callout>`;
      return;
    } finally {
      button.loading = false;
    }
    await submit();
  }

  function showPosted(urls) {
    const links = urls.map(
      (url, index) =>
        `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${urls.length === 1 ? "See it on GitLab" : `Comment ${index + 1}`}</a>`,
    );
    showNotice(
      "success",
      urls.length === 1
        ? `Posted to the demo merge request. ${links[0]}`
        : `Posted ${urls.length} comments to the demo merge request.<ul>${links.map((link) => `<li>${link}</li>`).join("")}</ul>`,
    );
  }

  async function submit() {
    if (submitButton.loading) return;
    showNotice("", "");
    if (!session.enabled) {
      showError(new Error("The demo cannot take comments right now. Yours are still here."));
      return;
    }
    if (!session.account) {
      openForm("signup");
      return;
    }
    submitButton.loading = true;
    // The visitor can add and remove comments while the request runs.
    const sent = [...getComments()];
    try {
      const { ok, urls, error } = await client.submit(sent);
      dropComments(sent.slice(0, urls.length).map((comment) => comment.id));
      if (ok) showPosted(urls);
      else showError(new Error(error));
    } catch (error) {
      if (error.status === 401) {
        session = { ...session, account: null };
        renderAccount();
        openForm("signin");
        return;
      }
      showError(error);
    } finally {
      submitButton.loading = false;
    }
  }

  async function start() {
    const returned = takeDemoReturn();
    try {
      session = await client.session();
    } catch (error) {
      console.warn("[slopkit-roast] Could not read the demo session:", error);
    }
    renderAccount();
    if (!returned) return;
    openPanel();
    if (returned === "signed-in" && session.account) {
      showNotice(
        "success",
        `Signed in as ${escapeHtml(session.account.name)}. ${getComments().length ? "Press Submit review to post your comments." : "Pin a comment, then submit it."}`,
      );
    } else {
      showNotice("danger", RETURN_NOTICES[Object.hasOwn(RETURN_NOTICES, returned) ? returned : "failed"]);
    }
  }

  return { start, submit };
}
