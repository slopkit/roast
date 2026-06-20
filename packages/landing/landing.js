await import("@viber-kit/vk-all.js");

function applyCodeTheme() {
  const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.querySelectorAll("vk-source-code").forEach((el) => {
    el.setAttribute("theme", isDark ? "dark" : "light");
  });
}

applyCodeTheme();
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyCodeTheme);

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
