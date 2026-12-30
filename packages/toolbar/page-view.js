/** What a visitor had before them, for whoever reads the comment. */

const SECRET = /token|secret|key|code|pass|auth|session|signature/i;

/** The address without what could let somebody else in. */
export function shareableAddress(location = window.location) {
  const url = new URL(location.href);
  for (const name of Array.from(url.searchParams.keys())) {
    if (SECRET.test(name)) url.searchParams.delete(name);
  }
  // Apps keep tokens and state there. A plain anchor says where on the page.
  if (!/^#[\w-]{1,60}$/.test(url.hash)) url.hash = "";
  url.username = "";
  url.password = "";
  return url.href;
}

const BROWSERS = [
  ["Edge", /Edg\/(\d+)/],
  ["Opera", /OPR\/(\d+)/],
  ["Firefox", /(?:Firefox|FxiOS)\/(\d+)/],
  ["Chrome", /(?:Chrome|CriOS)\/(\d+)/],
  ["Safari", /Version\/(\d+).*Safari/],
];
const SYSTEMS = [
  ["Android", /Android/],
  ["iOS", /iPhone|iPad/],
  ["Windows", /Windows/],
  ["macOS", /Mac OS X/],
  ["Linux", /Linux|X11/],
];

/** Such as `Firefox 148 on Linux`. */
export function browserName(agent = navigator.userAgent) {
  const browser = BROWSERS.flatMap(([name, pattern]) => {
    const found = pattern.exec(agent);
    return found ? [`${name} ${found[1]}`] : [];
  })[0];
  const system = SYSTEMS.find(([, pattern]) => pattern.test(agent))?.[0];
  return [browser ?? "an unknown browser", system && `on ${system}`].filter(Boolean).join(" ");
}

export function currentView() {
  const { innerWidth, innerHeight, devicePixelRatio: ratio } = window;
  const sharp = ratio === 1 ? "" : ` at ${Math.round(ratio * 100) / 100}x`;
  return {
    address: shareableAddress(),
    window: `${innerWidth} × ${innerHeight}${sharp}`,
    browser: browserName(),
  };
}
