await import("@viber-kit/vk-all.js");

function applyCodeTheme() {
  const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.querySelectorAll("vk-source-code").forEach((el) => {
    el.setAttribute("theme", isDark ? "dark" : "light");
  });
}

applyCodeTheme();
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyCodeTheme);

async function checkHealth() {
  const pill = document.getElementById("health-pill");
  const copy = document.getElementById("health-copy");
  const footerLink = document.getElementById("footer-health");
  if (!pill || !copy) return;

  try {
    const response = await fetch("/health", { headers: { Accept: "application/json" } });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.ok) {
      pill.textContent = "Online";
      pill.classList.add("is-ok");
      copy.textContent = `Service ${data.service || "slopkit-roast"} responded OK. The API, admin, sample, and toolbar are all served from this host.`;
      if (footerLink) footerLink.textContent = "API ✓";
    } else {
      throw new Error(`HTTP ${response.status}`);
    }
  } catch (err) {
    pill.textContent = "Unreachable";
    pill.classList.add("is-bad");
    copy.textContent = `Could not reach /health (${err.message}). If you are self-hosting, start the API first.`;
    if (footerLink) footerLink.textContent = "API ✗";
  }
}

checkHealth();

const revealEls = document.querySelectorAll(".reveal");
const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

if (prefersReduced) {
  revealEls.forEach((el) => el.classList.add("is-visible"));
} else {
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: "0px 0px -40px 0px" },
  );

  revealEls.forEach((el) => observer.observe(el));

  // Hero reveals on load without waiting for scroll
  document.querySelectorAll(".hero .reveal, .site-header.reveal").forEach((el) => {
    requestAnimationFrame(() => el.classList.add("is-visible"));
  });
}
