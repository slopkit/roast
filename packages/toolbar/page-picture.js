/** Pictures of the page a comment is about, drawn in the visitor's browser. */

import { MAX_BYTES } from "./screenshots.js";

const TIMEOUT_MS = 15_000;
const MARK = "#e11d48";

/** What the window shows, with a frame around `rect`. A `data:` URL. */
export async function pictureOfPage(rect, { without }) {
  const { domToCanvas } = await import("./modern-screenshot.js");
  // The page can scroll on while the library loads and draws.
  const { innerWidth: width, innerHeight: height, scrollX, scrollY } = window;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  const canvas = await inTime(
    domToCanvas(document.documentElement, {
      width,
      height,
      scale,
      backgroundColor: pageColour(),
      filter: (node) => !(node instanceof Element && node.matches(without)),
      features: { restoreScrollPosition: true },
      // The library scrolls each element with `transform`. For the page itself
      // that would move what is fixed to the window too, and margins do not.
      onCloneNode(root) {
        root.style.marginLeft = `${-scrollX}px`;
        root.style.marginTop = `${-scrollY}px`;
        const body = root.querySelector("body");
        if (body) body.style.transform = getComputedStyle(document.body).transform;
      },
      timeout: TIMEOUT_MS,
    }),
  );
  if (rect) frame(canvas.getContext("2d"), rect, scale);
  const png = canvas.toDataURL("image/png");
  return tooLarge(png) ? canvas.toDataURL("image/jpeg", 0.85) : png;
}

function inTime(work) {
  const late = new Promise((_, reject) => {
    setTimeout(() => reject(new Error("The page took too long to draw.")), TIMEOUT_MS);
  });
  return Promise.race([work, late]);
}

const tooLarge = (url) => (url.length * 3) / 4 > MAX_BYTES;

/** A page without a colour of its own is white, but its picture would be see-through. */
function pageColour() {
  const colours = [document.body, document.documentElement].map(
    (element) => getComputedStyle(element).backgroundColor,
  );
  return colours.find((colour) => !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(colour)) ?? "#ffffff";
}

function frame(context, rect, scale) {
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.strokeStyle = MARK;
  context.lineWidth = 3;
  context.strokeRect(rect.left - 3, rect.top - 3, rect.width + 6, rect.height + 6);
}
